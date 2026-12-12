/// <reference types="bun-types" />

/**
 * Signing order (src/lib/routing.ts, src/lib/route-send.ts): everyone at
 * once, one after another, and custom steps with "everyone" or "any one of";
 * approvers; who is emailed when; replacing a recipient; delegation; and the
 * v3 seal binding the route. The engine is tested pure, then end to end
 * through the real send, sign and envelope routes (the outbox is checked:
 * later steps are never emailed before their turn).
 *
 * Hermetic: scratch SQLite schema, in-process routes, mocked session cookie.
 *
 * Run: bun test e2e/routing.test.ts
 */

import { afterAll, describe, expect, mock, setDefaultTimeout, test } from "bun:test";
import { PrismaClient } from "@prisma/client";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { Database } from "bun:sqlite";
import { NextRequest } from "next/server";
import { withConsent } from "./consent-ack";

setDefaultTimeout(30_000);

const DIR = mkdtempSync(join(tmpdir(), "routing-e2e-"));
const P = (name: string) => join(DIR, name).replace(/\\/g, "/");
process.env.DATABASE_URL = `file:${P("scratch.db")}`;
process.env.STORAGE_DIR = P("storage");
for (const k of ["S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "S3_ENDPOINT", "SMTP_URL", "EVIDENCE_PORTAL_URL"]) delete process.env[k];
process.env.REKOR_WITNESS = "off";
process.env.SEAL_TIMESTAMPS = "off";
process.env.DOCURAMA_KEY_ENCRYPTION_KEY = randomBytes(32).toString("hex");
new Database(P("scratch.db"), { create: true }).close();
execFileSync("node", ["node_modules/prisma/build/index.js", "db", "push", "--skip-generate"], { env: process.env, stdio: "pipe" });

// The workspace routes read the session cookie through next/headers.
let sessionToken: string | undefined;
mock.module("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "docurama_session" && sessionToken ? { value: sessionToken } : undefined) }),
  headers: async () => new Headers(),
}));

const db = new PrismaClient();
const routing = await import("../src/lib/routing");
const envelopesRoute = await import("../src/app/api/workspace/envelopes/route");
const signRoute = await import("../src/app/api/sign/[token]/route");
const { verifyEnvelopeCode } = await import("../src/lib/verify");

afterAll(async () => {
  await db.$disconnect();
  await (await import("../src/lib/db")).db.$disconnect();
});

/* ── The engine, pure ──────────────────────────────────────────────────────── */

type R = { id: string; role: string; step: number; status: string; order: number; name: string };
const people = (spec: [string, string, number, string][]): R[] =>
  spec.map(([name, role, step, status], i) => ({ id: name, name, role, step, status, order: i + 1 }));

describe("routing engine", () => {
  test("planRoute: the three modes are shapes of one model; copy recipients are outside the route", () => {
    const input = [{ role: "SIGNER" as const }, { role: "CC" as const }, { role: "APPROVER" as const }, { role: "SIGNER" as const }];
    expect(routing.planRoute("PARALLEL", input).steps).toEqual([1, 0, 1, 1]);
    expect(routing.planRoute("SEQUENTIAL", input).steps).toEqual([1, 0, 2, 3]);
    const custom = routing.planRoute("STEPS", [
      { role: "SIGNER", step: 3 }, { role: "SIGNER", step: 3 }, { role: "SIGNER", step: 7 }, { role: "SIGNER", step: 7 }, { role: "CC" },
    ], { "7": "ANY", "3": "ALL", "9": "ANY" });
    expect(custom.steps).toEqual([1, 1, 2, 2, 0]);
    expect(custom.rules).toEqual({ "2": "ANY" });
  });

  test("planRoute refuses impossible routes", () => {
    expect(() => routing.planRoute("SEQUENTIAL", [{ role: "APPROVER" }, { role: "CC" }])).toThrow(routing.RouteError);
    expect(() => routing.planRoute("STEPS", [{ role: "SIGNER" }])).toThrow(/step from 1/);
    expect(() => routing.planRoute("STEPS", [{ role: "SIGNER", step: 0 }])).toThrow(routing.RouteError);
    expect(() => routing.planRoute("STEPS", [{ role: "SIGNER", step: 51 }])).toThrow(routing.RouteError);
  });

  test("one after another: each action invites the next person, the last completes", () => {
    let r = people([["Ann", "SIGNER", 1, "PENDING"], ["Bob", "SIGNER", 2, "WAITING"], ["Cid", "CC", 0, "PENDING"]]);
    expect(routing.canAct(r[0], r, {})).toBe(true);
    expect(routing.canAct(r[1], r, {})).toBe(false);
    expect(routing.canAct(r[2], r, {})).toBe(false); // copy recipients never act
    r = r.map((p) => (p.id === "Ann" ? { ...p, status: "SIGNED" } : p));
    expect(routing.advance(r, {})).toEqual({ complete: false, step: 2, invite: ["Bob"], skip: [] });
    r = r.map((p) => (p.id === "Bob" ? { ...p, status: "SIGNED" } : p));
    expect(routing.advance(r, {})).toEqual({ complete: true, step: null, invite: [], skip: [] });
  });

  test("custom steps: \"any one of\" completes on the first action and skips the others", () => {
    const rules = { "2": "ANY" as const };
    let r = people([
      ["Ann", "SIGNER", 1, "SIGNED"], ["Ben", "SIGNER", 1, "SIGNED"],
      ["Dir1", "SIGNER", 2, "PENDING"], ["Dir2", "SIGNER", 2, "DELIVERED"],
      ["Rev", "APPROVER", 3, "WAITING"],
    ]);
    expect(routing.dueNow(r, rules).map((p) => p.id)).toEqual(["Dir1", "Dir2"]);
    r = r.map((p) => (p.id === "Dir2" ? { ...p, status: "SIGNED" } : p));
    expect(routing.advance(r, rules)).toEqual({ complete: false, step: 3, invite: ["Rev"], skip: ["Dir1"] });
    expect(routing.routeProgress(r, rules)).toMatchObject({ index: 3, total: 3, waitingOn: ["Rev"] });
    expect(routing.describeRoute("STEPS", r, rules)).toBe("1. all of Ann, Ben → 2. any one of Dir1, Dir2 → 3. Rev");
  });

  test("\"everyone\" steps wait for every person; approvers count as actors", () => {
    const r = people([["Ann", "SIGNER", 1, "SIGNED"], ["Ben", "SIGNER", 1, "PENDING"], ["Rev", "APPROVER", 2, "WAITING"]]);
    expect(routing.advance(r, {})).toEqual({ complete: false, step: 1, invite: [], skip: [] });
    expect(routing.canAct(r[2], r, {})).toBe(false);
  });

  test("envelopes sent before signing order (everyone invited, step = order) behave as before", () => {
    let r = people([["Ann", "SIGNER", 1, "PENDING"], ["Bob", "SIGNER", 2, "PENDING"]]);
    expect(routing.canAct(r[1], r, {})).toBe(false); // Ann signs first, as before
    r = r.map((p) => (p.id === "Ann" ? { ...p, status: "SIGNED" } : p));
    // Bob already has his link: nobody is invited twice.
    expect(routing.advance(r, {})).toEqual({ complete: false, step: 2, invite: [], skip: [] });
    expect(routing.canAct(r[1], r, {})).toBe(true);
  });
});

/* ── End to end through the routes ─────────────────────────────────────────── */

const stamp = Date.now();
const tenant = await db.tenant.create({ data: { name: "Atelier Routage", slug: `routage-${stamp}`, planCode: "BUSINESS", status: "ACTIVE" } });
const sender = await db.user.create({ data: {
  email: `ines.${stamp}@atelier.example`, passwordHash: "fixture-not-a-credential", firstName: "Inès", lastName: "Garnier",
  role: "WORKSPACE_ADMIN", status: "ACTIVE", activeTenantId: tenant.id,
} });
await db.member.create({ data: { userId: sender.id, tenantId: tenant.id, role: "OWNER", status: "ACTIVE" } });
sessionToken = (await db.session.create({ data: { userId: sender.id, expiresAt: new Date(Date.now() + 3_600_000) } })).id;
// Webhooks are queued in the transaction whether or not the endpoint answers.
await db.webhookEndpoint.create({ data: { tenantId: tenant.id, url: "https://hooks.atelier.example/docurama", events: "*", secretMasked: "whsec_••••" } });

let n = 0;
const email = (who: string) => `${who}.${stamp}.${n}@client.example`;

async function envelopesOp(body: Record<string, unknown>) {
  const res = await envelopesRoute.POST(new NextRequest("https://app.docurama.test/api/workspace/envelopes", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

async function send(recipients: Record<string, unknown>[], extra: Record<string, unknown> = {}) {
  n++;
  const title = `Contrat routage ${n}`;
  const res = await envelopesOp({ op: "send", data: { title, recipients: recipients.map((r) => ({ ...r, email: email(String(r.who)) })), ...extra } });
  expect(res.status).toBe(200);
  const env = await db.envelope.findFirstOrThrow({ where: { title }, include: { recipients: { orderBy: { order: "asc" } } } });
  const by = (who: string) => env.recipients.find((r) => r.email === email(who))!;
  return { env, by };
}

async function sign(token: string, body: Record<string, unknown>) {
  if (body.op === "sign") body = await withConsent(db, token, body);
  const res = await signRoute.POST(new NextRequest(`https://app.docurama.test/api/sign/${token}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ token }) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

const mails = (to: string, template?: string) => db.mailOutbox.findMany({ where: { toEmail: to, ...(template ? { template } : {}) } });
const fresh = (id: string) => db.recipient.findUniqueOrThrow({ where: { id } });

describe("one after another", () => {
  test("only the first signer is emailed; each signature invites the next; reminders follow the turn", async () => {
    const { env, by } = await send([
      { who: "ann", name: "Ann Martin" }, { who: "bob", name: "Bob Durand" }, { who: "cid", name: "Cid Copy", role: "CC" },
    ], { routing: "SEQUENTIAL" });
    expect(env.routing).toBe("SEQUENTIAL");
    expect(env.recipients.map((r) => `${r.role}:${r.step}:${r.status}`)).toEqual(["SIGNER:1:PENDING", "SIGNER:2:WAITING", "CC:0:PENDING"]);
    expect(by("ann").invitedAt).not.toBeNull();
    expect(by("bob").invitedAt).toBeNull();
    expect(await mails(email("ann"), "SIGN_INVITE")).toHaveLength(1);
    expect(await mails(email("bob"))).toHaveLength(0);
    expect(await mails(email("cid"), "COPY_NOTICE")).toHaveLength(1);
    const turns = await db.webhookDelivery.findMany({ where: { event: "recipient.turn", payload: { contains: env.publicCode } } });
    expect(turns.map((t) => (JSON.parse(t.payload ?? "{}") as { data: { recipient: { email: string } } }).data.recipient.email)).toEqual([email("ann")]);

    // Bob's link exists but it is not his turn.
    const early = await sign(by("bob").accessToken, { op: "sign", name: "Bob Durand" });
    expect(early.status).toBe(409);
    expect(String(early.json.error)).toContain("not your turn yet: waiting on Ann Martin");

    // A manual reminder goes to Ann only.
    expect((await envelopesOp({ op: "remind", id: env.id })).status).toBe(200);
    expect(await mails(email("ann"), "REMINDER")).toHaveLength(1);
    expect(await mails(email("bob"), "REMINDER")).toHaveLength(0);

    const first = await sign(by("ann").accessToken, { op: "sign", name: "Ann Martin" });
    expect(first.status).toBe(200);
    expect(first.json.sealed).toBe(false);
    expect(first.json.waitingOn).toEqual(["Bob Durand"]);
    expect((await fresh(by("bob").id)).status).toBe("PENDING");
    expect(await mails(email("bob"), "SIGN_INVITE")).toHaveLength(1);
    const alert = (await mails(sender.email, "SIGNED_NOTICE")).find((m) => m.subject.includes(env.title))!;
    expect(alert.bodyText).toContain("Now waiting on: Bob Durand.");
    const turn = await db.envelopeEvent.findFirstOrThrow({ where: { envelopeId: env.id, action: "TURN" } });
    expect(turn.detail).toContain("Step 2 of 2");

    const second = await sign(by("bob").accessToken, { op: "sign", name: "Bob Durand" });
    expect(second.json.sealed).toBe(true);
    const sealed = await db.envelope.findUniqueOrThrow({ where: { id: env.id } });
    expect(sealed.sealFormat).toBe("docurama-seal/3");
    expect(JSON.parse(sealed.sealManifest!).routing).toEqual({ mode: "SEQUENTIAL", rules: {} });
    const v = await verifyEnvelopeCode(sealed.publicCode);
    expect(v.result).toBe("VERIFIED");
  });

  test("the workspace default applies when the sender does not choose", async () => {
    await db.esignPreferences.upsert({ where: { tenantId: tenant.id }, create: { tenantId: tenant.id, defaultRouting: "PARALLEL" }, update: { defaultRouting: "PARALLEL" } });
    const { env } = await send([{ who: "ann", name: "Ann Martin" }, { who: "bob", name: "Bob Durand" }]);
    expect(env.routing).toBe("PARALLEL");
    expect(env.recipients.map((r) => r.status)).toEqual(["PENDING", "PENDING"]);
    expect(await mails(email("bob"), "SIGN_INVITE")).toHaveLength(1);
    await db.esignPreferences.update({ where: { tenantId: tenant.id }, data: { defaultRouting: "SEQUENTIAL" } });
  });
});

describe("custom steps with approvers", () => {
  test("parallel pair, then any one of two directors, then an approver; the route is sealed", async () => {
    const { env, by } = await send([
      { who: "ann", name: "Ann Martin", step: 1 }, { who: "ben", name: "Ben Petit", step: 1 },
      { who: "dir1", name: "Dora Director", step: 2 }, { who: "dir2", name: "Dan Director", step: 2 },
      { who: "rev", name: "Rita Review", role: "APPROVER", step: 3 },
      { who: "cc", name: "Carl Copy", role: "CC" },
    ], { routing: "STEPS", stepRules: { "2": "ANY" } });
    expect(env.stepRules).toBe('{"2":"ANY"}');
    expect(env.recipients.map((r) => `${r.step}:${r.status}`)).toEqual(["1:PENDING", "1:PENDING", "2:WAITING", "2:WAITING", "3:WAITING", "0:PENDING"]);

    expect((await sign(by("ann").accessToken, { op: "sign", name: "Ann Martin" })).json.waitingOn).toEqual(["Ben Petit"]);
    expect(await mails(email("dir1"))).toHaveLength(0);
    expect((await sign(by("ben").accessToken, { op: "sign", name: "Ben Petit" })).json.waitingOn).toEqual(["Dora Director", "Dan Director"]);
    expect(await mails(email("dir1"), "SIGN_INVITE")).toHaveLength(1);
    expect(await mails(email("dir2"), "SIGN_INVITE")).toHaveLength(1);

    // Dan signs first: Dora is not needed any more, and told so.
    const dan = await sign(by("dir2").accessToken, { op: "sign", name: "Dan Director" });
    expect(dan.json.waitingOn).toEqual(["Rita Review"]);
    expect((await fresh(by("dir1").id)).status).toBe("SKIPPED");
    expect(await mails(email("dir1"), "NOT_NEEDED_NOTICE")).toHaveLength(1);
    const late = await sign(by("dir1").accessToken, { op: "sign", name: "Dora Director" });
    expect(late.status).toBe(409);
    expect(String(late.json.error)).toContain("nothing more is needed");
    const approval = await mails(email("rev"), "APPROVAL_REQUEST");
    expect(approval).toHaveLength(1);
    expect(approval[0].subject).toContain("asks for your approval");

    // An approver approves; signing is refused, and approving needs confirmation.
    expect((await sign(by("rev").accessToken, { op: "sign", name: "Rita Review" })).status).toBe(409);
    expect((await sign(by("rev").accessToken, { op: "approve" })).status).toBe(400);
    const approved = await sign(by("rev").accessToken, { op: "approve", confirm: true, note: "Budget checked" });
    expect(approved.status).toBe(200);
    expect(approved.json.sealed).toBe(true);

    const done = await db.envelope.findUniqueOrThrow({ where: { id: env.id }, include: { recipients: true } });
    expect(done.status).toBe("COMPLETED");
    const m = JSON.parse(done.sealManifest!) as { routing: unknown; recipients: { name: string; step: number; status: string }[] };
    expect(m.routing).toEqual({ mode: "STEPS", rules: { "2": "ANY" } });
    expect(m.recipients.map((r) => `${r.name}:${r.step}:${r.status}`).sort()).toEqual([
      "Ann Martin:1:SIGNED", "Ben Petit:1:SIGNED", "Carl Copy:0:PENDING", "Dan Director:2:SIGNED", "Dora Director:2:SKIPPED", "Rita Review:3:APPROVED",
    ]);
    const approvedEvent = await db.envelopeEvent.findFirstOrThrow({ where: { envelopeId: env.id, action: "APPROVED" } });
    expect(approvedEvent.detail).toContain("Note: Budget checked");
    // Files go to everyone who took part and the copy recipient, not to the director who was not needed.
    expect(await mails(email("dir1"), "DOCUMENT_COPY")).toHaveLength(0);
    for (const who of ["ann", "ben", "dir2", "rev", "cc"]) expect(await mails(email(who), "DOCUMENT_COPY")).toHaveLength(1);
    const v = await verifyEnvelopeCode(done.publicCode);
    expect(v.result).toBe("VERIFIED");
    if (v.result === "VERIFIED") expect(v.envelope.seal.scope).toContain("signing-order");
  });

  test("an approver who rejects ends the envelope", async () => {
    const { env, by } = await send([
      { who: "rev", name: "Rita Review", role: "APPROVER" }, { who: "ann", name: "Ann Martin" },
    ], { routing: "SEQUENTIAL" });
    const rejected = await sign(by("rev").accessToken, { op: "decline", reason: "Wrong amount" });
    expect(rejected.status).toBe(200);
    expect((await db.envelope.findUniqueOrThrow({ where: { id: env.id } })).status).toBe("DECLINED");
    const event = await db.envelopeEvent.findFirstOrThrow({ where: { envelopeId: env.id, action: "DECLINED" } });
    expect(event.detail).toContain("Rejected by approver Rita Review");
    expect(await mails(email("ann"))).toHaveLength(0);
  });

  test("a waiting recipient cannot decline before their turn", async () => {
    const { by } = await send([{ who: "ann", name: "Ann Martin" }, { who: "bob", name: "Bob Durand" }], { routing: "SEQUENTIAL" });
    const res = await sign(by("bob").accessToken, { op: "decline", reason: "Early" });
    expect(res.status).toBe(409);
  });

  test("a route without a signer is refused at sending", async () => {
    const res = await envelopesOp({ op: "send", data: { title: "Approvals only", routing: "SEQUENTIAL", recipients: [{ name: "Rita", email: email("rev"), role: "APPROVER" }] } });
    expect(res.status).toBe(400);
  });
});

describe("changing people", () => {
  test("the sender replaces a signer: new link, fields follow, the old link stops working", async () => {
    const fields = [{ id: "sig-bob", type: "signature", pageNumber: 1, x: 10, y: 80, width: 30, height: 6, recipientEmail: "" }];
    n++;
    const bobEmail = `bob.${stamp}.${n}@client.example`;
    fields[0].recipientEmail = bobEmail;
    const title = `Contrat remplacement ${n}`;
    expect((await envelopesOp({ op: "send", data: { title, routing: "SEQUENTIAL", fields, recipients: [
      { name: "Ann Martin", email: `ann.${stamp}.${n}@client.example` }, { name: "Bob Durand", email: bobEmail },
    ] } })).status).toBe(200);
    const env = await db.envelope.findFirstOrThrow({ where: { title }, include: { recipients: { orderBy: { order: "asc" } } } });
    const [ann, bob] = env.recipients;

    // Bob is still waiting: replacing him invites nobody yet and tells him nothing (he had no link).
    const newBob = `beatrice.${stamp}.${n}@client.example`;
    const swapped = await envelopesOp({ op: "replaceRecipient", id: env.id, data: { recipientId: bob.id, name: "Béatrice Roy", email: newBob, reason: "Bob left the company" } });
    expect(swapped.status).toBe(200);
    expect(String(swapped.json.message)).toContain("will be invited when their step's turn comes");
    const after = await fresh(bob.id);
    expect([after.name, after.email, after.status, after.step]).toEqual(["Béatrice Roy", newBob, "WAITING", 2]);
    expect(after.accessToken).not.toBe(bob.accessToken);
    expect(JSON.parse((await db.envelope.findUniqueOrThrow({ where: { id: env.id } })).fields!)[0].recipientEmail).toBe(newBob);
    expect(await mails(bobEmail)).toHaveLength(0);
    expect((await sign(bob.accessToken, { op: "view" })).status).toBe(404);

    // Ann already had her link: the new person is invited at once and Ann is told hers stopped working.
    const newAnn = `alice.${stamp}.${n}@client.example`;
    expect((await envelopesOp({ op: "replaceRecipient", id: env.id, data: { recipientId: ann.id, name: "Alice Noir", email: newAnn } })).status).toBe(200);
    expect(await mails(newAnn, "SIGN_INVITE")).toHaveLength(1);
    expect(await mails(ann.email, "WITHDRAWN_NOTICE")).toHaveLength(1);
    expect((await sign(ann.accessToken, { op: "view" })).status).toBe(404);
    const replaced = await db.envelopeEvent.findMany({ where: { envelopeId: env.id, action: "REPLACED" } });
    expect(replaced).toHaveLength(2);
    expect(replaced.some((e) => e.detail?.includes("Reason: Bob left the company"))).toBe(true);

    // Someone already on the envelope cannot take a second place.
    expect((await envelopesOp({ op: "replaceRecipient", id: env.id, data: { recipientId: (await fresh(ann.id)).id, name: "Dup", email: newBob } })).status).toBe(409);

    // The new people sign it through.
    expect((await sign((await fresh(ann.id)).accessToken, { op: "sign", name: "Alice Noir" })).status).toBe(200);
    const last = await sign((await fresh(bob.id)).accessToken, { op: "sign", name: "Béatrice Roy" });
    expect(last.json.sealed).toBe(true);
    expect((await verifyEnvelopeCode(env.publicCode)).result).toBe("VERIFIED");
  });

  test("delegation is off by default; when allowed, a signer forwards it and the sender is told", async () => {
    const { env, by } = await send([{ who: "ann", name: "Ann Martin" }], { routing: "SEQUENTIAL" });
    const colleague = `colleague.${stamp}.${n}@client.example`;
    const refused = await sign(by("ann").accessToken, { op: "delegate", name: "Paul Collègue", email: colleague, reason: "On leave" });
    expect(refused.status).toBe(403);

    await db.esignPreferences.update({ where: { tenantId: tenant.id }, data: { allowDelegation: true } });
    try {
      expect((await sign(by("ann").accessToken, { op: "delegate", name: "Paul Collègue", email: colleague, reason: "" })).status).toBe(400);
      const ok = await sign(by("ann").accessToken, { op: "delegate", name: "Paul Collègue", email: colleague, reason: "On leave" });
      expect(ok.status).toBe(200);
      const now = await fresh(by("ann").id);
      expect([now.name, now.email, now.status]).toEqual(["Paul Collègue", colleague, "PENDING"]);
      expect(await mails(colleague, "SIGN_INVITE")).toHaveLength(1);
      const told = await mails(sender.email, "DELEGATED_NOTICE");
      expect(told.some((m) => m.subject.includes(env.title) && m.bodyText.includes("On leave"))).toBe(true);
      expect((await sign(by("ann").accessToken, { op: "view" })).status).toBe(404);
      const event = await db.envelopeEvent.findFirstOrThrow({ where: { envelopeId: env.id, action: "DELEGATED" } });
      expect(event.actor).toBe("Ann Martin");
      expect((await sign(now.accessToken, { op: "sign", name: "Paul Collègue" })).json.sealed).toBe(true);
    } finally {
      await db.esignPreferences.update({ where: { tenantId: tenant.id }, data: { allowDelegation: false } });
    }
  });
});
