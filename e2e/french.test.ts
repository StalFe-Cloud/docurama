/// <reference types="bun-types" />

/**
 * French (src/lib/locale.ts): the document's language reaches the signing
 * emails, a recipient's switch on the signing page reaches their later
 * emails, senders get alerts in their account's language, the workspace's
 * own wording applies only to emails in its language, and the workspace
 * default applies when the sender does not choose.
 *
 * Hermetic: scratch SQLite schema, in-process routes, mocked session cookie.
 *
 * Run: bun test e2e/french.test.ts
 */

import { afterAll, describe, expect, mock, test } from "bun:test";
import { PrismaClient } from "@prisma/client";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { Database } from "bun:sqlite";
import { NextRequest } from "next/server";
import { withConsent } from "./consent-ack";

const DIR = mkdtempSync(join(tmpdir(), "french-e2e-"));
process.env.DATABASE_URL = `file:${join(DIR, "scratch.db").replace(/\\/g, "/")}`;
process.env.STORAGE_DIR = join(DIR, "storage").replace(/\\/g, "/");
for (const k of ["S3_BUCKET", "SMTP_URL", "EVIDENCE_PORTAL_URL", "STRIPE_SECRET_KEY"]) delete process.env[k];
process.env.REKOR_WITNESS = "off";
process.env.SEAL_TIMESTAMPS = "off";
process.env.DOCURAMA_KEY_ENCRYPTION_KEY = randomBytes(32).toString("hex");
new Database(join(DIR, "scratch.db"), { create: true }).close();
execFileSync("node", ["node_modules/prisma/build/index.js", "db", "push", "--skip-generate"], { env: process.env, stdio: "pipe" });

let sessionToken: string | undefined;
mock.module("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (name === "docurama_session" && sessionToken ? { value: sessionToken } : undefined) }),
  headers: async () => new Headers(),
}));

const db = new PrismaClient();
const locale = await import("../src/lib/locale");
const { renderEmail, EMAIL_DEFAULTS, EMAIL_DEFAULTS_FR } = await import("../src/lib/email-templates");
const { attachmentRefs, resolveAttachments } = await import("../src/lib/mail-attachments");
const envelopesRoute = await import("../src/app/api/workspace/envelopes/route");
const signRoute = await import("../src/app/api/sign/[token]/route");

afterAll(async () => {
  await db.$disconnect();
  await (await import("../src/lib/db")).db.$disconnect();
});

describe("translation helpers", () => {
  test("tr, plurals, dates and the browser's language", () => {
    expect(locale.translate("fr", "Step {index} of {total}", { index: 2, total: 3 })).toBe("Étape 2 sur 3");
    expect(locale.translate("fr", "A sentence nobody translated")).toBe("A sentence nobody translated");
    expect(locale.trPlural("fr", 0, "{count} page", "{count} pages")).toBe("0 page");
    expect(locale.trPlural("en", 0, "{count} page", "{count} pages")).toBe("0 pages");
    expect(locale.longDate("fr", new Date("2026-12-24T12:00:00Z"))).toBe("24 décembre 2026");
    expect(locale.fromAcceptLanguage("de-DE,fr-CH;q=0.8,en;q=0.5")).toBe("fr");
    expect(locale.fromAcceptLanguage("es")).toBeNull();
  });

  test("emails render in French, with the French footer", () => {
    const mail = renderEmail("invite", { "sender.name": "Inès", "document.title": "Contrat", "sign.by": "24 décembre 2026", link: "https://x.test/sign/t" }, { locale: "fr" });
    expect(mail.subject).toBe("Inès vous demande de signer : Contrat");
    expect(mail.text).toContain("Merci de signer avant le 24 décembre 2026.");
    expect(mail.html).toContain("Envoyé avec la signature électronique Docurama");
    expect(mail.html).toContain(">Relire et signer<");
  });

  test("the step notices render in French", () => {
    const step = renderEmail("stepdone", {
      "recipient.name": "Inès", "document.title": "Contrat", "step.index": "1", "step.total": "3", "waiting.on": "Marco Bianchi", link: "https://x.test/documents?code=C",
    }, { locale: "fr" });
    expect(step.subject).toBe("Étape 1 sur 3 terminée : Contrat");
    expect(step.text).toContain("L'étape 1 sur 3 de « Contrat » est terminée et l'étape suivante a commencé.");
    expect(step.text).toContain("En attente de : Marco Bianchi.");
    expect(step.html).toContain(">Ouvrir le document<");
    expect(renderEmail("stepdone", { "document.title": "C", "step.index": "1", "step.total": "2" }, { locale: "fr" }).text).not.toContain("En attente");

    const view = renderEmail("ccview", { "recipient.name": "Camille", "sender.name": "Inès Garnier", "document.title": "Contrat", "document.code": "ABC", link: "https://x.test/sign/t" }, { locale: "fr" });
    expect(view.subject).toBe("Vous pouvez maintenant consulter Contrat");
    expect(view.text).toContain("Inès Garnier vous a mis en copie de « Contrat ».");
    expect(view.text).toContain("Aucune action ne vous est demandée ; vous recevrez les fichiers signés une fois que tout le monde aura signé.");
    expect(view.text).toContain("https://x.test/sign/t");
    expect(view.html).toContain(">Consulter le document<");
  });

  test("every email has the same {{placeholders}} in English and French", () => {
    const vars = (s: string | undefined) => [...new Set([...(s ?? "").matchAll(/\{\{\s*([a-z.]+)\s*\}\}/gi)].map((m) => m[1]))].sort();
    expect(Object.keys(EMAIL_DEFAULTS_FR).sort()).toEqual(Object.keys(EMAIL_DEFAULTS).sort());
    for (const kind of Object.keys(EMAIL_DEFAULTS) as (keyof typeof EMAIL_DEFAULTS)[]) {
      const en = EMAIL_DEFAULTS[kind];
      const fr = EMAIL_DEFAULTS_FR[kind];
      expect({ kind, subject: vars(fr.subject), body: vars(fr.body), button: !!fr.button })
        .toEqual({ kind, subject: vars(en.subject), body: vars(en.body), button: !!en.button });
    }
  });

  test("the lines about attached files follow the email's language", async () => {
    const out = await resolveAttachments(attachmentRefs("missing-envelope", "fr"));
    expect(out.lines).toEqual(["Les fichiers n'ont pas pu être joints à cet e-mail. Utilisez le lien de téléchargement."]);
  });
});

/* ── Through the routes ─────────────────────────────────────────────────────── */

const stamp = Date.now();
const tenant = await db.tenant.create({ data: { name: "Atelier Lyonnais", slug: `lyon-${stamp}`, planCode: "BUSINESS", status: "ACTIVE", locale: "en" } });
const sender = await db.user.create({ data: {
  email: `ines.${stamp}@atelier.example`, passwordHash: "fixture-not-a-credential", firstName: "Inès", lastName: "Garnier",
  role: "WORKSPACE_ADMIN", status: "ACTIVE", activeTenantId: tenant.id, locale: "fr",
} });
await db.member.create({ data: { userId: sender.id, tenantId: tenant.id, role: "OWNER", status: "ACTIVE" } });
sessionToken = (await db.session.create({ data: { userId: sender.id, expiresAt: new Date(Date.now() + 3_600_000) } })).id;
// The workspace's own (English) invitation wording.
await db.personalization.create({ data: { tenantId: tenant.id, emailTemplates: JSON.stringify({ invite: { subject: "Please sign {{document.title}} for us" } }) } });

let n = 0;
async function send(extra: Record<string, unknown>) {
  n++;
  const title = `Contrat ${n}`;
  const res = await envelopesRoute.POST(new NextRequest("https://app.docurama.test/api/workspace/envelopes", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ op: "send", data: { title, routing: "SEQUENTIAL", recipients: [
      { name: "Camille Laurent", email: `camille.${stamp}.${n}@client.example` }, { name: "Marco Bianchi", email: `marco.${stamp}.${n}@client.example` },
    ], ...extra } }),
  }));
  expect(res.status).toBe(200);
  return db.envelope.findFirstOrThrow({ where: { title }, include: { recipients: { orderBy: { order: "asc" } } } });
}
async function sign(token: string, body: Record<string, unknown>) {
  if (body.op === "sign") body = await withConsent(db, token, body);
  const res = await signRoute.POST(new NextRequest(`https://app.docurama.test/api/sign/${token}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ token }) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}
const mail = (to: string, template: string) => db.mailOutbox.findFirstOrThrow({ where: { toEmail: to, template }, orderBy: { createdAt: "desc" } });

describe("a document sent in French", () => {
  test("recipients get French, a recipient who switches gets English, the sender gets their own language", async () => {
    const env = await send({ locale: "fr" });
    expect(env.locale).toBe("fr");
    // The default consent wording is frozen in the document's language.
    expect(JSON.parse(env.consentSnapshot!).text).toStartWith("En signant électroniquement ce document");
    const [camille, marco] = env.recipients;

    const invite = await mail(camille.email, "SIGN_INVITE");
    // The workspace's custom wording is English: a French document gets the French default.
    expect(invite.subject).toBe("Inès Garnier vous demande de signer : Contrat 1");
    expect(invite.bodyText).toContain("Bonjour Camille Laurent,");
    expect(invite.bodyText).toMatch(/Merci de signer avant le \d+ \S+ \d{4}\./);

    // The sender's alert is in the sender's account language (French).
    expect((await sign(camille.accessToken, { op: "sign", name: "Camille Laurent" })).status).toBe(200);
    const alert = await mail(sender.email, "SIGNED_NOTICE");
    expect(alert.subject).toBe("Camille Laurent a signé Contrat 1");
    expect(alert.bodyText).toContain("En attente de : Marco Bianchi.");

    // Marco switches the signing page to English: his later emails are English.
    expect((await sign(marco.accessToken, { op: "locale", locale: "en" })).status).toBe(200);
    expect((await db.recipient.findUniqueOrThrow({ where: { id: marco.id } })).locale).toBe("en");
    expect((await sign(marco.accessToken, { op: "locale", locale: "de" })).status).toBe(400);
    const remind = await envelopesRoute.POST(new NextRequest("https://app.docurama.test/api/workspace/envelopes", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "remind", id: env.id }),
    }));
    expect(remind.status).toBe(200);
    const reminder = await mail(marco.email, "REMINDER");
    expect(reminder.subject).toBe("Reminder: Contrat 1 is waiting for you");

    // At completion: each copy in its reader's language.
    expect((await sign(marco.accessToken, { op: "sign", name: "Marco Bianchi" })).json.sealed).toBe(true);
    expect((await mail(camille.email, "DOCUMENT_COPY")).subject).toBe("Votre exemplaire signé : Contrat 1");
    expect((await mail(marco.email, "DOCUMENT_COPY")).subject).toBe("Your signed copy: Contrat 1");
  });

  test("a French-speaking sender who asked to hear about each step gets the step email in French", async () => {
    const env = await send({ locale: "en", notifyEachStep: true });
    expect(env.notifyEachStep).toBe(true);
    const [camille] = env.recipients;
    expect((await sign(camille.accessToken, { op: "sign", name: "Camille Laurent" })).status).toBe(200);
    const notice = await mail(sender.email, "STEP_COMPLETED_NOTICE");
    expect(notice.subject).toBe(`Étape 1 sur 2 terminée : ${env.title}`);
    expect(notice.bodyText).toContain("Bonjour Inès Garnier,");
    expect(notice.bodyText).toContain("En attente de : Marco Bianchi.");
    // In place of the signature alert, not as well.
    expect(await db.mailOutbox.count({ where: { toEmail: sender.email, template: "SIGNED_NOTICE", subject: { endsWith: env.title } } })).toBe(0);
  });

  test("an English document from the same workspace keeps the workspace's own wording", async () => {
    const env = await send({ locale: "en" });
    expect((await mail(env.recipients[0].email, "SIGN_INVITE")).subject).toBe(`Please sign Contrat ${n} for us`);
  });

  test("without a choice, the workspace's language applies", async () => {
    await db.tenant.update({ where: { id: tenant.id }, data: { locale: "fr" } });
    try {
      const env = await send({});
      expect(env.locale).toBe("fr");
      // Now French is the workspace's language, so its custom (English) wording applies to French documents.
      expect((await mail(env.recipients[0].email, "SIGN_INVITE")).subject).toBe(`Please sign Contrat ${n} for us`);
    } finally {
      await db.tenant.update({ where: { id: tenant.id }, data: { locale: "en" } });
    }
  });
});
