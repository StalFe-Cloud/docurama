/// <reference types="bun-types" />

/**
 * Fields a signer fills in (src/lib/field-kinds.ts): text, number, dropdown,
 * radio and checkbox. The same rules run on the signing page and in the
 * signing API; values are recorded on the envelope, in the SIGNED event and
 * the seal, and printed on the sealed PDF.
 *
 * Hermetic: scratch SQLite schema, in-process signing route, local storage.
 *
 * Run: bun test e2e/fields.test.ts
 */

import { afterAll, describe, expect, test } from "bun:test";
import { PrismaClient } from "@prisma/client";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { inflateSync } from "node:zlib";
import { Database } from "bun:sqlite";
import { NextRequest } from "next/server";
import { withConsent } from "./consent-ack";

const DIR = mkdtempSync(join(tmpdir(), "fields-e2e-"));
process.env.DATABASE_URL = `file:${join(DIR, "scratch.db").replace(/\\/g, "/")}`;
process.env.STORAGE_DIR = join(DIR, "storage").replace(/\\/g, "/");
for (const k of ["S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "S3_ENDPOINT", "SMTP_URL", "EVIDENCE_PORTAL_URL"]) delete process.env[k];
process.env.REKOR_WITNESS = "off";
process.env.SEAL_TIMESTAMPS = "off";
new Database(join(DIR, "scratch.db"), { create: true }).close();
execFileSync("node", ["node_modules/prisma/build/index.js", "db", "push", "--skip-generate"], { env: process.env, stdio: "pipe" });

const db = new PrismaClient();
const signRoute = await import("../src/app/api/sign/[token]/route");
const { checkFieldEntry, fieldLabel, fieldOptions, fieldValueText, stampText } = await import("../src/lib/field-kinds");
const { trFor } = await import("../src/lib/locale");
const { storeUpload } = await import("../src/lib/document-store");
const { envelopeFiles, sealedPdfBytes } = await import("../src/lib/signed-pdf");
const { verifyEnvelopeCode } = await import("../src/lib/verify");

afterAll(async () => {
  await db.$disconnect();
  await (await import("../src/lib/db")).db.$disconnect();
});

const stamp = Date.now();
const tenant = await db.tenant.create({ data: { name: "StålFe AB", slug: `stalfe-fields-${stamp}`, planCode: "BUSINESS", status: "ACTIVE" } });
const sender = await db.user.create({
  data: { email: `alexandra.${stamp}@stalfe.example`, passwordHash: "fixture-not-a-credential", firstName: "Alexandra", lastName: "Fischer", role: "WORKSPACE_ADMIN", status: "ACTIVE" },
});
let seq = 0;

/** The fields a supply agreement asks of its signer, as the builder places them. */
function orderFields(email: string, extra: Record<string, unknown>[] = []) {
  const base = { pageNumber: 1, width: 20, height: 4, recipientEmail: email, recipientName: "Camille Laurent", recipientIndex: 0 };
  return [
    { ...base, id: "f-sig", type: "signature", x: 10, y: 80, label: "Signature" },
    { ...base, id: "f-qty", type: "number", x: 10, y: 20, label: "Tonnes ordered", required: true },
    { ...base, id: "f-grade", type: "select", x: 40, y: 20, label: "Steel grade", options: ["S235", "S275", "S355"], required: true },
    { ...base, id: "f-delivery", type: "radio", x: 10, y: 30, label: "Delivery", options: ["Lyon", "Göteborg"], required: true },
    { ...base, id: "f-po", type: "text", x: 40, y: 30, label: "PO reference", required: false },
    { ...base, id: "f-terms", type: "checkbox", x: 10, y: 40, width: 4, height: 3, label: "I accept the general terms", mustTick: true },
    { ...base, id: "f-news", type: "checkbox", x: 10, y: 45, width: 4, height: 3, label: "Send me product news" },
    ...extra,
  ];
}

async function envelope(opts: { withPdf?: boolean; locale?: "en" | "fr"; fields?: (email: string) => Record<string, unknown>[] } = {}) {
  const token = randomBytes(24).toString("base64url");
  const email = `camille.${stamp}.${++seq}@client.example`;
  let documentId: string | undefined;
  if (opts.withPdf) {
    const nda = readFileSync("e2e/fixtures/mutual-nda-two-party.pdf");
    const stored = await storeUpload((async function* () { yield nda; })(), tenant.id);
    documentId = (await db.document.create({ data: {
      id: stored.docId, tenantId: tenant.id, uploadedById: sender.id, filename: "order.pdf",
      storageKey: stored.storageKey, byteSize: stored.byteSize, pageCount: 2, sha256: stored.sha256,
    } })).id;
  }
  const e = await db.envelope.create({ data: {
    publicCode: `DOC-FD${String(seq).padStart(4, "0")}${stamp % 1000}`, title: "Commande acier", titleLower: "commande acier",
    tenantId: tenant.id, createdById: sender.id, status: "SENT", pages: 1, documentId, ...(opts.locale ? { locale: opts.locale } : {}),
    contractText: documentId ? null : "# Commande\n\nLivraison selon les options choisies.",
    fields: JSON.stringify((opts.fields ?? orderFields)(email)),
    recipients: { create: [{ name: "Camille Laurent", email, role: "SIGNER", order: 1, accessToken: token }] },
  } });
  return { id: e.id, code: e.publicCode, token };
}

async function sign(token: string, fieldValues: Record<string, unknown>) {
  const res = await signRoute.POST(new NextRequest(`https://app.docurama.test/api/sign/${token}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(await withConsent(db, token, { op: "sign", name: "Camille Laurent", fieldValues })),
  }), { params: Promise.resolve({ token }) });
  return { status: res.status, body: await res.json() as { error?: string } };
}

const complete = { "f-qty": "40,5", "f-grade": "S355", "f-delivery": "Göteborg", "f-po": "", "f-terms": true, "f-news": false };

/** How pdf-lib writes a string drawn with a standard font: a hex string. */
const drawnHex = (text: string) => `<${Buffer.from(text, "latin1").toString("hex").toUpperCase()}>`;

/** The start of a string drawn with a standard font (no closing bracket: a prefix). */
const drawnStart = (text: string) => drawnHex(text).slice(0, -1);

/** The /Reason of the PDF's signature: what the reader's signature panel shows (UTF-16BE hex, BOM first). */
function signatureReason(pdf: Buffer): string | null {
  const m = /\/Reason\s*<([0-9A-Fa-f]+)>/.exec(pdf.toString("latin1"));
  if (!m) return null;
  const be = Buffer.from(m[1], "hex");
  const body = be[0] === 0xfe && be[1] === 0xff ? be.subarray(2) : be;
  const le = Buffer.alloc(body.length);
  for (let i = 0; i + 1 < body.length; i += 2) { le[i] = body[i + 1]; le[i + 1] = body[i]; }
  return le.toString("utf16le");
}

/** Every text drawn in the PDF's content streams (Flate streams inflated). */
function pdfText(pdf: Buffer): string {
  const text = pdf.toString("latin1");
  let out = text;
  for (const m of text.matchAll(/stream\r?\n/g)) {
    const start = m.index! + m[0].length;
    const end = text.indexOf("endstream", start);
    try { out += inflateSync(pdf.subarray(start, end)).toString("latin1"); } catch { /* not Flate */ }
  }
  return out;
}

describe("the rules", () => {
  test("numbers, choices, optional fields and checkboxes", () => {
    expect(checkFieldEntry({ type: "number", label: "Tonnes" }, "1250")).toEqual({ ok: true, value: "1250" });
    expect(checkFieldEntry({ type: "number", label: "Tonnes" }, "12,5")).toEqual({ ok: true, value: "12,5" });
    expect(checkFieldEntry({ type: "number", label: "Tonnes" }, "twelve")).toMatchObject({ ok: false, error: expect.stringContaining("must be a number") });
    expect(checkFieldEntry({ type: "select", label: "Grade", options: ["S235", "S355"] }, "S275")).toMatchObject({ ok: false });
    expect(checkFieldEntry({ type: "radio", label: "Delivery", options: ["Lyon"] }, "")).toMatchObject({ ok: false, error: expect.stringContaining("Please choose") });
    expect(checkFieldEntry({ type: "text", label: "PO", required: false }, "  ")).toEqual({ ok: true, value: "" });
    expect(checkFieldEntry({ type: "checkbox", label: "Terms", mustTick: true }, false)).toMatchObject({ ok: false, error: expect.stringContaining("Please tick") });
    expect(checkFieldEntry({ type: "checkbox", label: "News" }, false)).toEqual({ ok: true, value: "No" });
    expect(checkFieldEntry({ type: "checkbox", label: "News" }, true)).toEqual({ ok: true, value: "Yes" });
    // Builder defaults are not labels a signer understands.
    expect(fieldLabel({ type: "select", label: "Dropdown" })).toBe("Choice");
    expect(fieldLabel({ type: "text", label: "Text Field" })).toBe("Text");
    // In the document's language: default names and checkbox answers; the sender's own label stays as typed.
    const fr = trFor("fr");
    expect(fieldLabel({ type: "select", label: "Dropdown" }, fr)).toBe("Choix");
    expect(fieldLabel({ type: "checkbox" }, fr)).toBe("Case à cocher");
    expect(fieldLabel({ type: "text", label: "Steel grade" }, fr)).toBe("Steel grade");
    expect(fieldValueText({ type: "checkbox", value: "No" }, fr)).toBe("Non");
    expect(fieldValueText({ type: "checkbox", value: "Yes" }, fr)).toBe("Oui");
    expect(fieldValueText({ type: "text", value: "No" }, fr)).toBe("No");
    expect(fieldValueText({ type: "checkbox", value: "No" })).toBe("No");
    expect(fieldOptions({ type: "select", options: [" A ", "A", "", 7, "B"] })).toEqual(["A", "B"]);
    expect(stampText({ type: "checkbox", value: "Yes" })).toBe("X");
    expect(stampText({ type: "checkbox", value: "No" })).toBeNull();
  });
});

describe("signing with fields", () => {
  test("each rule is enforced by the signing API, whatever the page sent", async () => {
    const { token } = await envelope();
    const cases: [Record<string, unknown>, string][] = [
      [{ ...complete, "f-qty": "40 tonnes" }, "must be a number"],
      [{ ...complete, "f-grade": "S999" }, "Choose one of the options"],
      [{ ...complete, "f-delivery": "" }, "Please choose \"Delivery\""],
      [{ ...complete, "f-terms": false }, "Please tick \"I accept the general terms\""],
    ];
    for (const [values, error] of cases) {
      const res = await sign(token, values);
      expect(res.status).toBe(400);
      expect(res.body.error).toContain(error);
    }
  });

  test("values are recorded on the envelope, in the audit trail and under the seal", async () => {
    const { id, code, token } = await envelope();
    const res = await sign(token, complete);
    expect(res.status).toBe(200);
    const env = await db.envelope.findUniqueOrThrow({ where: { id } });
    expect(env.status).toBe("COMPLETED");
    const values = Object.fromEntries((JSON.parse(env.fields!) as { id: string; value?: string }[]).map((f) => [f.id, f.value]));
    expect(values).toMatchObject({ "f-qty": "40,5", "f-grade": "S355", "f-delivery": "Göteborg", "f-po": "", "f-terms": "Yes", "f-news": "No" });
    const signed = await db.envelopeEvent.findFirstOrThrow({ where: { envelopeId: id, action: "SIGNED" } });
    expect(signed.detail).toContain('Tonnes ordered="40,5"');
    expect(signed.detail).toContain('Steel grade="S355"');
    expect(signed.detail).toContain('I accept the general terms="Yes"');
    const v = await verifyEnvelopeCode(code);
    expect(v.result).toBe("VERIFIED");
  });

  test("the sealed PDF prints the values in their boxes and ticks the checkbox", async () => {
    const { id, token } = await envelope({ withPdf: true });
    expect((await sign(token, complete)).status).toBe(200);
    const pdf = (await sealedPdfBytes(id))!.bytes;
    const text = pdfText(pdf);
    for (const drawn of ["40,5", "S355", "Göteborg", "X"]) expect({ drawn, found: text.includes(drawnHex(drawn)) }).toEqual({ drawn, found: true });
    // An unticked, optional checkbox prints nothing: one X only.
    expect(text.split(`${drawnHex("X")} Tj`).length - 1).toBe(1);
  });

  test("template PDFs list what each signer entered", async () => {
    const { id, token } = await envelope();
    expect((await sign(token, complete)).status).toBe(200);
    const text = pdfText((await sealedPdfBytes(id))!.bytes);
    for (const drawn of ["Steel grade: ", "S355", "Send me product news: ", "No"]) expect({ drawn, found: text.includes(drawnHex(drawn)) }).toEqual({ drawn, found: true });
  });

  test("a French envelope's sealed files are in French, the signature panel included", async () => {
    const { id, code, token } = await envelope({ locale: "fr" });
    expect((await sign(token, complete)).status).toBe(200);
    const files = (await envelopeFiles(id))!;
    const doc = files.find((f) => f.kind === "document")!.bytes;
    const text = pdfText(doc);
    for (const drawn of ["Signatures", "Send me product news : ", "Non", "Steel grade : ", "Certifié par Docurama"]) {
      expect({ drawn, found: text.includes(drawnHex(drawn)) }).toEqual({ drawn, found: true });
    }
    for (const start of ["Signé le ", `${code} · page 1 sur `]) expect({ start, found: text.includes(drawnStart(start)) }).toEqual({ start, found: true });
    for (const english of ["Signed ", `${code} · page 1 of `, "Not signed"]) expect({ english, found: text.includes(drawnStart(english)) }).toEqual({ english, found: false });
    expect(signatureReason(doc)).toBe(`Scellé par Docurama une fois que tous les signataires ont signé (${code})`);
    const cert = files.find((f) => f.kind === "certificate")!.bytes;
    expect(signatureReason(cert)).toBe(`Certificat de signature de ${code}, émis par Docurama`);
  });

  test("an English envelope keeps the English signature panel", async () => {
    const { id, code, token } = await envelope();
    expect((await sign(token, complete)).status).toBe(200);
    const files = (await envelopeFiles(id))!;
    expect(signatureReason(files.find((f) => f.kind === "document")!.bytes)).toBe(`Sealed by Docurama after all signers completed (${code})`);
    expect(signatureReason(files.find((f) => f.kind === "certificate")!.bytes)).toBe(`Signature certificate for ${code}, issued by Docurama`);
    expect(pdfText(files.find((f) => f.kind === "document")!.bytes).includes(drawnStart(`${code} · page 1 of `))).toBe(true);
  });
});
