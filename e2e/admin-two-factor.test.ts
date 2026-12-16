/// <reference types="bun-types" />

/**
 * Two-factor for accounts without a workspace (the platform admin), and
 * "Enforce two-factor" (Admin → Users) leading to enrollment at the next
 * sign-in instead of a locked account.
 *
 * Run alone: bun test e2e/admin-two-factor.test.ts. Owns a fresh scratch DB
 * and next/headers, like e2e/admin-privacy.test.ts.
 */

import { afterAll, describe, expect, mock, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { Database } from "bun:sqlite";

const scratchDir = mkdtempSync(join(tmpdir(), "docurama-2fa-"));
process.env.DATABASE_URL = `file:${join(scratchDir, "twofactor.db").replace(/\\/g, "/")}`;
new Database(join(scratchDir, "twofactor.db"), { create: true }).close();
execFileSync("node", ["node_modules/prisma/build/index.js", "db", "push", "--skip-generate"], { env: process.env, stdio: "pipe" });

let cookieToken: string | undefined;
mock.module("next/headers", () => ({
  cookies: async () => ({ get: () => (cookieToken ? { value: cookieToken } : undefined) }),
  headers: async () => new Headers(),
}));

const { db } = await import("../src/lib/db");
const { hashPassword } = await import("../src/lib/auth");
const { base32Decode } = await import("../src/lib/totp");
const workspaceRoute = await import("../src/app/api/workspace/[section]/route");
const adminRoute = await import("../src/app/api/admin/[section]/route");
const loginRoute = await import("../src/app/api/auth/login/route");

afterAll(async () => {
  await db.$disconnect();
  rmSync(scratchDir, { recursive: true, force: true });
});

/** RFC 6238 code for now (SHA-1, 30 s, 6 digits), as authenticator apps compute it. */
function totp(secret: string): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const h = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

const PASSWORD = "Correct-horse-2026";
const admin = await db.user.create({ data: { email: "platform@docurama.example", firstName: "Plat", lastName: "Form", passwordHash: hashPassword(PASSWORD), role: "PLATFORM_ADMIN" } });
const adminSession = (await db.session.create({ data: { userId: admin.id, expiresAt: new Date(Date.now() + 3600_000) } })).id;

async function settingsOp(op: string, data: Record<string, unknown> = {}) {
  cookieToken = adminSession;
  const res = await workspaceRoute.POST(new NextRequest("http://127.0.0.1:3000/api/workspace/settings", {
    method: "POST", body: JSON.stringify({ op, data }), headers: { "content-type": "application/json" },
  }), { params: Promise.resolve({ section: "settings" }) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}
async function login(body: Record<string, unknown>) {
  const res = await loginRoute.POST(new NextRequest("http://127.0.0.1:3000/api/auth/login", {
    method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" },
  }));
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

describe("two-factor without a workspace", () => {
  test("a platform admin enrols an authenticator from the admin console", async () => {
    const start = await settingsOp("2fa.start");
    expect(start.status).toBe(200);
    const secret = String(start.json.secret);
    expect(start.json.qrSvg).toBeTruthy();
    expect((await settingsOp("2fa.enable", { code: "000000" })).status).toBe(401);
    const enabled = await settingsOp("2fa.enable", { code: totp(secret) });
    expect(enabled.status).toBe(200);
    expect(enabled.json.recoveryCodes).toHaveLength(10);
    expect(await db.user.findUniqueOrThrow({ where: { id: admin.id } })).toMatchObject({ totpEnabled: true, totpPendingSecret: null });
    // The next sign-in asks for a code.
    expect((await login({ email: admin.email, password: PASSWORD })).json).toMatchObject({ requiresOtp: true });
  });
});

describe("Enforce two-factor (Admin → Users)", () => {
  test("leads to enrollment at the next sign-in, not a locked account", async () => {
    const member = await db.user.create({ data: { email: "hugo@stalfe.example", firstName: "Hugo", lastName: "Moreau", passwordHash: hashPassword(PASSWORD), role: "MEMBER" } });
    cookieToken = adminSession;
    // The admin session must be fresh after the admin's own enrollment above.
    await db.session.update({ where: { id: adminSession }, data: { mfaVerifiedAt: new Date() } });
    const forced = await adminRoute.POST(new NextRequest("http://127.0.0.1:3000/api/admin/users", {
      method: "POST", body: JSON.stringify({ op: "force-2fa", id: member.id }), headers: { "content-type": "application/json" },
    }), { params: Promise.resolve({ section: "users" }) });
    expect(forced.status).toBe(200);

    const first = await login({ email: member.email, password: PASSWORD });
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ requiresEnrollment: true });
    const secret = String(first.json.secret);
    const done = await login({ email: member.email, password: PASSWORD, enrollment: true, challenge: first.json.challenge, otp: totp(secret) });
    expect(done.status).toBe(200);
    expect(done.json.recoveryCodes).toHaveLength(10);
    const after = await db.user.findUniqueOrThrow({ where: { id: member.id } });
    expect(after.totpEnabled).toBe(true);
    expect(after.totpSecret).not.toBeNull();
  });
});
