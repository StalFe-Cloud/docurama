/// <reference types="bun-types" />

/**
 * The platform admin console sees envelope metadata, never content.
 *
 * Run alone: bun test e2e/admin-privacy.test.ts. Owns a fresh scratch DB and
 * next/headers, like e2e/lead-conversion.test.ts.
 *
 * GDPR Art. 5(1)(c) and 25: the admin envelope list and the workspace detail
 * return the verification code, workspace, status, dates and counts, but no
 * envelope title, sender, signer name or email address (adminEnvelopeMeta in
 * src/lib/serializers.ts). Search works by code or workspace, not by title.
 */

import { afterAll, describe, expect, mock, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { Database } from "bun:sqlite";

const scratchDir = mkdtempSync(join(tmpdir(), "docurama-admin-privacy-"));
process.env.DATABASE_URL = `file:${join(scratchDir, "privacy.db").replace(/\\/g, "/")}`;
new Database(join(scratchDir, "privacy.db"), { create: true }).close();
execFileSync("node", ["node_modules/prisma/build/index.js", "db", "push", "--skip-generate"], {
  env: process.env, stdio: "pipe",
});

let cookieToken: string | undefined;
mock.module("next/headers", () => ({
  cookies: async () => ({ get: () => (cookieToken ? { value: cookieToken } : undefined) }),
  headers: async () => new Headers(),
}));

const { db } = await import("../src/lib/db");
const adminRoute = await import("../src/app/api/admin/[section]/route");

const admin = await db.user.create({
  data: { email: "privacy-admin@example.test", firstName: "Plat", lastName: "Form", passwordHash: "unused", role: "PLATFORM_ADMIN" },
});
cookieToken = (await db.session.create({ data: { userId: admin.id, expiresAt: new Date(Date.now() + 3600_000) } })).id;

const tenant = await db.tenant.create({ data: { name: "Martin Conseil", slug: "martin-conseil-privacy", planCode: "BUSINESS", status: "ACTIVE" } });
const sender = await db.user.create({
  data: { email: "sender.secret@martin.example", firstName: "Sabine", lastName: "Expéditrice", passwordHash: "unused" },
});
const TITLE = "Confidential acquisition of Nordlicht GmbH";
const envelope = await db.envelope.create({
  data: {
    publicCode: "DOC-PRIV0001", title: TITLE, titleLower: TITLE.toLowerCase(), tenantId: tenant.id, createdById: sender.id, status: "PARTIALLY_SIGNED",
    recipients: {
      create: [
        { name: "Hélène Signataire", email: "helene.signer@nordlicht.example", accessToken: "tok-priv-1", role: "SIGNER", status: "SIGNED", order: 1 },
        { name: "Paul Approbateur", email: "paul.approver@nordlicht.example", accessToken: "tok-priv-2", role: "SIGNER", status: "PENDING", order: 2 },
        { name: "Carla Copie", email: "carla.cc@nordlicht.example", accessToken: "tok-priv-3", role: "CC", status: "WAITING", order: 3 },
      ],
    },
  },
});

afterAll(async () => {
  await db.$disconnect();
  rmSync(scratchDir, { recursive: true, force: true });
});

async function get(section: string, query = "") {
  const res = await adminRoute.GET(new NextRequest(`http://127.0.0.1:3000/api/admin/${section}${query}`), { params: Promise.resolve({ section }) });
  expect(res.status).toBe(200);
  return { text: await res.clone().text(), json: (await res.json()) as Record<string, unknown> };
}

const SECRETS = [TITLE, "Nordlicht", "helene.signer", "paul.approver", "carla.cc", "Hélène", "Signataire", "Sabine", "sender.secret", "tok-priv"];

describe("admin console: envelope metadata only", () => {
  test("the envelope list shows code, workspace, status and counts, and no title, names or emails", async () => {
    const { text, json } = await get("envelopes", "?page=1&perPage=10&status=ALL&q=");
    for (const s of SECRETS) expect(text).not.toContain(s);
    const rows = json.rows as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      publicCode: "DOC-PRIV0001", tenantName: "Martin Conseil", status: "PARTIALLY_SIGNED", signerCount: 2, signedCount: 1, ccCount: 1,
    });
    expect(Object.keys(rows[0])).not.toContain("title");
    expect(Object.keys(rows[0])).not.toContain("recipients");
  });

  test("search finds by code or workspace, never by title", async () => {
    expect(((await get("envelopes", "?q=priv0001")).json.total)).toBe(1);
    expect(((await get("envelopes", "?q=martin")).json.total)).toBe(1);
    expect(((await get("envelopes", "?q=acquisition")).json.total)).toBe(0);
  });

  test("the workspace detail lists recent envelopes without content", async () => {
    const { text, json } = await get("tenant-detail", `?id=${tenant.id}`);
    for (const s of SECRETS) expect(text).not.toContain(s);
    const recent = json.recentEnvelopes as Record<string, unknown>[];
    expect(recent[0]).toMatchObject({ id: envelope.id, publicCode: "DOC-PRIV0001", signerCount: 2, signedCount: 1 });
  });
});

async function post(section: string, body: Record<string, unknown>) {
  const res = await adminRoute.POST(new NextRequest(`http://127.0.0.1:3000/api/admin/${section}`, {
    method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" },
  }), { params: Promise.resolve({ section }) });
  expect(res.status).toBe(200);
  return res.json();
}

describe("compliance registers: no invented defaults", () => {
  test("a risk is scored likelihood x impact and owned by the publisher unless stated", async () => {
    await post("compliance", { op: "risk-save", data: { title: "Scored risk", category: "Availability", likelihood: "HIGH", impact: "CRITICAL", owner: "" } });
    await post("compliance", { op: "risk-save", data: { title: "Low risk", category: "Privacy", likelihood: "LOW", impact: "LOW" } });
    const high = await db.risk.findFirstOrThrow({ where: { title: "Scored risk" } });
    expect(high).toMatchObject({ score: 20, owner: "VOIRIA SAS (direction)" });
    expect((await db.risk.findFirstOrThrow({ where: { title: "Low risk" } })).score).toBe(4);
    await post("compliance", { op: "risk-save", id: high.id, data: { title: "Scored risk", category: "Availability", likelihood: "LOW", impact: "MEDIUM", owner: "Ops" } });
    expect(await db.risk.findUniqueOrThrow({ where: { id: high.id } })).toMatchObject({ score: 6, owner: "Ops" });
  });

  test("a control and an incident without an owner name the publisher, not an invented role", async () => {
    await post("compliance", { op: "control-save", data: { ref: "TEST-1", title: "Test control", category: "Privacy" } });
    expect(await db.control.findUniqueOrThrow({ where: { ref: "TEST-1" } })).toMatchObject({ framework: "GDPR", owner: "VOIRIA SAS (direction)" });
    await post("compliance", { op: "incident-save", data: { title: "Test incident", description: "x", severity: "LOW" } });
    expect((await db.incident.findFirstOrThrow({ where: { title: "Test incident" } })).assignee).toBe("VOIRIA SAS (direction)");
  });
});
