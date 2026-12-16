/// <reference types="bun-types" />

/**
 * The conversation around an envelope: reminders with a personal note (portal
 * and API), signer questions and answers, team notes with @mentions, and SMS
 * escalation of automatic reminders.
 *
 * Run alone: bun test e2e/envelope-conversation.test.ts. Owns a fresh scratch
 * DB and next/headers, like e2e/admin-privacy.test.ts.
 */

import { afterAll, describe, expect, mock, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { Database } from "bun:sqlite";

const scratchDir = mkdtempSync(join(tmpdir(), "docurama-conversation-"));
process.env.DATABASE_URL = `file:${join(scratchDir, "conversation.db").replace(/\\/g, "/")}`;
new Database(join(scratchDir, "conversation.db"), { create: true }).close();
execFileSync("node", ["node_modules/prisma/build/index.js", "db", "push", "--skip-generate"], { env: process.env, stdio: "pipe" });

let cookieToken: string | undefined;
mock.module("next/headers", () => ({
  cookies: async () => ({ get: () => (cookieToken ? { value: cookieToken } : undefined) }),
  headers: async () => new Headers(),
}));

// The SMS gateway's HTTP call, recorded instead of sent.
const smsCalls: { url: string; to: string; body: string }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("https://api.twilio.com/")) {
    const form = new URLSearchParams(String(init?.body ?? ""));
    smsCalls.push({ url, to: form.get("To") ?? "", body: form.get("Body") ?? "" });
    return new Response(JSON.stringify({ sid: "SM1" }), { status: 201, headers: { "content-type": "application/json" } });
  }
  return realFetch(input, init);
}) as typeof fetch;

const { db } = await import("../src/lib/db");
const envelopesRoute = await import("../src/app/api/workspace/envelopes/route");
const workspaceRoute = await import("../src/app/api/workspace/[section]/route");
const adminRoute = await import("../src/app/api/admin/[section]/route");
const signRoute = await import("../src/app/api/sign/[token]/route");
const v1Route = await import("../src/app/api/v1/[...path]/route");
const { runReminderPass, smsEscalationDue } = await import("../src/lib/reminders");
const { suggestReminder } = await import("../src/lib/reminder-wording");
const { anonymiseEnvelope } = await import("../src/lib/lifecycle");

const DAY = 86_400_000;
const longAgo = new Date(Date.now() - 10 * DAY);

const tenant = await db.tenant.create({ data: { name: "StålFe SAS", slug: "stalfe-conversation", planCode: "BUSINESS", status: "ACTIVE" } });
const other = await db.tenant.create({ data: { name: "Other Co", slug: "other-conversation", planCode: "BUSINESS", status: "ACTIVE" } });
const mkUser = (email: string, firstName: string, lastName: string, role = "WORKSPACE_ADMIN") =>
  db.user.create({ data: { email, firstName, lastName, passwordHash: "unused", role } });
const sender = await mkUser("alexandra@stalfe.example", "Alexandra", "Fischer");
const teammate = await mkUser("hugo@stalfe.example", "Hugo", "Moreau", "MEMBER");
const outsider = await mkUser("eve@other.example", "Eve", "Outside", "MEMBER");
await db.member.createMany({ data: [
  { tenantId: tenant.id, userId: sender.id, role: "OWNER", status: "ACTIVE" },
  { tenantId: tenant.id, userId: teammate.id, role: "MEMBER", status: "ACTIVE" },
  { tenantId: other.id, userId: outsider.id, role: "MEMBER", status: "ACTIVE" },
] });
const senderSession = (await db.session.create({ data: { userId: sender.id, expiresAt: new Date(Date.now() + 3600_000) } })).id;
const admin = await mkUser("platform@docurama.example", "Plat", "Form", "PLATFORM_ADMIN");
const adminSession = (await db.session.create({ data: { userId: admin.id, expiresAt: new Date(Date.now() + 3600_000) } })).id;

async function envelope(code: string, token: string, extra: { phone?: string } = {}) {
  return db.envelope.create({
    data: {
      publicCode: code, title: `Supply agreement ${code}`, titleLower: `supply agreement ${code.toLowerCase()}`, tenantId: tenant.id, createdById: sender.id,
      status: "SENT", pages: 6, createdAt: longAgo, signingDeadline: new Date(Date.now() + 5 * DAY),
      recipients: { create: [{ name: "Lena Müller", email: `lena+${token}@hartmann.example`, accessToken: token, role: "SIGNER", status: "PENDING", order: 1, invitedAt: longAgo, phone: extra.phone ?? null }] },
    },
    include: { recipients: true },
  });
}
const manual = await envelope("DOC-CONV0001", "tok-conv-1");
const viaApi = await envelope("DOC-CONV0002", "tok-conv-2");
const scheduled = await envelope("DOC-CONV0003", "tok-conv-3", { phone: "+33612345678" });

afterAll(async () => {
  globalThis.fetch = realFetch;
  await db.$disconnect();
  rmSync(scratchDir, { recursive: true, force: true });
});

async function act(op: string, id: string, data: Record<string, unknown> = {}) {
  cookieToken = senderSession;
  const res = await envelopesRoute.POST(new NextRequest("http://127.0.0.1:3000/api/workspace/envelopes", {
    method: "POST", body: JSON.stringify({ op, id, data }), headers: { "content-type": "application/json" },
  }));
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}
async function sign(token: string, payload: Record<string, unknown>) {
  const res = await signRoute.POST(new NextRequest(`http://127.0.0.1:3000/api/sign/${token}`, {
    method: "POST", body: JSON.stringify(payload), headers: { "content-type": "application/json" },
  }), { params: Promise.resolve({ token }) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}
async function api(method: "GET" | "POST", key: string, path: string[], body?: unknown) {
  const req = new NextRequest(`http://127.0.0.1:3000/api/v1/${path.join("/")}`, {
    method, headers: { "x-api-key": key, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const res = await (method === "GET" ? v1Route.GET : v1Route.POST)(req, { params: Promise.resolve({ path }) });
  return { status: res.status, text: await res.text() };
}
const outbox = (template: string) => db.mailOutbox.findMany({ where: { template }, orderBy: { createdAt: "asc" } });

describe("reminders that say something", () => {
  test("suggested wording uses only the envelope's facts, in the signer's language", () => {
    const now = new Date("2026-12-16T10:00:00Z");
    const en = suggestReminder({ signerName: "Lena Müller", senderName: "Alexandra Fischer", title: "Supply agreement", pages: 6,
      openedAt: new Date("2026-12-14T10:00:00Z"), signingDeadline: new Date("2026-12-21T10:00:00Z"), locale: "en", now });
    expect(en).toContain("Hello Lena,");
    expect(en).toContain("(6 pages)");
    expect(en).toContain("You opened it 2 days ago.");
    expect(en).toContain("5 days left to sign");
    expect(en).toContain("Thank you, Alexandra");
    const fr = suggestReminder({ signerName: "Lena Müller", senderName: "Alexandra Fischer", title: "Contrat", locale: "fr", now });
    expect(fr).toContain("Bonjour Lena,");
    expect(fr).toContain("Il attend encore votre signature.");
    expect(fr).toContain("Merci, Alexandra");
  });

  test("the portal reminder carries the sender's note, and a second one within 6 hours is refused", async () => {
    const suggestion = await act("remind.suggest", manual.id);
    expect(suggestion.status).toBe(200);
    expect(String(suggestion.json.text)).toContain("Hello Lena,");
    const first = await act("remind", manual.id, { message: "Clause 7 is settled, see you Friday." });
    expect(first.status).toBe(200);
    const mail = (await outbox("REMINDER")).find((m) => m.toEmail === "lena+tok-conv-1@hartmann.example")!;
    expect(mail.bodyText).toContain("Clause 7 is settled, see you Friday.");
    expect(mail.replyTo).toBe(sender.email);
    const again = await act("remind", manual.id);
    expect(again.status).toBe(429);
    const tooLong = await act("remind", viaApi.id, { message: "x".repeat(501) });
    expect(tooLong.status).toBe(400);
  });

  test("the API reminder needs the ENVELOPES scope and follows the same 6-hour rule", async () => {
    const mkKey = async (scope: string) => {
      const secret = `dk_live_${scope.toLowerCase()}_${Math.random().toString(36).slice(2)}`;
      await db.apiKey.create({ data: { tenantId: tenant.id, name: `${scope} key`, prefix: secret.slice(0, 12), secretHash: createHash("sha256").update(secret).digest("hex"), scope, createdBy: sender.email } });
      return secret;
    };
    const readOnly = await mkKey("READONLY");
    const writer = await mkKey("ENVELOPES");
    expect((await api("POST", readOnly, ["envelopes", viaApi.publicCode, "remind"], {})).status).toBe(403);
    const ok = await api("POST", writer, ["envelopes", viaApi.publicCode, "remind"], { message: "Friendly nudge from our CRM." });
    expect(ok.status).toBe(202);
    expect(JSON.parse(ok.text)).toMatchObject({ ok: true, code: viaApi.publicCode, reminded: ["lena+tok-conv-2@hartmann.example"] });
    expect((await api("POST", writer, ["envelopes", viaApi.publicCode, "remind"], {})).status).toBe(429);
    const events = await db.envelopeEvent.findMany({ where: { envelopeId: viaApi.id, action: "REMINDED" } });
    expect(events[0].actor).toContain("API key ENVELOPES key");
  });
});

describe("signer questions", () => {
  test("a question reaches the sender, is recorded without its text, and pauses automatic reminders", async () => {
    const asked = await sign("tok-conv-3", { op: "question", question: "Is clause 7 on delivery penalties negotiable?" });
    expect(asked.status).toBe(200);
    expect(asked.json.questions).toHaveLength(1);
    const mail = (await outbox("SIGNER_QUESTION"))[0];
    expect(mail).toMatchObject({ toEmail: sender.email, replyTo: "lena+tok-conv-3@hartmann.example" });
    expect(mail.bodyText).toContain("Is clause 7 on delivery penalties negotiable?");
    const event = await db.envelopeEvent.findFirstOrThrow({ where: { envelopeId: scheduled.id, action: "QUESTION_ASKED" } });
    expect(event.detail).not.toContain("clause 7");

    // Due by the workspace schedule, but Lena is waiting on the sender: no reminder.
    await db.notificationSettings.create({ data: { tenantId: tenant.id, reminderMode: "platform_job", reminderIntervalDays: 1, quietHoursStart: "00:00", quietHoursEnd: "00:00", skipWeekends: false, escalateToSms: true, escalateAfterDays: 3 } });
    await runReminderPass();
    expect(await db.envelopeEvent.count({ where: { envelopeId: scheduled.id, action: "REMINDED" } })).toBe(0);
  });

  test("the answer reaches the signer by email and on their page", async () => {
    const question = await db.envelopeMessage.findFirstOrThrow({ where: { envelopeId: scheduled.id, kind: "QUESTION" } });
    const answered = await act("answer", scheduled.id, { questionId: question.id, body: "Yes: we can move it to 2% per week." });
    expect(answered.status).toBe(200);
    const mail = (await outbox("SENDER_ANSWER"))[0];
    expect(mail.toEmail).toBe("lena+tok-conv-3@hartmann.example");
    expect(mail.bodyText).toContain("Yes: we can move it to 2% per week.");
    expect(mail.linkUrl).toContain("/sign/tok-conv-3");
    expect((await db.envelopeMessage.findUniqueOrThrow({ where: { id: question.id } })).answeredAt).not.toBeNull();
  });
});

describe("SMS escalation", () => {
  test("the decision needs the setting, a gateway, a number and enough idle days, once", () => {
    const now = new Date();
    const r = { phone: "+33612345678", smsRemindedAt: null, invitedAt: new Date(now.getTime() - 8 * DAY) };
    const on = { escalateToSms: true, escalateAfterDays: 7 };
    expect(smsEscalationDue(on, true, r, longAgo, now)).toBe(true);
    expect(smsEscalationDue({ ...on, escalateToSms: false }, true, r, longAgo, now)).toBe(false);
    expect(smsEscalationDue(on, false, r, longAgo, now)).toBe(false);
    expect(smsEscalationDue(on, true, { ...r, phone: null }, longAgo, now)).toBe(false);
    expect(smsEscalationDue(on, true, { ...r, smsRemindedAt: now }, longAgo, now)).toBe(false);
    expect(smsEscalationDue({ ...on, escalateAfterDays: 9 }, true, r, longAgo, now)).toBe(false);
  });

  test("once answered, the scheduled reminder goes by SMS through the workspace gateway, once", async () => {
    await db.smsGateway.create({ data: { tenantId: tenant.id, provider: "twilio", apiKey: "AC0123456789abcdef0123", apiSecret: "token", senderId: "STALFE", status: "tested" } });
    const result = await runReminderPass();
    expect(result.reminded).toBe(1);
    expect(smsCalls).toHaveLength(1);
    expect(smsCalls[0].to).toBe("+33612345678");
    expect(smsCalls[0].body).toContain("/sign/tok-conv-3");
    const lena = await db.recipient.findFirstOrThrow({ where: { accessToken: "tok-conv-3" } });
    expect(lena.smsRemindedAt).not.toBeNull();
    const event = await db.envelopeEvent.findFirstOrThrow({ where: { envelopeId: scheduled.id, action: "REMINDED" } });
    expect(event.detail).toContain("Reminder by SMS to Lena Müller (••• 5678)");
    expect(event.detail).not.toContain("+33612345678");
    // Same pass again: throttled, and the SMS is never sent twice.
    await runReminderPass();
    expect(smsCalls).toHaveLength(1);
  });
});

describe("team notes", () => {
  test("mentions email teammates of this workspace only", async () => {
    const added = await act("note.add", manual.id, { body: "@Hugo Moreau can you call Lena about clause 7?", mentions: [teammate.id, outsider.id] });
    expect(added.status).toBe(200);
    const mentions = await outbox("TEAM_MENTION");
    expect(mentions.map((m) => m.toEmail)).toEqual([teammate.email]);
  });

  test("notes and questions stay inside the workspace", async () => {
    cookieToken = senderSession;
    const detail = await workspaceRoute.GET(new NextRequest(`http://127.0.0.1:3000/api/workspace/envelope-detail?id=${manual.id}`), { params: Promise.resolve({ section: "envelope-detail" }) });
    const body = (await detail.json()) as { notes: { body: string; canDelete: boolean }[]; members: { id: string }[] };
    expect(body.notes[0]).toMatchObject({ body: "@Hugo Moreau can you call Lena about clause 7?", canDelete: true });
    expect(body.members.map((m) => m.id)).toEqual([teammate.id]);

    const key = `dk_live_full_${Math.random().toString(36).slice(2)}`;
    await db.apiKey.create({ data: { tenantId: tenant.id, name: "full", prefix: key.slice(0, 12), secretHash: createHash("sha256").update(key).digest("hex"), scope: "FULL", createdBy: sender.email } });
    for (const env of [manual, scheduled]) {
      const res = await api("GET", key, ["envelopes", env.publicCode]);
      expect(res.status).toBe(200);
      expect(res.text).not.toContain("clause 7");
    }

    cookieToken = adminSession;
    for (const [section, query] of [["envelopes", "?page=1&perPage=10&status=ALL&q="], ["tenant-detail", `?id=${tenant.id}`]] as const) {
      const res = await adminRoute.GET(new NextRequest(`http://127.0.0.1:3000/api/admin/${section}${query}`), { params: Promise.resolve({ section }) });
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain("clause 7");
      expect(text).not.toContain("+33612345678");
    }
  });
});

describe("retention", () => {
  test("anonymisation deletes notes, questions, answers and the phone number", async () => {
    await db.envelope.updateMany({ where: { id: { in: [manual.id, scheduled.id] } }, data: { status: "DECLINED" } });
    for (const env of [manual, scheduled]) expect(await anonymiseEnvelope(env.id, { force: true })).toBe(true);
    expect(await db.envelopeNote.count({ where: { envelopeId: manual.id } })).toBe(0);
    expect(await db.envelopeMessage.count({ where: { envelopeId: scheduled.id } })).toBe(0);
    expect((await db.recipient.findFirstOrThrow({ where: { envelopeId: scheduled.id } })).phone).toBeNull();
  });
});
