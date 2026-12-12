/// <reference types="bun-types" />

/**
 * The data lifecycle (src/lib/retention.ts, src/lib/lifecycle.ts) and
 * completion delivery (src/lib/mail-attachments.ts): signing deadlines with
 * reminders and expiry, both files attached to the completion email, files
 * deleted after the retention period (never before their email left),
 * legal holds, anonymisation that keeps the seal verifiable, and the
 * workspace settings with their plan limits. The clock is simulated: the
 * worker pass takes `now`.
 *
 * Hermetic: scratch SQLite schema and storage, in-process signing route, a
 * loopback SMTP relay that records what it is handed.
 *
 * Run: bun test e2e/lifecycle.test.ts
 */

import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import net from "node:net";
import { PrismaClient } from "@prisma/client";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { Database } from "bun:sqlite";
import { NextRequest } from "next/server";
import { withConsent } from "./consent-ack";

setDefaultTimeout(30_000);

const DIR = mkdtempSync(join(tmpdir(), "lifecycle-e2e-"));
const P = (name: string) => join(DIR, name).replace(/\\/g, "/");
process.env.DATABASE_URL = `file:${P("scratch.db")}`;
process.env.STORAGE_DIR = P("storage");
for (const k of ["S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "S3_ENDPOINT", "SMTP_URL", "EVIDENCE_PORTAL_URL"]) delete process.env[k];
process.env.REKOR_WITNESS = "off";
process.env.SEAL_TIMESTAMPS = "off";
process.env.DOCURAMA_ALLOW_PRIVATE_WEBHOOKS = "1"; // the relay is on loopback
process.env.DOCURAMA_KEY_ENCRYPTION_KEY = randomBytes(32).toString("hex");
new Database(P("scratch.db"), { create: true }).close();
execFileSync("node", ["node_modules/prisma/build/index.js", "db", "push", "--skip-generate"], { env: process.env, stdio: "pipe" });

const db = new PrismaClient();
const signRoute = await import("../src/app/api/sign/[token]/route");
const R = await import("../src/lib/retention");
const L = await import("../src/lib/lifecycle");
const { chooseAttachments, resolveAttachments } = await import("../src/lib/mail-attachments");
const { processOutbox } = await import("../src/lib/mail");
const { verifyEnvelopeCode } = await import("../src/lib/verify");
const { envelopeFiles } = await import("../src/lib/signed-pdf");
const { postSettingsOp } = await import("../src/lib/settings-handlers");

afterAll(async () => {
  relay.close();
  await db.$disconnect();
  await (await import("../src/lib/db")).db.$disconnect();
});

const DAY = 86_400_000;

/* ── A local SMTP relay that records what it is handed ──────────────────────── */

type Captured = { to: string[]; data: string };
const captured: Captured[] = [];
const relay = net.createServer((socket) => {
  let inData = false;
  let buffer = "";
  let current: Captured = { to: [], data: "" };
  const send = (line: string) => socket.write(`${line}\r\n`);
  send("220 relay ESMTP");
  socket.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    let i: number;
    while ((i = buffer.indexOf("\r\n")) >= 0) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      if (inData) {
        if (line === ".") { inData = false; captured.push(current); current = { to: [], data: "" }; send("250 queued"); }
        else current.data += (line.startsWith("..") ? line.slice(1) : line) + "\n";
        continue;
      }
      const cmd = line.toUpperCase();
      if (cmd.startsWith("EHLO") || cmd.startsWith("HELO")) socket.write("250-relay\r\n250 8BITMIME\r\n");
      else if (cmd.startsWith("RCPT TO")) { current.to.push(/<([^>]*)>/.exec(line)?.[1] ?? ""); send("250 ok"); }
      else if (cmd === "DATA") { inData = true; send("354 go"); }
      else if (cmd === "QUIT") { send("221 bye"); socket.end(); }
      else send("250 ok");
    }
  });
});
await new Promise<void>((resolve) => relay.listen(0, "127.0.0.1", resolve));
const RELAY_PORT = (relay.address() as net.AddressInfo).port;

/* ── Fixtures ──────────────────────────────────────────────────────────────── */

const stamp = Date.now();
async function workspace(planCode: string) {
  const tenant = await db.tenant.create({ data: { name: `Atelier ${planCode}`, slug: `atelier-${planCode.toLowerCase()}-${stamp}`, planCode, status: "ACTIVE" } });
  const sender = await db.user.create({
    data: { email: `owner.${planCode.toLowerCase()}.${stamp}@atelier.example`, passwordHash: "fixture-not-a-credential", firstName: "Inès", lastName: "Garnier", role: "WORKSPACE_ADMIN", status: "ACTIVE" },
  });
  await db.member.create({ data: { userId: sender.id, tenantId: tenant.id, role: "OWNER", status: "ACTIVE" } });
  await db.notificationSettings.create({ data: {
    tenantId: tenant.id, smtpHost: "127.0.0.1", smtpPort: RELAY_PORT, smtpSecure: false, smtpFrom: "Atelier <contrats@atelier.example>", smtpLastTestStatus: "OK",
  } });
  const me = {
    id: sender.id, email: sender.email, firstName: "Inès", lastName: "Garnier", role: "WORKSPACE_ADMIN", totpEnabled: false,
    tenantId: tenant.id, tenantName: tenant.name, tenantSlug: tenant.slug, tenantPlan: planCode, workspaceRole: "OWNER", sessionId: null, orgs: [],
  };
  const settingsOp = async (op: string, data: Record<string, unknown> = {}, id?: string) => {
    const res = await postSettingsOp(me, { op, data, id }, new NextRequest("https://app.docurama.test/api/workspace/settings", { method: "POST" }));
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  return { tenant, sender, settingsOp };
}

const biz = await workspace("BUSINESS");
let seq = 0;

/** An envelope out for signature, as the send route makes it (deadline from the workspace rules). */
async function sent(ws = biz, opts: { signers?: number; cc?: boolean; sentAt?: Date } = {}) {
  const sentAt = opts.sentAt ?? new Date();
  const signers = opts.signers ?? 2;
  const n = ++seq;
  const people = [
    ...Array.from({ length: signers }, (_, i) => ({ name: ["Camille Laurent", "Marco Bianchi"][i], email: `s${i + 1}.${n}.${stamp}@client.example`, role: "SIGNER" })),
    ...(opts.cc ? [{ name: "Jonas Weber", email: `cc.${n}.${stamp}@client.example`, role: "CC" }] : []),
  ];
  const signingDeadline = await L.deadlineOnSend(db, ws.tenant.id, sentAt);
  return db.envelope.create({
    data: {
      publicCode: `DOC-LC${String(n).padStart(4, "0")}${stamp % 1000}`, title: "Contrat cadre", titleLower: "contrat cadre",
      tenantId: ws.tenant.id, createdById: ws.sender.id, status: "SENT", pages: 1, createdAt: sentAt, signingDeadline,
      contractText: "# Contrat cadre\n\nLes parties conviennent de ce qui suit.",
      recipients: { create: people.map((p, i) => ({ ...p, order: i + 1, step: i + 1, accessToken: randomBytes(24).toString("base64url") })) },
      events: { create: [{ actor: "Inès Garnier", action: "SENT", detail: `Sent to ${signers} signer(s)`, at: sentAt }] },
    },
    include: { recipients: { orderBy: { order: "asc" } } },
  });
}

async function sign(token: string, name: string) {
  const res = await signRoute.POST(new NextRequest(`https://app.docurama.test/api/sign/${token}`, {
    method: "POST", headers: { "content-type": "application/json", host: "app.docurama.test" },
    body: JSON.stringify(await withConsent(db, token, { op: "sign", name })),
  }), { params: Promise.resolve({ token }) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

async function completed(ws = biz, opts: { cc?: boolean } = {}) {
  const e = await sent(ws, opts);
  const signers = e.recipients.filter((r) => r.role === "SIGNER");
  for (const r of signers) expect((await sign(r.accessToken!, r.name)).status).toBe(200);
  return { ...e, after: await db.envelope.findUniqueOrThrow({ where: { id: e.id } }) };
}

/** Let every queued email of the workspace leave (the completion mail must go before files are deleted). */
const deliverAll = () => db.mailOutbox.updateMany({ where: { status: "QUEUED" }, data: { status: "SENT", sentAt: new Date() } });

/* ── The rules ─────────────────────────────────────────────────────────────── */

describe("retention rules", () => {
  test("signed files are kept within the plan's limits; nonsense is clamped", () => {
    expect(R.signedFilesChoices("STARTER")).toEqual([1, 7, 30, 90]);
    expect(R.signedFilesChoices("BUSINESS")).toContain(365);
    expect(R.signedFilesChoices("ENTERPRISE")).toEqual(expect.arrayContaining([3650, R.UNTIL_DELETED]));
    expect(R.normalisePrefs({ signedFilesDays: 365 }, "STARTER").signedFilesDays).toBe(90);
    expect(R.normalisePrefs({ signedFilesDays: -1 }, "BUSINESS").signedFilesDays).toBe(365);
    expect(R.normalisePrefs({ signedFilesDays: -1 }, "ENTERPRISE").signedFilesDays).toBe(-1);
    expect(R.normalisePrefs({ deadlineDays: 900, endedFilesDays: 0, evidenceYears: 7 }, "SOLO")).toMatchObject({ deadlineDays: 120, endedFilesDays: 1, evidenceYears: 10 });
    expect(R.normalisePrefs(null, "STARTER")).toEqual(R.RETENTION_DEFAULTS);
  });

  test("a sender's deadline wins when in range, ends at 23:59 Paris time, and is clamped to 120 days", () => {
    const sentAt = new Date("2026-12-11T10:00:00Z");
    const prefs = { deadlineDays: 30 };
    expect(R.signingDeadlineFor(sentAt, prefs).toISOString()).toBe("2027-01-10T10:00:00.000Z");
    // 23:59 in Paris: UTC+1 in winter, UTC+2 in summer.
    expect(R.signingDeadlineFor(sentAt, prefs, new Date("2026-12-24")).toISOString()).toBe("2026-12-24T22:59:00.000Z");
    expect(R.endOfChosenDay(new Date("2027-07-14")).toISOString()).toBe("2027-07-14T21:59:00.000Z");
    expect(R.endOfChosenDay(new Date("2027-07-14T09:30:00Z")).toISOString()).toBe("2027-07-14T09:30:00.000Z");
    expect(R.signingDeadlineFor(sentAt, prefs, new Date("2028-01-01")).getTime()).toBe(sentAt.getTime() + 120 * DAY);
  });

  test("attachments: both files when they fit, the certificate alone when not, nothing when even that is too big", () => {
    const f = (kind: "document" | "certificate", n: number) => ({ kind, bytes: Buffer.alloc(n) });
    expect(chooseAttachments([f("document", 10), f("certificate", 5)], 20)).toEqual({ attach: ["document", "certificate"], skipped: [] });
    expect(chooseAttachments([f("document", 30), f("certificate", 5)], 20)).toEqual({ attach: ["certificate"], skipped: ["document"] });
    expect(chooseAttachments([f("document", 30), f("certificate", 25)], 20)).toEqual({ attach: [], skipped: ["document", "certificate"] });
  });
});

/* ── Completion: two attachments, then deletion ────────────────────────────── */

describe("completion delivers both files by email", () => {
  test("every party's email carries the signed document and the certificate as two PDF attachments", async () => {
    const e = await completed(biz, { cc: true });
    expect(e.after.status).toBe("COMPLETED");
    // Dates from the workspace rules: files 7 days, record 10 years.
    expect(e.after.filesDeleteAt!.getTime() - e.after.completedAt!.getTime()).toBe(7 * DAY);
    expect(e.after.anonymiseAt!.getUTCFullYear() - e.after.completedAt!.getUTCFullYear()).toBe(10);
    const copies = await db.mailOutbox.findMany({ where: { template: "DOCUMENT_COPY", toEmail: { in: e.recipients.map((r) => r.email) } } });
    expect(copies.length).toBe(3);
    for (const c of copies) {
      expect(JSON.parse(c.attachments!)).toEqual([{ kind: "document", envelopeId: e.id }, { kind: "certificate", envelopeId: e.id }]);
      expect(c.linkUrl).toMatch(/\/d\/[A-Za-z0-9_-]+$/);
      expect(c.bodyText).toContain("Download them until");
    }
    await processOutbox(100);
    const deadline = Date.now() + 10_000;
    const cc = e.recipients.find((r) => r.role === "CC")!;
    while (!captured.some((m) => m.to.includes(cc.email)) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    const mail = captured.find((m) => m.to.includes(cc.email))!;
    expect(mail).toBeTruthy();
    expect(mail.data.match(/Content-Type: application\/pdf/g)?.length).toBe(2);
    expect(mail.data).toContain("signature certificate");
    expect(mail.data).toMatch(/Attached: Signed document/);
  });

  test("files are deleted once the period ends, not before their email left; verification still holds", async () => {
    const e = await completed();
    const keys = [e.after.signedPdfKey!, e.after.certificateKey!];
    for (const k of keys) expect(existsSync(join(process.env.STORAGE_DIR!, k))).toBe(true);
    const due = e.after.filesDeleteAt!;

    await db.mailOutbox.updateMany({ where: { attachments: { contains: e.id } }, data: { status: "QUEUED", nextAttemptAt: new Date(Date.now() + 365 * DAY) } });
    const deletedAt = async () => (await db.envelope.findUniqueOrThrow({ where: { id: e.id } })).filesDeletedAt;
    await L.runLifecyclePass({ now: new Date(due.getTime() - 60_000) });
    expect(await deletedAt()).toBeNull(); // not yet due
    await L.runLifecyclePass({ now: new Date(due.getTime() + 3_600_000) });
    expect(await deletedAt()).toBeNull(); // its email is still queued
    await deliverAll();
    await L.runLifecyclePass({ now: new Date(due.getTime() + 2 * 3_600_000) });
    expect(await deletedAt()).not.toBeNull();

    const gone = await db.envelope.findUniqueOrThrow({ where: { id: e.id } });
    expect(gone).toMatchObject({ signedPdfKey: null, certificateKey: null, contractText: null, filesDeleteAt: null });
    expect(gone.filesDeletedAt).not.toBeNull();
    expect(gone.signedPdfSha256).toBe(e.after.signedPdfSha256); // fingerprints stay, so copies can be checked
    for (const k of keys) expect(existsSync(join(process.env.STORAGE_DIR!, k))).toBe(false);
    expect(await envelopeFiles(e.id)).toBeNull();
    expect(await db.envelopeEvent.count({ where: { envelopeId: e.id, action: "FILES_DELETED" } })).toBe(1);
    // A retry of the copy email now explains instead of attaching.
    const late = await resolveAttachments(JSON.stringify([{ kind: "document", envelopeId: e.id }]));
    expect(late.attachments).toEqual([]);
    expect(late.lines.join(" ")).toContain("retention policy");
    // The seal still verifies, from the manifest's recorded text fingerprint.
    const v = await verifyEnvelopeCode(e.publicCode);
    expect(v.result).toBe("VERIFIED");
    if (v.result === "VERIFIED") {
      expect(v.envelope.seal.integrity).toBe("INTACT");
      expect(v.envelope.seal.lifecycle?.filesDeletedAt).toBeTruthy();
    }
  });
});

/* ── Deadlines ─────────────────────────────────────────────────────────────── */

describe("signing deadlines", () => {
  test("reminders 3 days and 1 day before, to whoever's turn it is, once each; then the envelope expires", async () => {
    const e = await sent();
    const deadline = e.signingDeadline!;
    expect(deadline.getTime() - e.createdAt.getTime()).toBe(30 * DAY);
    const reminders = () => db.mailOutbox.count({ where: { template: "REMINDER", toEmail: { in: e.recipients.map((r) => r.email) } } });

    await L.runLifecyclePass({ now: new Date(deadline.getTime() - 2.5 * DAY) });
    expect(await reminders()).toBe(1); // sequential by default: the first signer only
    const first = await db.mailOutbox.findFirstOrThrow({ where: { template: "REMINDER", toEmail: e.recipients[0].email } });
    expect(first.bodyText).toMatch(/Please respond by \d+ [A-Z][a-z]+ \d{4}/);
    await L.runLifecyclePass({ now: new Date(deadline.getTime() - 2 * DAY) });
    expect(await reminders()).toBe(1); // not twice
    await L.runLifecyclePass({ now: new Date(deadline.getTime() - 12 * 3_600_000) });
    expect(await reminders()).toBe(2);

    const r = await L.runLifecyclePass({ now: new Date(deadline.getTime() + 60_000) });
    expect(r.expired).toBeGreaterThanOrEqual(1);
    const x = await db.envelope.findUniqueOrThrow({ where: { id: e.id } });
    expect(x.status).toBe("EXPIRED");
    expect(x.endedAt!.getTime()).toBe(deadline.getTime() + 60_000);
    expect(x.filesDeleteAt!.getTime()).toBe(x.endedAt!.getTime() + 7 * DAY);
    expect(x.anonymiseAt!.getUTCFullYear()).toBe(x.endedAt!.getUTCFullYear() + 1);
    expect(await db.mailOutbox.count({ where: { template: "EXPIRED_NOTICE", toEmail: biz.sender.email } })).toBeGreaterThanOrEqual(1);
    expect(await db.envelopeEvent.count({ where: { envelopeId: e.id, action: "EXPIRED" } })).toBe(1);
    expect((await sign(e.recipients[0].accessToken!, "Camille Laurent")).status).toBe(409);
  });

  test("past the deadline, nobody signs even before the worker marks it expired", async () => {
    const e = await sent();
    await db.envelope.update({ where: { id: e.id }, data: { signingDeadline: new Date(Date.now() - 60_000) } });
    const res = await sign(e.recipients[0].accessToken!, "Camille Laurent");
    expect(res.status).toBe(409);
    expect(String(res.json.error)).toContain("deadline");
  });
});

/* ── Holds and anonymisation ───────────────────────────────────────────────── */

describe("legal holds and anonymisation", () => {
  test("a hold pauses deletion; its release gives 2 more days, never an instant purge", async () => {
    const e = await completed();
    await deliverAll();
    const held = await biz.settingsOp("hold.create", { reason: "Litige fournisseur en cours", envelopeCode: e.publicCode });
    expect(held.status).toBe(200);
    const due = e.after.filesDeleteAt!;
    await L.runLifecyclePass({ now: new Date(due.getTime() + DAY) });
    expect((await db.envelope.findUniqueOrThrow({ where: { id: e.id } })).filesDeletedAt).toBeNull();

    // Released after the date: what fell due waits 2 more days from the release.
    await db.envelope.update({ where: { id: e.id }, data: { filesDeleteAt: new Date(Date.now() - DAY) } });
    const hold = await db.legalHold.findFirstOrThrow({ where: { envelopeId: e.id, status: "ACTIVE" } });
    expect((await biz.settingsOp("hold.release", {}, hold.id)).status).toBe(200);
    const after = await db.envelope.findUniqueOrThrow({ where: { id: e.id } });
    expect(after.filesDeleteAt!.getTime()).toBeGreaterThan(Date.now() + 2 * DAY - 60_000);
    await L.runLifecyclePass({ now: new Date(Date.now() + DAY) });
    expect((await db.envelope.findUniqueOrThrow({ where: { id: e.id } })).filesDeletedAt).toBeNull();
    await L.runLifecyclePass({ now: new Date(Date.now() + 3 * DAY) });
    expect((await db.envelope.findUniqueOrThrow({ where: { id: e.id } })).filesDeletedAt).not.toBeNull();
  });

  test("anonymisation removes the parties and their data; the seal still verifies by digest and ledger entry", async () => {
    const e = await completed();
    await deliverAll();
    const oldToken = e.recipients[0].accessToken!;
    const r = await L.runLifecyclePass({ now: new Date(e.after.anonymiseAt!.getTime() + 60_000) });
    expect(r.anonymised).toBeGreaterThanOrEqual(1);
    const a = await db.envelope.findUniqueOrThrow({ where: { id: e.id }, include: { recipients: { orderBy: { order: "asc" } }, events: true } });
    expect(a.anonymisedAt).not.toBeNull();
    expect(a.filesDeletedAt).not.toBeNull(); // files go first
    expect(a.title).toBe(`Anonymised document ${e.publicCode}`);
    expect(a.recipients.map((x) => [x.name, x.email])).toEqual([["Signer 1", "anonymised-1@invalid"], ["Signer 2", "anonymised-2@invalid"]]);
    expect(a.recipients.every((x) => x.signatureImage === null && x.accessToken !== oldToken)).toBe(true);
    expect(a.events.filter((x) => x.action !== "ANONYMISED").every((x) => x.detail === null && x.ipHash === null)).toBe(true);
    expect(a.fields).toBeNull();
    expect(a.sealManifest).toBeNull();
    expect(a.sha256).toBe(e.after.sha256); // the digest stays
    expect(await db.recipient.findUnique({ where: { accessToken: oldToken } })).toBeNull();

    const v = await verifyEnvelopeCode(e.publicCode);
    expect(v.result).toBe("VERIFIED");
    if (v.result === "VERIFIED") {
      expect(v.envelope.seal.integrity).toBe("INTACT");
      expect(v.envelope.seal.lifecycle?.anonymisedAt).toBeTruthy();
      expect(v.envelope.seal.transparency.status).toBe("MATCHES");
      expect(v.envelope.signers.map((s) => s.email)).toEqual(["", ""]);
      expect(JSON.stringify(v)).not.toContain("client.example");
    }
  });
});

/* ── Workspace settings ────────────────────────────────────────────────────── */

describe("Settings, Data & retention", () => {
  test("plan limits are enforced; shortening re-dates envelopes, never sooner than in 2 days", async () => {
    const starter = await workspace("STARTER");
    expect((await starter.settingsOp("retention.save", { signedFilesDays: 365 })).status).toBe(400);
    expect((await starter.settingsOp("retention.save", { signedFilesDays: 90 })).status).toBe(200);
    expect((await starter.settingsOp("retention.save", { signedFilesDays: 30, deadlineDays: 500 })).status).toBe(400);

    const e = await completed();
    const before = e.after.filesDeleteAt!.getTime();
    const saved = await biz.settingsOp("retention.save", { signedFilesDays: 1 });
    expect(saved.status).toBe(200);
    const after = (await db.envelope.findUniqueOrThrow({ where: { id: e.id } })).filesDeleteAt!.getTime();
    expect(after).toBeLessThan(before);
    expect(after).toBeGreaterThan(Date.now() + 2 * DAY - 60_000);
    // Lengthening moves it out again.
    expect((await biz.settingsOp("retention.save", { signedFilesDays: 365 })).status).toBe(200);
    expect((await db.envelope.findUniqueOrThrow({ where: { id: e.id } })).filesDeleteAt!.getTime()).toBe(e.after.completedAt!.getTime() + 365 * DAY);
    await biz.settingsOp("retention.save", { signedFilesDays: 7 });
  });

  test("earlier envelopes are untouched until an admin applies the rules, with 7 days' notice", async () => {
    const old = await db.envelope.create({ data: {
      publicCode: `DOC-OLD${stamp % 100000}`, title: "Ancien contrat", titleLower: "ancien contrat", tenantId: biz.tenant.id, createdById: biz.sender.id,
      status: "COMPLETED", pages: 1, createdAt: new Date(Date.now() - 400 * DAY), completedAt: new Date(Date.now() - 399 * DAY), sealedAt: new Date(Date.now() - 399 * DAY),
    } });
    await L.runLifecyclePass({ now: new Date(Date.now() + 30 * DAY) });
    expect((await db.envelope.findUniqueOrThrow({ where: { id: old.id } })).filesDeletedAt).toBeNull();
    expect((await biz.settingsOp("retention.apply-earlier", {})).status).toBe(400); // needs the confirmation
    const applied = await biz.settingsOp("retention.apply-earlier", { confirm: true });
    expect(applied.status).toBe(200);
    const dated = await db.envelope.findUniqueOrThrow({ where: { id: old.id } });
    expect(dated.filesDeleteAt!.getTime()).toBeGreaterThanOrEqual(Date.now() + 7 * DAY - 60_000);
    expect(dated.anonymiseAt).not.toBeNull();
  });

  test("email bodies are cleared after 90 days; the delivery log stays", async () => {
    const row = await db.mailOutbox.create({ data: {
      tenantId: biz.tenant.id, toEmail: "someone@client.example", subject: "Old", template: "SIGN_INVITE", bodyText: "a signing link https://app/sign/x",
      linkUrl: "https://app/sign/x", status: "SENT", createdAt: new Date(Date.now() - 91 * DAY), sentAt: new Date(Date.now() - 91 * DAY),
    } });
    await L.runLifecyclePass();
    const cleared = await db.mailOutbox.findUniqueOrThrow({ where: { id: row.id } });
    expect(cleared).toMatchObject({ bodyText: "", linkUrl: null, status: "SENT", subject: "Old", toEmail: "someone@client.example" });
    expect(cleared.bodyClearedAt).not.toBeNull();
  });
});
