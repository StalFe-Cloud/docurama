/// <reference types="bun-types" />

/**
 * Customer invitations (src/lib/customer-invite.ts): a platform admin invites
 * a customer with a plan (free for N months, or complimentary) or without
 * one (they choose, a coupon applied); the customer joins at /join/<token>.
 *
 * Hermetic: scratch SQLite schema, in-process routes, mocked session cookie.
 *
 * Run: bun test e2e/customer-invite.test.ts
 */

import { afterAll, describe, expect, mock, test } from "bun:test";
import { PrismaClient } from "@prisma/client";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { Database } from "bun:sqlite";
import { NextRequest } from "next/server";

const DIR = mkdtempSync(join(tmpdir(), "customer-invite-e2e-"));
process.env.DATABASE_URL = `file:${join(DIR, "scratch.db").replace(/\\/g, "/")}`;
new Database(join(DIR, "scratch.db"), { create: true }).close();
execFileSync("node", ["node_modules/prisma/build/index.js", "db", "push", "--skip-generate"], { env: process.env, stdio: "pipe" });
delete process.env.STRIPE_SECRET_KEY;

let sessionToken: string | undefined;
mock.module("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "docurama_session" && sessionToken ? { value: sessionToken } : undefined) }),
  headers: async () => new Headers(),
}));

const db = new PrismaClient();
const invites = await import("../src/lib/customer-invite");
const joinRoute = await import("../src/app/api/join/[token]/route");
const billing = await import("../src/lib/billing");

afterAll(async () => {
  await db.$disconnect();
  await (await import("../src/lib/db")).db.$disconnect();
});

const admin = { id: "admin-1", name: "Adam Admin" };
const ORIGIN = "https://app.docurama.test";
let n = 0;
const email = (who: string) => `${who}.${Date.now()}.${++n}@client.example`;
const tokenOf = (link: string) => link.split("/join/")[1];

async function invite(data: Record<string, unknown>) {
  return invites.createCustomerInvitation(await invites.draftInvitation(data), admin, ORIGIN);
}
async function joinGet(token: string) {
  const res = await joinRoute.GET(new NextRequest(`${ORIGIN}/api/join/${token}`), { params: Promise.resolve({ token }) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}
async function joinPost(token: string, body: Record<string, unknown>) {
  const res = await joinRoute.POST(new NextRequest(`${ORIGIN}/api/join/${token}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ token }) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}
const account = { firstName: "Camille", lastName: "Laurent", password: "Signature2027", organization: "Atelier Laurent", consent: true };

describe("inviting", () => {
  test("the admin's choices are checked", async () => {
    await expect(invites.draftInvitation({ email: "nope" })).rejects.toThrow("email");
    await expect(invites.draftInvitation({ email: email("a"), access: "PLAN", planCode: "GOLD" })).rejects.toThrow("plan");
    await expect(invites.draftInvitation({ email: email("a"), access: "PLAN", planCode: "STARTER", freeMonths: 13 })).rejects.toThrow("1 to 12");
    await expect(invites.draftInvitation({ email: email("a"), access: "NONE", promoCode: "MISSING-1" })).rejects.toThrow("Coupon");
  });

  test("the email carries a personal link; only its hash is stored; one pending invitation per address", async () => {
    const to = email("camille");
    const { invitation, link } = await invite({ email: to, name: "Camille", company: "Atelier Laurent", access: "PLAN", planCode: "BUSINESS", freeMonths: 3, seats: 12, message: "Welcome aboard" });
    expect(link).toStartWith(`${ORIGIN}/join/`);
    expect(invitation.tokenHash).toBe(invites.tokenHash(tokenOf(link)));
    expect(JSON.stringify(invitation)).not.toContain(tokenOf(link));
    const mail = await db.mailOutbox.findFirstOrThrow({ where: { toEmail: to, template: "CUSTOMER_INVITE" } });
    expect(mail.linkUrl).toBe(link);
    expect(mail.bodyText).toContain("The Business plan for 12 users, with 3 months on us, no card needed.");
    expect(mail.bodyText).toContain("Welcome aboard");
    await expect(invite({ email: to, access: "PLAN", planCode: "STARTER" })).rejects.toThrow("already has a pending invitation");
  });

  test("French invitations are written in French", async () => {
    const to = email("louise");
    await invite({ email: to, name: "Louise", language: "fr", access: "PLAN", planCode: "STARTER", complimentary: true });
    const mail = await db.mailOutbox.findFirstOrThrow({ where: { toEmail: to, template: "CUSTOMER_INVITE" } });
    expect(mail.subject).toBe("Adam Admin vous invite sur Docurama");
    expect(mail.bodyText).toContain("Bonjour Louise,");
    expect(mail.bodyText).toContain("L'offre Starter, offerte (sans carte, sans date de fin).");
  });
});

describe("joining", () => {
  test("with a plan free for 3 months: a verified account, the plan with its seats, never charged, then it ends like a trial", async () => {
    process.env.PAYMENT_PROVIDER = "stripe";
    process.env.STRIPE_SECRET_KEY = "sk_test_only_for_enforcement";
    try {
      const to = email("camille");
      const { link } = await invite({ email: to, company: "Atelier Laurent", access: "PLAN", planCode: "BUSINESS", freeMonths: 3, seats: 12 });
      const token = tokenOf(link);
      const summary = await joinGet(token);
      expect(summary.status).toBe(200);
      expect(summary.json).toMatchObject({ email: to, access: "PLAN", plan: { code: "BUSINESS" }, accountExists: false, signedInAsInvitee: false });
      expect(summary.json.offer).toBe("The Business plan for 12 users, with 3 months on us, no card needed.");

      const joined = await joinPost(token, { op: "create", ...account });
      expect(joined.status).toBe(200);
      const user = await db.user.findUniqueOrThrow({ where: { email: to } });
      expect(user.emailVerifiedAt).not.toBeNull();
      const tenant = await db.tenant.findUniqueOrThrow({ where: { id: user.activeTenantId! }, include: { subscriptions: true, members: true } });
      expect([tenant.name, tenant.planCode, tenant.status]).toEqual(["Atelier Laurent", "BUSINESS", "ACTIVE"]);
      expect(tenant.members.map((m) => m.role)).toEqual(["OWNER"]);
      const sub = tenant.subscriptions[0];
      expect([sub.provider, sub.status, sub.seatLimitOverride, sub.mrrEur]).toEqual(["complimentary", "TRIALING", 12, 0]);
      expect(sub.renewalAt.getTime()).toBeGreaterThan(Date.now() + 88 * 86_400_000);
      expect((await billing.seatCapacity(tenant.id)).seatLimit).toBe(12);
      expect(billing.billingBlock(tenant, sub)).toBeNull();
      expect(billing.billingBlock(tenant, sub, new Date(sub.renewalAt.getTime() + 1000))).toBe("trial_expired");
      // Never charged: the renewal engine does not touch it, even once due.
      expect(await billing.renewDueSubscriptions(50, tenant.id, new Date(sub.renewalAt.getTime() + 1000))).toEqual([]);
      // The link is used up.
      expect((await joinGet(token)).status).toBe(410);
      expect((await joinPost(token, { op: "create", ...account })).status).toBe(410);
    } finally {
      delete process.env.PAYMENT_PROVIDER;
      delete process.env.STRIPE_SECRET_KEY;
    }
  });

  test("complimentary: no end date", async () => {
    const to = email("noemie");
    const { link } = await invite({ email: to, access: "PLAN", planCode: "STARTER", complimentary: true });
    expect((await joinPost(tokenOf(link), { op: "create", ...account })).status).toBe(200);
    const user = await db.user.findUniqueOrThrow({ where: { email: to } });
    const sub = await db.subscription.findFirstOrThrow({ where: { tenantId: user.activeTenantId! } });
    expect([sub.provider, sub.status]).toEqual(["complimentary", "ACTIVE"]);
    expect(sub.renewalAt.getUTCFullYear()).toBeGreaterThan(new Date().getUTCFullYear() + 90);
  });

  test("without a plan: they choose one, and the attached coupon is applied", async () => {
    await db.promoCode.create({ data: { code: "INVITE-MONTH", label: "Invitation month", freeMonths: 2 } });
    const to = email("hugo");
    const { link } = await invite({ email: to, access: "NONE", promoCode: "invite-month" });
    const summary = await joinGet(tokenOf(link));
    expect(summary.json.choosablePlans).toEqual(["SOLO", "STARTER", "BUSINESS"]);
    expect(summary.json.offer).toBe("Choose your plan; 2 months on us with code INVITE-MONTH, no card needed.");
    expect((await joinPost(tokenOf(link), { op: "create", ...account, planCode: "BUSINESS" })).status).toBe(200);
    const user = await db.user.findUniqueOrThrow({ where: { email: to } });
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: user.activeTenantId! }, include: { promoRedemption: true } });
    expect([tenant.planCode, tenant.status, tenant.promoRedemption?.source]).toEqual(["BUSINESS", "TRIAL", "invitation"]);
    expect(tenant.trialEndsAt!.getTime()).toBeGreaterThan(Date.now() + 58 * 86_400_000);
  });

  test("resend issues a new link and the old one stops working; revoke ends it", async () => {
    const to = email("ines");
    const first = await invite({ email: to, access: "PLAN", planCode: "SOLO", freeMonths: 1 });
    const second = await invites.resendCustomerInvitation(first.invitation.id, admin, ORIGIN);
    expect((await joinGet(tokenOf(first.link))).status).toBe(410);
    expect((await joinGet(tokenOf(second.link))).status).toBe(200);
    expect(second.invitation.resendCount).toBe(1);
    await db.customerInvitation.update({ where: { id: first.invitation.id }, data: { status: "REVOKED" } });
    expect((await joinGet(tokenOf(second.link))).status).toBe(410);
  });

  test("an existing account signs in, then the workspace is created for it", async () => {
    const to = email("existing");
    const user = await db.user.create({ data: { email: to, firstName: "Paul", lastName: "Roy", passwordHash: "unused" } });
    const { link } = await invite({ email: to, access: "PLAN", planCode: "STARTER", freeMonths: 2 });
    const token = tokenOf(link);
    expect((await joinGet(token)).json).toMatchObject({ accountExists: true, signedInAsInvitee: false });
    expect((await joinPost(token, { op: "create", ...account })).status).toBe(409);
    expect((await joinPost(token, { op: "accept", organization: "Roy Conseil" })).status).toBe(401);
    sessionToken = (await db.session.create({ data: { userId: user.id, expiresAt: new Date(Date.now() + 3_600_000) } })).id;
    try {
      expect((await joinGet(token)).json.signedInAsInvitee).toBe(true);
      expect((await joinPost(token, { op: "accept", organization: "Roy Conseil" })).status).toBe(200);
      const after = await db.user.findUniqueOrThrow({ where: { id: user.id } });
      const tenant = await db.tenant.findUniqueOrThrow({ where: { id: after.activeTenantId! } });
      expect([tenant.name, tenant.planCode]).toEqual(["Roy Conseil", "STARTER"]);
    } finally {
      sessionToken = undefined;
    }
  });
});
