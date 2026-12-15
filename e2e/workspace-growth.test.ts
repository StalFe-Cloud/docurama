/// <reference types="bun-types" />

/**
 * Workspace profile, self-signing, the knowledge-library search and the
 * referral wallet.
 *
 *  1. Settings → Account "save-org": rename, organisation ↔ individual, the
 *     company fields cleared for an individual, audit of the change.
 *  2. Self-signing ("send" with selfSign): the signed-in user is the only
 *     signer whatever the client sent, nobody is emailed, the signing link
 *     comes back, and signing through the account session completes it.
 *  3. searchBlogPosts: every word must match, titles first, accents folded.
 *  4. Referrals: a ?ref= code attaches at signup, the reward waits for the
 *     hold period, both sides are credited once, shared members and refunds
 *     get nothing, the yearly cap holds, and an invoice that used Stripe
 *     balance credit becomes one wallet debit.
 *
 * Hermetic: scratch SQLite schema, in-process routes, mocked session cookie.
 *
 * Run: bun test e2e/workspace-growth.test.ts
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

const DIR = mkdtempSync(join(tmpdir(), "growth-e2e-"));
const P = (name: string) => join(DIR, name).replace(/\\/g, "/");
process.env.DATABASE_URL = `file:${P("scratch.db")}`;
process.env.STORAGE_DIR = P("storage");
for (const k of ["S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "S3_ENDPOINT", "SMTP_URL", "EVIDENCE_PORTAL_URL",
  "PAYMENT_PROVIDER", "STRIPE_SECRET_KEY", "REFERRAL_REWARD_CENTS", "REFERRAL_WELCOME_CENTS", "REFERRAL_HOLD_DAYS", "REFERRAL_YEARLY_CAP"]) delete process.env[k];
process.env.REKOR_WITNESS = "off";
process.env.SEAL_TIMESTAMPS = "off";
process.env.DOCURAMA_KEY_ENCRYPTION_KEY = randomBytes(32).toString("hex");
new Database(P("scratch.db"), { create: true }).close();
execFileSync("node", ["node_modules/prisma/build/index.js", "db", "push", "--skip-generate"], { env: process.env, stdio: "pipe" });

let sessionToken: string | undefined;
mock.module("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "docurama_session" && sessionToken ? { value: sessionToken } : undefined) }),
  headers: async () => new Headers(),
}));

const db = new PrismaClient();
const envelopesRoute = await import("../src/app/api/workspace/envelopes/route");
const workspaceRoute = await import("../src/app/api/workspace/[section]/route");
const signRoute = await import("../src/app/api/sign/[token]/route");
const referrals = await import("../src/lib/referrals");

afterAll(async () => {
  await db.$disconnect();
  await (await import("../src/lib/db")).db.$disconnect();
});

const stamp = Date.now();
async function workspace(name: string, slug: string) {
  const tenant = await db.tenant.create({ data: { name, slug: `${slug}-${stamp}`, planCode: "BUSINESS", status: "ACTIVE" } });
  const user = await db.user.create({ data: {
    email: `${slug}.${stamp}@growth.example`, passwordHash: "fixture-not-a-credential", firstName: "Camille", lastName: slug,
    role: "WORKSPACE_ADMIN", status: "ACTIVE", activeTenantId: tenant.id,
  } });
  await db.member.create({ data: { userId: user.id, tenantId: tenant.id, role: "OWNER", status: "ACTIVE" } });
  const session = (await db.session.create({ data: { userId: user.id, expiresAt: new Date(Date.now() + 3_600_000) } })).id;
  return { tenant, user, session };
}

async function settingsOp(body: Record<string, unknown>) {
  const res = await workspaceRoute.POST(new NextRequest("https://app.docurama.test/api/workspace/settings", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ section: "settings" }) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

async function envelopesOp(body: Record<string, unknown>) {
  const res = await envelopesRoute.POST(new NextRequest("https://app.docurama.test/api/workspace/envelopes", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

async function signCall(token: string, payload: Record<string, unknown>, cookie?: string) {
  payload = await withConsent(db, token, payload);
  const res = await signRoute.POST(new NextRequest(`https://app.docurama.test/api/sign/${token}`, {
    method: "POST", headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(payload),
  }), { params: Promise.resolve({ token }) });
  const setCookie = res.headers.get("set-cookie");
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown>, cookie: setCookie ? setCookie.split(";")[0] : undefined };
}

describe("workspace profile", () => {
  test("rename and switch between organisation and individual; company fields go with the organisation", async () => {
    const w = await workspace("Vela Consulting", "vela");
    sessionToken = w.session;
    await db.tenant.update({ where: { id: w.tenant.id }, data: { industry: "Legal & Notary", companySize: "11-50" } });

    const toIndividual = await settingsOp({ op: "save-org", data: { name: "Camille Vela", billingEmail: "", accountType: "INDIVIDUAL", industry: "Real Estate" } });
    expect(toIndividual.status).toBe(200);
    let t = await db.tenant.findUniqueOrThrow({ where: { id: w.tenant.id } });
    expect([t.name, t.accountType, t.industry, t.companySize]).toEqual(["Camille Vela", "INDIVIDUAL", null, null]);
    const audit = await db.auditEvent.findFirst({ where: { tenantId: w.tenant.id, action: "org.profile.updated" }, orderBy: { at: "desc" } });
    expect(audit?.detail).toContain('name "Vela Consulting" -> "Camille Vela"');
    expect(audit?.detail).toContain("type ORGANIZATION -> INDIVIDUAL");

    const back = await settingsOp({ op: "save-org", data: { name: "Vela Conseil SAS", accountType: "ORGANIZATION", industry: "Legal & Notary", companySize: "1-10" } });
    expect(back.status).toBe(200);
    t = await db.tenant.findUniqueOrThrow({ where: { id: w.tenant.id } });
    expect([t.name, t.accountType, t.industry, t.companySize]).toEqual(["Vela Conseil SAS", "ORGANIZATION", "Legal & Notary", "1-10"]);

    // An unknown type is ignored, not stored; bad input is refused.
    expect((await settingsOp({ op: "save-org", data: { name: "Vela Conseil SAS", accountType: "ROBOT" } })).status).toBe(200);
    expect((await db.tenant.findUniqueOrThrow({ where: { id: w.tenant.id } })).accountType).toBe("ORGANIZATION");
    expect((await settingsOp({ op: "save-org", data: { name: "x".repeat(81) } })).status).toBe(400);
    expect((await settingsOp({ op: "save-org", data: { name: "Vela", billingEmail: "not-an-email" } })).status).toBe(400);
  });
});

describe("self-signing", () => {
  test("the signed-in user is the only signer, nobody is emailed, and the account session signs it", async () => {
    const w = await workspace("Atelier Solo", "solo");
    sessionToken = w.session;
    const title = `Attestation ${stamp}`;
    // Whatever recipients a client sends are replaced by the signed-in user.
    const res = await envelopesOp({ op: "send", data: {
      selfSign: true, title, routing: "SEQUENTIAL",
      recipients: [{ name: "Someone Else", email: "someone@else.example" }],
    } });
    expect(res.status).toBe(200);
    expect(String(res.json.signUrl)).toMatch(/^\/sign\/[A-Za-z0-9_-]{20,}$/);

    const env = await db.envelope.findFirstOrThrow({ where: { title }, include: { recipients: true, events: true } });
    expect(env.recipients.map((r) => [r.email, r.role, r.authMethod, r.status])).toEqual([[w.user.email, "SIGNER", "EMAIL_OTP", "PENDING"]]);
    expect(await db.mailOutbox.count({ where: { toEmail: "someone@else.example" } })).toBe(0);
    expect(await db.mailOutbox.count({ where: { toEmail: w.user.email, template: { in: ["INVITATION", "SIGN_REQUEST", "ENVELOPE_INVITE"] } } })).toBe(0);
    expect(env.events.find((e) => e.action === "SENT")?.detail).toContain("Self-signing");

    const token = String(res.json.signUrl).split("/").pop()!;
    // A code-protected signer cannot sign without verifying...
    expect((await signCall(token, { op: "sign", name: "Camille solo" })).status).toBe(403);
    // ...and the signed-in account verifies in one step.
    const verified = await signCall(token, { op: "verify-as-account" });
    expect(verified.status).toBe(200);
    expect(verified.cookie).toBeTruthy();
    const signed = await signCall(token, { op: "sign", name: "Camille solo" }, verified.cookie);
    expect(signed.status).toBe(200);
    const done = await db.envelope.findUniqueOrThrow({ where: { id: env.id } });
    expect(done.status).toBe("COMPLETED");
    const signedEvent = await db.envelopeEvent.findFirst({ where: { envelopeId: env.id, action: "SIGNED" } });
    expect(signedEvent?.detail ?? "").toMatch(/account/i);
  });

  test("another user's session cannot verify as the self-signer", async () => {
    const owner = await workspace("Atelier Duo", "duo");
    sessionToken = owner.session;
    const res = await envelopesOp({ op: "send", data: { selfSign: true, title: `Duo ${stamp}`, recipients: [] } });
    expect(res.status).toBe(200);
    const token = String(res.json.signUrl).split("/").pop()!;
    const intruder = await workspace("Intrus", "intrus");
    sessionToken = intruder.session;
    expect((await signCall(token, { op: "verify-as-account" })).status).toBe(403);
  });
});

describe("documents waiting for my signature", () => {
  async function selfSent(title: string) {
    const res = await envelopesOp({ op: "send", data: { selfSign: true, title, recipients: [] } });
    expect(res.status).toBe(200);
    return db.envelope.findFirstOrThrow({ where: { title }, include: { recipients: true } });
  }
  async function overview() {
    const res = await workspaceRoute.GET(new NextRequest("https://app.docurama.test/api/workspace/overview"), { params: Promise.resolve({ section: "overview" }) });
    expect(res.status).toBe(200);
    return (await res.json()) as {
      kpis: { awaitingMe: number };
      mySignQueue: { publicCode: string; tenantName: string; signHref: string | null }[];
    };
  }

  test("the home banner lists only what I can still act on, each opening my own signing page", async () => {
    const me = await workspace("Atelier Queue", "queue");
    const other = await workspace("Personal", "personal");

    sessionToken = me.session;
    const open = await selfSent(`Open ${stamp}`);
    const opened = await selfSent(`Opened ${stamp}`);
    await db.recipient.update({ where: { id: opened.recipients[0].id }, data: { status: "DELIVERED" } });
    const lapsed = await selfSent(`Lapsed ${stamp}`);
    await db.envelope.update({ where: { id: lapsed.id }, data: { signingDeadline: new Date(Date.now() - 60_000) } });
    const copy = await selfSent(`Copy ${stamp}`);
    await db.recipient.update({ where: { id: copy.recipients[0].id }, data: { role: "CC" } });

    // Another workspace asks me (by email) to sign: it shows too, from that workspace.
    sessionToken = other.session;
    const elsewhere = await selfSent(`Elsewhere ${stamp}`);
    await db.recipient.update({ where: { id: elsewhere.recipients[0].id }, data: { email: me.user.email } });

    sessionToken = me.session;
    const data = await overview();
    const byCode = new Map(data.mySignQueue.map((e) => [e.publicCode, e]));
    expect(byCode.has(open.publicCode)).toBe(true);
    expect(byCode.has(opened.publicCode)).toBe(true); // opened, not yet signed: still waiting
    expect(byCode.has(lapsed.publicCode)).toBe(false); // deadline passed: nothing to sign any more
    expect(byCode.has(copy.publicCode)).toBe(false); // a copy has nothing to sign
    expect(byCode.get(elsewhere.publicCode)?.tenantName).toBe("Personal");
    expect(byCode.get(open.publicCode)?.signHref).toBe(`/sign/${open.recipients[0].accessToken}`);
    expect(byCode.get(elsewhere.publicCode)?.signHref).toBe(`/sign/${elsewhere.recipients[0].accessToken}`);
    // The KPI counts the same documents as the banner.
    expect(data.kpis.awaitingMe).toBe(data.mySignQueue.length);

    // Signing it removes it from the banner.
    const token = open.recipients[0].accessToken;
    const verified = await signCall(token, { op: "verify-as-account" });
    expect((await signCall(token, { op: "sign", name: "Camille queue" }, verified.cookie)).status).toBe(200);
    expect((await overview()).mySignQueue.some((e) => e.publicCode === open.publicCode)).toBe(false);
  });

  test("a signed-in visitor of a signing or download page gets a way back to the portal", async () => {
    const { portalReturnFor } = await import("../src/lib/portal-return");
    const me = await workspace("Atelier Retour", "retour");
    const other = await workspace("Ailleurs", "ailleurs");
    sessionToken = me.session;
    expect(await portalReturnFor(me.tenant.id, "DOC-ABCD1234")).toEqual({ href: "/documents?code=DOC-ABCD1234", kind: "documents" });
    expect(await portalReturnFor(other.tenant.id, "DOC-ABCD1234")).toEqual({ href: "/", kind: "workspace" });
    sessionToken = undefined;
    expect(await portalReturnFor(me.tenant.id, "DOC-ABCD1234")).toBeNull();
  });
});

describe("knowledge library search", () => {
  test("all words must match, titles first, nothing for an empty query", async () => {
    const blog = await import("../src/lib/blog");
    const all = blog.listBlogPosts();
    expect(all.length).toBeGreaterThan(0);
    expect(blog.searchBlogPosts("").length).toBe(0);
    expect(blog.searchBlogPosts("zzqxnotaword").length).toBe(0);
    const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    for (const q of ["eidas", "signature evidence", "docurama"]) {
      const words = blog.searchWords(q);
      const hits = blog.searchBlogPosts(q);
      for (const p of hits) {
        const hay = fold(`${p.title} ${p.description} ${p.tags.join(" ")}`);
        expect(words.every((w) => hay.includes(w))).toBe(true);
      }
      // Every title match comes before every summary-only match.
      const inTitle = hits.map((p) => words.every((w) => fold(p.title).includes(w)));
      expect(inTitle).toEqual([...inTitle].sort((a, b) => Number(b) - Number(a)));
      // Nothing that matches is missed.
      expect(hits.length).toBe(all.filter((p) => words.every((w) => fold(`${p.title} ${p.description} ${p.tags.join(" ")}`).includes(w))).length);
    }
    expect(blog.searchBlogPosts("eidas").length).toBeGreaterThan(0);
  });

  test("searchWords folds accents, drops one-letter words and caps the query", async () => {
    const blog = await import("../src/lib/blog");
    expect(blog.searchWords("Signé à Paris: e-IDAS")).toEqual(["signe", "paris", "idas"]);
    expect(blog.searchWords("a ".repeat(500) + "word")).toEqual([]);
  });
});

describe("referrals and the wallet", () => {
  const day = 86_400_000;
  async function paid(tenantId: string, daysAgo: number, status = "PAID") {
    return db.payment.create({ data: {
      tenantId, provider: "stripe", kind: "checkout", planCode: "SOLO", amountCents: 1200, status,
      reference: `in_${randomBytes(6).toString("hex")}`, description: "Solo", paidAt: new Date(Date.now() - daysAgo * day),
    } });
  }

  test("a referral pays both sides once, after the hold period", async () => {
    const referrer = await workspace("Parrain SAS", "parrain");
    const code = await referrals.ensureReferralCode(referrer.tenant.id);
    expect(code).toMatch(/^[A-Z2-9]{8}$/);
    expect(await referrals.ensureReferralCode(referrer.tenant.id)).toBe(code); // stable

    const invited = await workspace("Filleul SARL", "filleul");
    expect(await db.$transaction((tx) => referrals.attachReferral(tx, invited.tenant.id, code.toLowerCase()))).toBe(true);
    // Unknown codes and a workspace's own code are ignored.
    const other = await workspace("Autre", "autre");
    expect(await db.$transaction((tx) => referrals.attachReferral(tx, other.tenant.id, "NOPE1234"))).toBe(false);
    expect(await db.$transaction((tx) => referrals.attachReferral(tx, referrer.tenant.id, code))).toBe(false);

    await paid(invited.tenant.id, 3);
    expect((await referrals.runReferralPass()).rewarded).toBe(0); // still in the 14-day hold
    await db.payment.updateMany({ where: { tenantId: invited.tenant.id }, data: { paidAt: new Date(Date.now() - 15 * day) } });
    expect((await referrals.runReferralPass()).rewarded).toBe(1);
    expect((await referrals.runReferralPass()).rewarded).toBe(0); // once only

    expect(await referrals.walletBalanceCents(referrer.tenant.id)).toBe(2000);
    expect(await referrals.walletBalanceCents(invited.tenant.id)).toBe(1000);
    const overview = await referrals.referralOverview(referrer.tenant.id, "https://docurama.eu");
    expect(overview).toMatchObject({ code, link: `https://docurama.eu/welcome?ref=${code}`, invited: 1, rewarded: 1, earnedCents: 2000, balanceCents: 2000, stripe: false });
  });

  test("shared members and refunded payments earn nothing; the yearly cap holds", async () => {
    const referrer = await workspace("Groupe Alpha", "alpha");
    const code = await referrals.ensureReferralCode(referrer.tenant.id);

    // The same person in both workspaces: a self-referral.
    const sister = await workspace("Alpha Filiale", "alpha-filiale");
    await db.member.create({ data: { userId: referrer.user.id, tenantId: sister.tenant.id, role: "ADMIN", status: "ACTIVE" } });
    await db.$transaction((tx) => referrals.attachReferral(tx, sister.tenant.id, code));
    await paid(sister.tenant.id, 20);

    // A refunded first payment.
    const refunded = await workspace("Remboursé", "rembourse");
    await db.$transaction((tx) => referrals.attachReferral(tx, refunded.tenant.id, code));
    await paid(refunded.tenant.id, 20, "REFUNDED");
    await paid(refunded.tenant.id, 1); // a later payment does not count as the first

    const before = await referrals.walletBalanceCents(referrer.tenant.id);
    const pass = await referrals.runReferralPass();
    expect(pass.skipped).toBeGreaterThanOrEqual(1);
    expect(await referrals.walletBalanceCents(referrer.tenant.id)).toBe(before);
    expect(await referrals.walletBalanceCents(sister.tenant.id)).toBe(0);
    const note = await db.walletEntry.findFirst({ where: { tenantId: sister.tenant.id } });
    expect(note?.note).toContain("share a member");

    // Yearly cap of 1: the second referral is recorded without credit.
    process.env.REFERRAL_YEARLY_CAP = "1";
    try {
      const capRef = await workspace("Plafond", "plafond");
      const capCode = await referrals.ensureReferralCode(capRef.tenant.id);
      for (const name of ["cap-a", "cap-b"]) {
        const w = await workspace(`Client ${name}`, name);
        await db.$transaction((tx) => referrals.attachReferral(tx, w.tenant.id, capCode));
        await paid(w.tenant.id, 20);
        await referrals.runReferralPass();
      }
      expect(await referrals.walletBalanceCents(capRef.tenant.id)).toBe(2000);
      expect(await db.walletEntry.count({ where: { tenantId: capRef.tenant.id, kind: "REFERRAL_REWARD" } })).toBe(2);
    } finally {
      delete process.env.REFERRAL_YEARLY_CAP;
    }
  });

  test("an invoice that used balance credit becomes one wallet debit", async () => {
    const w = await workspace("Client Stripe", "client-stripe");
    await db.walletEntry.create({ data: { tenantId: w.tenant.id, amountCents: 2000, kind: "ADJUSTMENT", note: "Test credit" } });
    await db.paymentCustomer.create({ data: { tenantId: w.tenant.id, provider: "stripe", externalId: `cus_${stamp}` } });
    const invoice = { id: `in_${stamp}`, number: "DOC-0001", customer: `cus_${stamp}`, starting_balance: -2000, ending_balance: -800 };
    expect(await referrals.applyInvoiceToWallet(invoice)).toBe(1200);
    expect(await referrals.applyInvoiceToWallet(invoice)).toBe(0); // webhook replay
    expect(await referrals.walletBalanceCents(w.tenant.id)).toBe(800);
    // Another product's customer, or an invoice with no credit, records nothing.
    expect(await referrals.applyInvoiceToWallet({ ...invoice, id: "in_other", customer: "cus_unknown" })).toBe(0);
    expect(await referrals.applyInvoiceToWallet({ ...invoice, id: "in_nocredit", starting_balance: 0, ending_balance: 0 })).toBe(0);
  });

  test("without Stripe, credits stay in the wallet", async () => {
    expect(await referrals.syncWalletToStripe()).toEqual({ synced: 0 });
  });
});

describe("old mail failures and expired invitations", () => {
  test("health counts only recent mail failures, and keeps the history beside them", async () => {
    const { outboxStats } = await import("../src/lib/mail");
    const before = await outboxStats();
    await db.mailOutbox.create({ data: {
      toEmail: `old.${stamp}@growth.example`, subject: "Old invitation", template: "TEAM_INVITE", status: "FAILED", bodyText: "x",
      attempts: 8, lastError: "Attempt budget exhausted; last acknowledgement unavailable", createdAt: new Date(Date.now() - 90 * 86_400_000),
    } });
    const after = await outboxStats();
    expect(after.failed).toBe(before.failed);
    expect(after.failedTotal).toBe(before.failedTotal + 1);
    expect(after.lastFailedAt).not.toBeNull();
    // Queued long ago but failed today: that is a live problem, counted by when delivery gave up.
    const failedAt = new Date();
    await db.mailOutbox.create({ data: {
      toEmail: `stuck.${stamp}@growth.example`, subject: "Queued for days", template: "SIGN_INVITE", status: "FAILED", bodyText: "x",
      attempts: 10, lastError: "relay refused", createdAt: new Date(Date.now() - 10 * 86_400_000), failedAt,
    } });
    const now = await outboxStats();
    expect(now.failed).toBe(before.failed + 1);
    expect(now.lastFailedAt).toBe(failedAt.toISOString());
  });

  test("sending an expired invitation again gives it a fresh link and a new expiry", async () => {
    const { tenant, user } = await workspace("Invites", "invites");
    const { createInvitation } = await import("../src/lib/onboarding");
    const email = `late.${stamp}@growth.example`;
    const old = await db.invitation.create({ data: {
      tenantId: tenant.id, email, role: "ADMIN", token: `inv_old_${stamp}`, invitedBy: "Camille invites", invitedById: user.id,
      expiresAt: new Date(Date.now() - 86_400_000),
    } });
    const again = await createInvitation({ tenantId: tenant.id, email, role: "ADMIN", invitedBy: "Camille invites", invitedById: user.id, origin: "https://app.docurama.test" });
    expect(again?.id).toBe(old.id);
    expect(again?.token).not.toBe(old.token);
    expect(again!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 13 * 86_400_000);
    expect(await db.invitation.count({ where: { tenantId: tenant.id, email, status: "PENDING" } })).toBe(1);
    expect(await db.mailOutbox.count({ where: { toEmail: email, template: "TEAM_INVITE", status: "QUEUED" } })).toBe(1);
  });
});
