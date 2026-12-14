/**
 * The sealed files of a completed envelope: the signed document and, as a
 * separate file, its signature certificate.
 *
 * Built once, right after sealing (and lazily on first download if that
 * failed):
 *   - the signed document: the uploaded PDF (or the template's contract text,
 *     typeset) with every adopted signature and filled value stamped where the
 *     sender placed it;
 *   - the signature certificate: who took part and how they proved who they
 *     were, the event timeline, the fingerprints of the original and of the
 *     signed document, the seal digest and timestamp, a QR code to the public
 *     verification page, and the canonical seal manifest and timestamp token
 *     as attached files, so it verifies offline after the files are deleted.
 * Each is signed with PAdES by the workspace seal identity
 * (src/lib/seal-identity.ts), with an RFC 3161 signature timestamp from the
 * workspace's TSA (src/lib/tsa.ts). Envelopes sealed before the split keep
 * one file whose last page is the certificate (certificateKey "EMBEDDED").
 *
 * The original upload is untouched and stays the fingerprint the seal binds
 * (src/lib/seal.ts); the files are derived artefacts whose own signatures
 * protect them, and whose hashes are recorded on the envelope and in its ledger.
 * They are delivered to every party by email at completion and deleted from
 * storage under the workspace's retention policy (src/lib/lifecycle.ts).
 *
 * Long-term upkeep (maintainSealedPdfs, run by the background worker, while the
 * signed document is stored): a file that stayed at B-T or B-LT because a proof
 * was unobtainable is retried with backoff for 30 days, and a B-LTA file gets a
 * new archive timestamp a year before its TSA certificate expires. Each update
 * appends to the file, so an earlier copy is a prefix of the current one; its
 * fingerprint is kept in signedPdfRevisions so copies downloaded before still verify.
 */
import QRCode from "qrcode";
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import { db } from "@/lib/db";
import { deleteSealedPdf, readSealedPdf, readStoredBytes, storeSealedPdf } from "@/lib/document-store";
import { addSignaturePlaceholder, signPdf } from "@/lib/pades";
import { getSealIdentity } from "@/lib/seal-identity";
import { assignedTsa } from "@/lib/tsa";
import { extendToLongTerm, maintainLongTerm } from "@/lib/ltv";
import { pemToDer } from "@/lib/der";
import { signedPdfRevisions } from "@/lib/seal-shared";
import { publicVerifyUrl } from "@/lib/app-origin";
import { fieldLabel, fieldValueText, isEnteredField, stampText } from "@/lib/field-kinds";
import { createHash } from "crypto";
import { describeRoute, parseStepRules } from "@/lib/routing";
import { asLocale, intlTag, trFor, trPlural, type Locale } from "@/lib/locale";

const INK = rgb(0.06, 0.16, 0.4);
const MUTED = rgb(0.38, 0.42, 0.48);
const TEXT = rgb(0.07, 0.09, 0.13);
const ACCENT = rgb(0.02, 0.47, 0.34);
const RULE = rgb(0.85, 0.88, 0.9);

export { publicVerifyUrl };

const fmtUtc = (d: Date) => `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 19)} UTC`;

/** Standard PDF fonts only encode WinAnsi: fold accents, replace the rest. */
function safe(font: PDFFont, text: string): string {
  let out = "";
  for (const ch of text.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, "-").replace(/\u2192/g, "->")) {
    try { font.widthOfTextAtSize(ch, 10); out += ch; continue; } catch { /* not encodable */ }
    const folded = ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    try { font.widthOfTextAtSize(folded, 10); out += folded; } catch { out += "?"; }
  }
  return out;
}

function fitSize(font: PDFFont, text: string, maxWidth: number, maxSize: number, minSize = 4): number {
  let size = maxSize;
  while (size > minSize && font.widthOfTextAtSize(text, size) > maxWidth) size -= 0.5;
  return size;
}

function wrap(font: PDFFont, text: string, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) <= maxWidth || !line) line = next;
    else { lines.push(line); line = word; }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Map a field box (percent of the page as displayed, top-left origin) to PDF
 * user space, honouring the page's /Rotate. Returns the display-bottom-left
 * anchor and the rotation to draw upright on screen.
 */
function placeOnPage(page: PDFPage, f: { x: number; y: number; width: number; height: number }) {
  const crop = page.getCropBox();
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  const [dw, dh] = rot === 90 || rot === 270 ? [crop.height, crop.width] : [crop.width, crop.height];
  const box = { x: (f.x / 100) * dw, y: (f.y / 100) * dh, width: (f.width / 100) * dw, height: (f.height / 100) * dh };
  const toPdf = (dx: number, dy: number) => {
    if (rot === 90) return { x: crop.x + dy, y: crop.y + dx };
    if (rot === 180) return { x: crop.x + crop.width - dx, y: crop.y + dy };
    if (rot === 270) return { x: crop.x + crop.width - dy, y: crop.y + crop.height - dx };
    return { x: crop.x + dx, y: crop.y + crop.height - dy };
  };
  return { box, toPdf, rotate: degrees(rot) };
}

type Stamp = {
  type: string; pageNumber: number; x: number; y: number; width: number; height: number;
  value: string; image?: PDFImage | null; caption?: string;
  /** Signatures: "Certified by Docurama", in the document's language, on a framed stamp. */
  badge?: string;
};

const FRAME = rgb(0.78, 0.8, 0.84);

/** A small tick, drawn as two strokes (the standard fonts have no check mark glyph). */
function drawTick(page: PDFPage, at: (dx: number, dy: number) => { x: number; y: number }, x: number, baseline: number, size: number) {
  const a = at(x, baseline - size * 0.35), b = at(x + size * 0.3, baseline), c = at(x + size * 0.8, baseline - size * 0.75);
  page.drawLine({ start: a, end: b, thickness: Math.max(0.35, size * 0.12), color: MUTED });
  page.drawLine({ start: b, end: c, thickness: Math.max(0.35, size * 0.12), color: MUTED });
}

/**
 * The frame around a signature and its badge on the bottom edge, like a
 * certified stamp: a thin border with "✓ Certified by Docurama" centred on
 * the line, over a white gap. Returns the height the badge takes.
 */
function drawBadgeFrame(page: PDFPage, s: Stamp, fonts: { body: PDFFont }, box: { width: number; height: number },
  at: (dx: number, dy: number) => { x: number; y: number }, rotate: ReturnType<typeof degrees>): number {
  const text = safe(fonts.body, s.badge ?? "");
  const size = Math.min(5, Math.max(3, box.height * 0.11));
  const inset = size * 0.7; // the border sits half the badge height above the bottom
  const bottom = box.height - inset;
  const o = at(0.5, bottom);
  page.drawRectangle({ x: o.x, y: o.y, width: box.width - 1, height: bottom - 0.5, borderColor: FRAME, borderWidth: 0.5, rotate });
  const tick = size * 0.9;
  const width = tick + size * 0.4 + fonts.body.widthOfTextAtSize(text, size);
  const left = (box.width - width) / 2;
  const back = at(left - size * 0.5, bottom + size * 0.45);
  page.drawRectangle({ x: back.x, y: back.y, width: width + size, height: size * 1.3, color: rgb(1, 1, 1), rotate });
  const baseline = bottom + size * 0.35;
  drawTick(page, at, left, baseline - size * 0.05, tick);
  const p = at(left + tick + size * 0.4, baseline);
  page.drawText(text, { x: p.x, y: p.y, size, font: fonts.body, color: MUTED, rotate });
  return inset + size * 0.7;
}

/**
 * Draw one filled field inside its box (display coordinates, top-left origin).
 * Signatures and initials sit on the line at the bottom of the box, with the
 * envelope caption above them; text values are centred on the blank over a
 * white backing, so a printed underline, slash or dot pattern does not run
 * through them.
 */
function drawStamp(page: PDFPage, s: Stamp, fonts: { script: PDFFont; body: PDFFont }) {
  const { box, toPdf, rotate } = placeOnPage(page, s);
  const pad = Math.min(1.5, box.height * 0.08);
  const signature = s.type === "signature" || s.type === "initials";
  const caption = s.caption ? safe(fonts.body, s.caption) : "";
  const captionSize = caption ? Math.min(4.5, Math.max(3, box.height * 0.14)) : 0;
  // Display rectangle -> PDF: anchor at its display bottom-left, drawn rotated.
  const at = (dx: number, dyFromTop: number) => toPdf(box.x + dx, box.y + dyFromTop);
  const badged = signature && !!s.badge && box.height >= 24 && box.width >= 60;
  const below = badged ? drawBadgeFrame(page, s, fonts, box, at, rotate) : 0;

  if (caption) {
    const p = at(pad, pad + captionSize);
    page.drawText(caption, { x: p.x, y: p.y, size: captionSize, font: fonts.body, color: MUTED, rotate });
  }
  const top = pad + (caption ? captionSize + 1 : 0);
  const room = { width: box.width - pad * 2, height: box.height - top - pad - below };

  if (s.image) {
    const scale = Math.min(room.width / s.image.width, room.height / s.image.height);
    const w = s.image.width * scale, h = s.image.height * scale;
    const p = at(pad + (room.width - w) / 2 * (badged ? 1 : 0), box.height - pad - below);
    page.drawImage(s.image, { x: p.x, y: p.y, width: w, height: h, rotate });
    return;
  }
  if (!s.value) return;
  const font = signature ? fonts.script : fonts.body;
  const text = safe(font, s.value);
  if (signature) {
    // Baseline a little above the bottom edge: descenders may cross the line, like ink.
    const size = fitSize(font, text, room.width, Math.min(22, room.height * 0.95));
    const p = at(pad, box.height - pad - below - size * 0.18);
    page.drawText(text, { x: p.x, y: p.y, size, font, color: INK, rotate });
    return;
  }
  const size = fitSize(font, text, room.width, Math.min(11, room.height * 0.75));
  const width = font.widthOfTextAtSize(text, size);
  const baseline = box.height / 2 + size * 0.35;
  if (s.type === "checkbox") {
    // The tick mark, centred in its box.
    const p = at((box.width - width) / 2, baseline);
    page.drawText(text, { x: p.x, y: p.y, size, font, color: INK, rotate });
    return;
  }
  const back = at(pad - 1, baseline + size * 0.28);
  page.drawRectangle({ x: back.x, y: back.y, width: width + 2, height: size * 1.15, color: rgb(1, 1, 1), rotate });
  const p = at(pad, baseline);
  page.drawText(text, { x: p.x, y: p.y, size, font, color: INK, rotate });
}

export type SealedPdfBase = {
  code: string;
  title: string;
  tenantName: string;
  sealedAt: Date;
  sealDigest: string;
  documentSha256: string;
  manifestTimestamp: { at: Date; tsa: string } | null;
  identity: { label: string; issuer: string; selfSigned: boolean };
  signers: { order: number; name: string; email: string; signedAt: Date | null; method: string | null; font: string | null; image: string | null }[];
  fields: { id: string; type: string; pageNumber: number; x: number; y: number; width: number; height: number; recipientEmail?: string; label?: string; value?: string }[];
  /** How the fingerprint is labelled on the certificate page (set by the composers). */
  documentLabel: string;
  /** The envelope's language: the "Certified by Docurama" badge on signatures. */
  locale?: Locale;
};

export type SealedPdfInput = Omit<SealedPdfBase, "documentLabel"> & { original: Buffer };

const METHOD_LABEL: Record<string, string> = {
  draw: "Drawn signature", upload: "Uploaded signature image", saved: "Saved signature", type: "Typed signature",
};

type Kit = {
  pdf: PDFDocument;
  fonts: { script: PDFFont; body: PDFFont; bold: PDFFont; italic: PDFFont; boldItalic: PDFFont; mono: PDFFont };
  imageFor: (dataUrl: string | null) => Promise<PDFImage | null>;
};

async function kitFor(pdf: PDFDocument): Promise<Kit> {
  const [script, body, bold, italic, boldItalic, mono] = await Promise.all([
    pdf.embedFont(StandardFonts.TimesRomanBoldItalic),
    pdf.embedFont(StandardFonts.Helvetica),
    pdf.embedFont(StandardFonts.HelveticaBold),
    pdf.embedFont(StandardFonts.HelveticaOblique),
    pdf.embedFont(StandardFonts.HelveticaBoldOblique),
    pdf.embedFont(StandardFonts.Courier),
  ]);
  const images = new Map<string, PDFImage>();
  const imageFor = async (dataUrl: string | null): Promise<PDFImage | null> => {
    if (!dataUrl) return null;
    if (images.has(dataUrl)) return images.get(dataUrl)!;
    const m = /^data:image\/(png|jpe?g);base64,(.+)$/.exec(dataUrl);
    if (!m) return null;
    const bytes = Buffer.from(m[2], "base64");
    const img = m[1] === "png" ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
    images.set(dataUrl, img);
    return img;
  };
  return { pdf, fonts: { script, body, bold, italic, boldItalic, mono }, imageFor };
}

/** The signed document: the stamped pages, with an invisible PAdES signature field on the last one. */
async function finishSignedDocument(kit: Kit, input: SealedPdfBase): Promise<Uint8Array> {
  const { pdf } = kit;
  const pages = pdf.getPages();
  // Shown in the PDF reader's signature panel, so in the document's language.
  const tr = trFor(input.locale ?? "en");
  addSignaturePlaceholder(pdf, pages[pages.length - 1], {
    name: input.identity.label,
    reason: tr("Sealed by Docurama after all signers completed ({code})", { code: input.code }),
    location: input.tenantName,
    contactInfo: publicVerifyUrl(input.code),
    signingTime: input.sealedAt,
  });
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}

/* ── The signature certificate: a separate, signed PDF ─────────────────────── */

export type CertificateRecipient = {
  order: number; step?: number; name: string; email: string; role: string; status: string;
  /** How the person proved who they were, as recorded at signing (e.g. "signing link + email code"). */
  verification: string | null;
  signedAt: Date | null; method: string | null; image: string | null;
};

export type CertificateInput = Omit<SealedPdfBase, "signers" | "fields"> & {
  sentAt: Date;
  /** The signed document this certificate belongs to (null: no document, e.g. a legacy template envelope). */
  signedDocument: { sha256: string; bytes: number; pages: number; filename: string } | null;
  recipients: CertificateRecipient[];
  events: { at: Date; actor: string; action: string; detail: string | null }[];
  /** Signing order, when recorded (e.g. "One after another"). */
  routing?: string | null;
  consent?: { version: string; digest: string } | null;
  /** The document's language: the certificate's labels (the recorded event details stay as written). */
  locale?: Locale;
  /** Canonical seal manifest (SHA-256 = seal digest) and the RFC 3161 token over it, embedded as files. */
  manifestJson: string | null;
  timestampToken: string | null;
};

const ROLE_LABEL: Record<string, string> = { SIGNER: "Signer", APPROVER: "Approver", CC: "Copy" };
const STATUS_LABEL: Record<string, string> = { SIGNED: "Signed", APPROVED: "Approved", DECLINED: "Declined", SKIPPED: "Not needed", PENDING: "Did not act", DELIVERED: "Did not act", WAITING: "Did not act" };

/**
 * The certificate as its own document: who took part and how they proved who
 * they were, the full event timeline, the fingerprints of the original and of
 * the signed document, and the seal. The canonical seal manifest and its
 * timestamp token travel inside it as attached files, so the seal can be
 * checked offline long after Docurama has deleted the files.
 */
export async function composeCertificatePdf(input: CertificateInput): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const locale = input.locale ?? "en";
  const tr = trFor(locale);
  pdf.setTitle(`${tr("Signature certificate")} ${input.code}`);
  pdf.setSubject(input.title);
  pdf.setProducer("Docurama");
  pdf.setCreator("Docurama");
  pdf.setCreationDate(input.sealedAt);
  pdf.setModificationDate(input.sealedAt);
  const kit = await kitFor(pdf);
  const { fonts: { script, body, bold, mono }, imageFor } = kit;
  const [PW, PH, M] = [595.28, 841.89, 48];
  const W = PW - M * 2;
  const pages: PDFPage[] = [];
  let page!: PDFPage;
  let y = 0;
  const newPage = () => {
    page = pdf.addPage([PW, PH]);
    pages.push(page);
    y = PH - M;
    if (pages.length > 1) {
      text(tr("Signature certificate · {code} (continued)", { code: input.code }), { size: 8.5, color: MUTED });
      y -= 18;
    }
  };
  const text = (t: string, o: { x?: number; size?: number; font?: PDFFont; color?: ReturnType<typeof rgb> } = {}) => {
    const font = o.font ?? body;
    page.drawText(safe(font, t), { x: o.x ?? M, y, size: o.size ?? 9, font, color: o.color ?? TEXT });
  };
  const ensure = (needed: number) => { if (y - needed < M + 28) newPage(); };
  const rule = () => { page.drawLine({ start: { x: M, y }, end: { x: M + W, y }, thickness: 0.6, color: RULE }); };
  const heading = (t: string) => { ensure(40); y -= 6; rule(); y -= 18; text(t, { size: 11, font: bold }); y -= 16; };
  const fact = (k: string, v: string, labelWidth = 140) => {
    const font = /^[0-9a-f]{64}$/.test(v) ? mono : body;
    const size = font === mono ? 7.6 : 9;
    const lines = font === mono ? [v] : wrap(body, safe(body, v), size, W - labelWidth);
    ensure(lines.length * 12 + 2);
    text(k, { size: 8.5, color: MUTED });
    for (const line of lines) { text(line, { x: M + labelWidth, size, font }); y -= 12; }
  };

  newPage();
  text(safe(bold, tr("Signature certificate")), { size: 18, font: bold });
  text("Docurama", { x: M + W - bold.widthOfTextAtSize("Docurama", 12), size: 12, font: bold, color: ACCENT });
  y -= 15;
  for (const line of wrap(body, safe(body, tr("A separate document that belongs with the signed document. It is digitally signed, and it carries the seal's manifest and timestamp as attached files, so it can be verified even after the files are deleted from Docurama.")), 8.5, W)) {
    text(line, { size: 8.5, color: MUTED }); y -= 11;
  }
  y -= 6; rule(); y -= 20;
  for (const line of wrap(bold, safe(bold, input.title), 13, W).slice(0, 3)) { text(line, { size: 13, font: bold }); y -= 17; }
  y -= 2;
  fact(tr("Organization"), input.tenantName);
  fact(tr("Verification code"), input.code);
  fact(tr("Sent"), fmtUtc(input.sentAt));
  fact(tr("Completed and sealed"), fmtUtc(input.sealedAt));
  if (input.routing) fact(tr("Signing order"), input.routing);
  if (input.consent) fact(tr("Electronic signature terms"), `${input.consent.version} (SHA-256 ${input.consent.digest.slice(0, 16)}...)`);
  fact(tr("Certificate signed by"), `${input.identity.label} (${input.identity.selfSigned ? tr("self-signed") : tr("issued by {issuer}", { issuer: input.identity.issuer })})`);

  heading(tr("Documents"));
  fact(tr(input.documentLabel.replace(/ \(SHA-256\)$/, "")), input.documentSha256);
  if (input.signedDocument) {
    fact(tr("Signed document"), `${input.signedDocument.filename} · ${trPlural(locale, input.signedDocument.pages, "{count} page", "{count} pages")} · ${tr("{bytes} bytes", { bytes: input.signedDocument.bytes.toLocaleString(intlTag(locale)) })}`);
    fact(tr("Signed document SHA-256"), input.signedDocument.sha256);
  }

  heading(tr("Participants"));
  // In route order; copy recipients last (they are outside the route).
  const rank = (r: CertificateInput["recipients"][number]) => (r.role === "CC" ? Number.MAX_SAFE_INTEGER : r.step ?? r.order);
  const sorted = [...input.recipients].sort((a, b) => rank(a) - rank(b) || a.order - b.order);
  for (const r of sorted) {
    const img = await imageFor(r.image);
    const needed = 44 + (img || (r.signedAt && r.role === "SIGNER") ? 34 : 0);
    ensure(needed);
    text(safe(bold, r.role === "CC" ? tr("Copy") : r.step ? tr("Step {index}", { index: r.step }) : `${r.order}.`), { size: 8.5, font: bold, color: MUTED });
    text(r.name, { x: M + 46, size: 10, font: bold });
    const state = `${tr(ROLE_LABEL[r.role] ?? r.role)} · ${tr(STATUS_LABEL[r.status] ?? r.status)}`;
    text(state, { x: M + W - body.widthOfTextAtSize(safe(body, state), 8.5), size: 8.5, color: MUTED });
    y -= 12;
    text(r.email, { x: M + 46, size: 8.5, color: MUTED });
    if (r.signedAt) {
      const when = fmtUtc(r.signedAt);
      text(when, { x: M + W - body.widthOfTextAtSize(when, 8.5), size: 8.5 });
    }
    y -= 12;
    const how = [r.verification ? tr("Verified by {method}", { method: tr(r.verification) }) : null, r.role === "SIGNER" && r.signedAt ? tr(METHOD_LABEL[r.method ?? "type"] ?? "Typed signature") : null].filter(Boolean).join(" · ");
    if (how) { text(safe(body, how), { x: M + 46, size: 8.5, color: MUTED }); y -= 6; }
    if (img) {
      const h = 26, w = Math.min(140, (img.width / img.height) * h);
      page.drawImage(img, { x: M + 46, y: y - h, width: w, height: h });
      y -= h + 4;
    } else if (r.signedAt && r.role === "SIGNER") {
      const t = safe(script, r.name);
      page.drawText(t, { x: M + 46, y: y - 18, size: fitSize(script, t, 200, 18), font: script, color: INK });
      y -= 24;
    }
    y -= 12;
  }

  heading(tr("Seal"));
  fact(tr("Seal digest (SHA-256)"), input.sealDigest);
  fact(tr("Seal timestamp"), input.manifestTimestamp ? `RFC 3161, ${fmtUtc(input.manifestTimestamp.at)}, ${input.manifestTimestamp.tsa}` : tr("none"));
  fact(tr("Attached files"), input.manifestJson
    ? input.timestampToken
      ? tr("seal-manifest.json (its SHA-256 is the seal digest) and seal-timestamp.tsr (the RFC 3161 token over it)")
      : tr("seal-manifest.json (its SHA-256 is the seal digest)")
    : tr("none (seal made before manifests were stored)"));

  heading(tr("Event timeline"));
  for (const ev of input.events) {
    const detail = ev.detail ? safe(body, ev.detail) : "";
    const lines = detail ? wrap(body, detail, 7.5, W - 150) : [];
    ensure(12 + Math.min(lines.length, 6) * 9.5);
    text(fmtUtc(ev.at), { size: 7.5, color: MUTED });
    text(`${ev.action.replace(/_/g, " ").toLowerCase()} · ${ev.actor}`, { x: M + 150, size: 8, font: bold });
    y -= 10;
    for (const line of lines.slice(0, 6)) { text(line, { x: M + 150, size: 7.5, color: MUTED }); y -= 9.5; }
    y -= 3;
  }

  // Verification: QR code to the public page.
  const url = publicVerifyUrl(input.code);
  const qr = await pdf.embedPng(await QRCode.toBuffer(url, { type: "png", margin: 1, width: 300, errorCorrectionLevel: "M" }));
  const qrSize = 84;
  ensure(qrSize + 24);
  y -= 8; rule(); y -= 16;
  const qrTop = y;
  text(safe(bold, tr("Verify")), { size: 10, font: bold }); y -= 14;
  for (const line of wrap(body, safe(body, tr("Scan the code or open {url}. To check a file you received, upload it on that page: the signed document's SHA-256 above must match, and your PDF reader's signature panel shows whether any byte changed after sealing. This certificate also verifies on its own: its attached manifest hashes to the seal digest, and the timestamp token proves when the seal was made.", { url })), 8, W - qrSize - 16)) {
    text(line, { size: 8, color: MUTED }); y -= 10.5;
  }
  page.drawImage(qr, { x: M + W - qrSize, y: qrTop - qrSize + 8, width: qrSize, height: qrSize });

  pages.forEach((p, i) => {
    const footer = tr("Docurama by VOIRIA SAS, 1 Rue Marguerin, 75014 Paris, France · PDF signature PAdES (ETSI EN 319 142) · page {page} of {pages}", { page: i + 1, pages: pages.length });
    p.drawText(safe(body, footer), { x: M, y: M / 2, size: 6.5, font: body, color: MUTED });
  });

  if (input.manifestJson) {
    await pdf.attach(Buffer.from(input.manifestJson, "utf8"), "seal-manifest.json", {
      mimeType: "application/json", description: tr("Canonical seal manifest of {code}; its SHA-256 is the seal digest", { code: input.code }),
      creationDate: input.sealedAt, modificationDate: input.sealedAt,
    });
  }
  if (input.timestampToken) {
    await pdf.attach(Buffer.from(input.timestampToken, "base64"), "seal-timestamp.tsr", {
      mimeType: "application/timestamp-reply", description: tr("RFC 3161 TimeStampToken over seal-manifest.json"),
      creationDate: input.sealedAt, modificationDate: input.sealedAt,
    });
  }
  addSignaturePlaceholder(pdf, pages[0], {
    name: input.identity.label,
    reason: tr("Signature certificate for {code}, issued by Docurama", { code: input.code }),
    location: input.tenantName,
    contactInfo: url,
    signingTime: input.sealedAt,
  });
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}

/** "Certified by Docurama" / "Certifié par Docurama", for the signature stamps. */
const certifiedBy = (locale?: Locale) => trFor(locale ?? "en")("Certified by Docurama");

/** Uploaded PDF: stamp every placed value where the sender placed it. */
export async function composeSealedPdf(input: SealedPdfInput): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(input.original, { updateMetadata: false });
  const kit = await kitFor(pdf);
  const byEmail = new Map(input.signers.map((s) => [s.email.toLowerCase(), s]));
  const pages = pdf.getPages();
  for (const f of input.fields) {
    const page = pages[f.pageNumber - 1];
    const text = stampText(f);
    if (!page || !text) continue;
    const signer = f.recipientEmail ? byEmail.get(f.recipientEmail.toLowerCase()) : undefined;
    const isSignature = f.type === "signature";
    drawStamp(page, {
      ...f,
      value: text,
      image: isSignature ? await kit.imageFor(signer?.image ?? null) : null,
      caption: isSignature ? `Docurama ${input.code}${signer?.signedAt ? ` · ${fmtUtc(signer.signedAt)}` : ""}` : undefined,
      badge: isSignature ? certifiedBy(input.locale) : undefined,
    }, kit.fonts);
  }
  return finishSignedDocument(kit, { ...input, documentLabel: "Original document (SHA-256)" });
}

/* ── Template envelopes: the contract text as sent, typeset ────────────────── */

type Run = { text: string; font: PDFFont };

/** **bold**, *italic* and ***both*** inside one line of markdown. */
function inlineRuns(line: string, fonts: Kit["fonts"], base: "body" | "bold" = "body"): Run[] {
  const runs: Run[] = [];
  const re = /(\*\*\*[^*]+\*\*\*|\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g;
  let last = 0;
  for (const m of line.matchAll(re)) {
    if (m.index! > last) runs.push({ text: line.slice(last, m.index), font: fonts[base] });
    const token = m[0];
    if (token.startsWith("***")) runs.push({ text: token.slice(3, -3), font: fonts.boldItalic });
    else if (token.startsWith("**")) runs.push({ text: token.slice(2, -2), font: fonts.bold });
    else runs.push({ text: token.slice(1, -1), font: base === "bold" ? fonts.boldItalic : fonts.italic });
    last = m.index! + token.length;
  }
  if (last < line.length) runs.push({ text: line.slice(last), font: fonts[base] });
  return runs.map((r) => ({ ...r, text: safe(r.font, r.text) }));
}

/** Break styled runs into lines no wider than `width`. */
function layoutRuns(runs: Run[], size: number, width: number): { text: string; font: PDFFont; x: number }[][] {
  const lines: { text: string; font: PDFFont; x: number }[][] = [[]];
  let x = 0;
  for (const run of runs) {
    for (const piece of run.text.split(/(\s+)/)) {
      if (!piece) continue;
      const w = run.font.widthOfTextAtSize(piece, size);
      if (/^\s+$/.test(piece)) {
        if (x > 0) x += w;
        continue;
      }
      // Closing punctuation stays with the word before it.
      if (x > 0 && x + w > width && !/^[.,;:!?)\]»%]+$/.test(piece)) { lines.push([]); x = 0; }
      lines[lines.length - 1].push({ text: piece, font: run.font, x });
      x += w;
    }
  }
  return lines;
}

export type SealedTextInput = Omit<SealedPdfBase, "documentLabel"> & { contractText: string };

/**
 * Template envelope: the contract text exactly as sent, typeset on A4 pages,
 * then a signatures section (each adopted signature and the values each
 * signer entered). The certificate is a separate file (composeCertificatePdf).
 */
export async function composeTemplateSealedPdf(input: SealedTextInput): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(input.title);
  pdf.setProducer("Docurama");
  pdf.setCreator("Docurama");
  pdf.setCreationDate(input.sealedAt);
  pdf.setModificationDate(input.sealedAt);
  const kit = await kitFor(pdf);
  const { fonts } = kit;
  const tr = trFor(input.locale ?? "en");
  const [PW, PH, M] = [595.28, 841.89, 56];
  const W = PW - M * 2;
  let page = pdf.addPage([PW, PH]);
  let y = PH - M;
  const ensure = (needed: number) => {
    if (y - needed < M + 24) { page = pdf.addPage([PW, PH]); y = PH - M; }
  };
  const paragraph = (runs: Run[], size: number, opts: { indent?: number; gapAfter?: number; marker?: string } = {}) => {
    const indent = opts.indent ?? 0;
    const lines = layoutRuns(runs, size, W - indent);
    const lh = size * 1.45;
    lines.forEach((line, i) => {
      ensure(lh);
      y -= lh;
      if (i === 0 && opts.marker) page.drawText(opts.marker, { x: M + indent - 14, y, size, font: fonts.body, color: TEXT });
      for (const part of line) page.drawText(part.text, { x: M + indent + part.x, y, size, font: part.font, color: TEXT });
    });
    y -= opts.gapAfter ?? size * 0.6;
  };

  // Markdown blocks: headings, rules, list items, paragraphs (lines joined as the signing page shows them).
  const blocks: { kind: "h1" | "h2" | "h3" | "hr" | "li" | "p"; text: string; marker?: string }[] = [];
  let para: string[] = [];
  const flush = () => { if (para.length) { blocks.push({ kind: "p", text: para.join(" ") }); para = []; } };
  for (const raw of input.contractText.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    let m: RegExpExecArray | null;
    if (!line) { flush(); continue; }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line)) { flush(); blocks.push({ kind: "hr", text: "" }); continue; }
    if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) { flush(); blocks.push({ kind: m[1].length === 1 ? "h1" : m[1].length === 2 ? "h2" : "h3", text: m[2] }); continue; }
    if ((m = /^(\d+[.)])\s+(.*)$/.exec(line))) { flush(); blocks.push({ kind: "li", text: m[2], marker: m[1] }); continue; }
    if ((m = /^[-*+]\s+(.*)$/.exec(line))) { flush(); blocks.push({ kind: "li", text: m[1], marker: "•" }); continue; }
    para.push(line);
  }
  flush();

  for (const b of blocks) {
    if (b.kind === "hr") { ensure(14); y -= 7; page.drawLine({ start: { x: M, y }, end: { x: M + W, y }, thickness: 0.5, color: RULE }); y -= 7; continue; }
    if (b.kind === "h1") { ensure(40); y -= 6; paragraph(inlineRuns(b.text, fonts, "bold"), 14, { gapAfter: 10 }); continue; }
    if (b.kind === "h2") { ensure(34); y -= 4; paragraph(inlineRuns(b.text, fonts, "bold"), 12, { gapAfter: 6 }); continue; }
    if (b.kind === "h3") { ensure(30); y -= 4; paragraph(inlineRuns(b.text, fonts, "bold"), 10.5, { gapAfter: 5 }); continue; }
    if (b.kind === "li") { paragraph(inlineRuns(b.text, fonts), 9.5, { indent: 18, marker: b.marker, gapAfter: 2 }); continue; }
    paragraph(inlineRuns(b.text, fonts), 9.5);
  }

  // Signatures: one block per signer, with the values they entered.
  ensure(60);
  y -= 16;
  page.drawText(safe(fonts.bold, tr("Signatures")), { x: M, y, size: 12, font: fonts.bold, color: TEXT });
  y -= 10;
  const valuesBy = new Map<string, { label: string; value: string }[]>();
  for (const f of input.fields ?? []) {
    if (!isEnteredField(f) || !f.value || !f.recipientEmail) continue;
    const list = valuesBy.get(f.recipientEmail.toLowerCase()) ?? [];
    list.push({ label: fieldLabel(f, tr), value: fieldValueText(f, tr) });
    valuesBy.set(f.recipientEmail.toLowerCase(), list);
  }
  for (const s of [...input.signers].sort((a, b) => a.order - b.order)) {
    const values = valuesBy.get(s.email.toLowerCase()) ?? [];
    ensure(96 + values.length * 13);
    y -= 14;
    page.drawLine({ start: { x: M, y }, end: { x: M + W, y }, thickness: 0.5, color: RULE });
    y -= 16;
    page.drawText(safe(fonts.bold, s.name), { x: M, y, size: 10, font: fonts.bold, color: TEXT });
    page.drawText(safe(fonts.body, s.email), { x: M, y: y - 12, size: 8.5, font: fonts.body, color: MUTED });
    const when = s.signedAt
      ? tr("Signed {when} · {method}", { when: fmtUtc(s.signedAt), method: tr(METHOD_LABEL[s.method ?? "type"] ?? "Typed signature") })
      : tr("Not signed");
    page.drawText(safe(fonts.body, when), { x: M + W - fonts.body.widthOfTextAtSize(safe(fonts.body, when), 8.5), y, size: 8.5, font: fonts.body, color: MUTED });
    y -= 20;
    for (const v of values) {
      y -= 12;
      const lead = safe(fonts.body, tr("{label}: ", { label: v.label }));
      page.drawText(lead, { x: M, y, size: 9, font: fonts.body, color: MUTED });
      page.drawText(safe(fonts.body, v.value), { x: M + fonts.body.widthOfTextAtSize(lead, 9), y, size: 9, font: fonts.body, color: INK });
    }
    // The signature on its line.
    const box = { x: M, top: y - 6, width: 220, height: 40 };
    const img = await kit.imageFor(s.image);
    if (img) {
      const scale = Math.min(box.width / img.width, (box.height - 6) / img.height);
      page.drawImage(img, { x: box.x, y: box.top - box.height, width: img.width * scale, height: img.height * scale });
    } else if (s.signedAt) {
      const t = safe(fonts.script, s.name);
      page.drawText(t, { x: box.x, y: box.top - box.height + 8, size: fitSize(fonts.script, t, box.width, 22), font: fonts.script, color: INK });
    }
    y = box.top - box.height;
    if (s.signedAt) {
      // The certified badge on the signature line, as on uploaded documents.
      const badge = safe(fonts.body, certifiedBy(input.locale));
      const bw = 6 + fonts.body.widthOfTextAtSize(badge, 5.5);
      const bx = M + (box.width - bw) / 2;
      page.drawLine({ start: { x: M, y }, end: { x: bx - 4, y }, thickness: 0.6, color: MUTED });
      page.drawLine({ start: { x: bx + bw + 4, y }, end: { x: M + box.width, y }, thickness: 0.6, color: MUTED });
      page.drawLine({ start: { x: bx, y: y + 0.3 }, end: { x: bx + 1.6, y: y - 1.6 }, thickness: 0.6, color: MUTED });
      page.drawLine({ start: { x: bx + 1.6, y: y - 1.6 }, end: { x: bx + 4.4, y: y + 2.2 }, thickness: 0.6, color: MUTED });
      page.drawText(badge, { x: bx + 6, y: y - 1.8, size: 5.5, font: fonts.body, color: MUTED });
    } else {
      page.drawLine({ start: { x: M, y }, end: { x: M + box.width, y }, thickness: 0.6, color: MUTED });
    }
    y -= 9;
    page.drawText(safe(fonts.body, `Docurama ${input.code}`), { x: M, y, size: 6.5, font: fonts.body, color: MUTED });
  }

  // Page numbers on the contract pages.
  const pages = pdf.getPages();
  pages.forEach((p, i) => {
    const label = safe(fonts.body, tr("{code} · page {page} of {pages}", { code: input.code, page: i + 1, pages: pages.length }));
    p.drawText(label, { x: PW - M - fonts.body.widthOfTextAtSize(label, 7), y: M / 2, size: 7, font: fonts.body, color: MUTED });
  });

  return finishSignedDocument(kit, { ...input, documentLabel: "Contract text as sent (SHA-256)" });
}

export type SealPdfOutcome =
  | { status: "SIGNED"; level: string; sha256: string; certificate: { sha256: string; level: string } | null }
  | { status: "ALREADY" }
  | { status: "SKIPPED"; reason: string }
  | { status: "FAILED"; reason: string };

/** Legacy marker (set by the 20261211 migration): the certificate is the last page of the signed PDF. */
export const EMBEDDED_CERTIFICATE = "EMBEDDED";

const host = (u: string) => { try { return new URL(u).host; } catch { return u; } };

type Identity = Awaited<ReturnType<typeof getSealIdentity>>;

/** PAdES-sign, then raise B-T to B-LT and B-LTA when every proof is obtainable. */
async function signLongTerm(prepared: Uint8Array, identity: Identity, tsaUrl: string | null) {
  const signed = await signPdf(prepared, identity, { tsaUrl });
  let pdf = signed.pdf;
  let level: string = signed.level;
  let note = "";
  let archiveExpires: Date | null = null;
  if (signed.level === "PAdES-B-T" && tsaUrl) {
    const ltv = await extendToLongTerm(signed.pdf, { signerCms: signed.cms, extraCerts: identity.chainPems.map(pemToDer), tsaUrl });
    pdf = ltv.pdf;
    level = ltv.level;
    archiveExpires = ltv.archiveExpires;
    note = ltv.level === "PAdES-B-T"
      ? `; not raised to B-LT: ${ltv.notes.join("; ").slice(0, 300)}`
      : `; validation data: ${ltv.validation.certs} certificate(s), ${ltv.validation.ocsps} OCSP response(s), ${ltv.validation.crls} CRL(s)` +
        (ltv.archiveTimestamp ? `; archive timestamp ${ltv.archiveTimestamp.toISOString()}` : `; ${ltv.notes.join("; ").slice(0, 200)}`);
  }
  const stamp = signed.timestamp ? `; signature timestamp ${host(signed.timestamp.tsaUrl)} ${signed.timestamp.genTime.toISOString()}`
    : signed.timestampError ? `; no signature timestamp: ${signed.timestampError.slice(0, 160)}` : "";
  return { pdf: Buffer.from(pdf), level, archiveExpires, note: stamp + note };
}

const envelopeForPdf = (envelopeId: string) => db.envelope.findUnique({
  where: { id: envelopeId },
  include: { document: true, recipients: true, events: { orderBy: { at: "asc" } }, tenant: { select: { name: true } } },
});
type PdfEnvelope = NonNullable<Awaited<ReturnType<typeof envelopeForPdf>>>;

function baseFilename(e: { title: string; document?: { filename: string } | null }): string {
  return (e.document?.filename || e.title).replace(/\.pdf$/i, "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").trim().slice(0, 100) || "document";
}
export const signedDocumentFilename = (e: { title: string; publicCode: string; document?: { filename: string } | null }) => `${baseFilename(e)} (signed ${e.publicCode}).pdf`;
export const certificateFilename = (e: { title: string; publicCode: string; document?: { filename: string } | null }) => `${baseFilename(e)} (signature certificate ${e.publicCode}).pdf`;

function sealIdentityFacts(identity: Identity) {
  return { label: identity.label, issuer: identity.issuer.replace(/^.*?CN=([^,]+).*$/, "$1"), selfSigned: identity.selfSigned };
}

/** "via signing link + email code (" in the SIGNED event, which records what actually happened. */
function realizedVerification(e: PdfEnvelope, r: PdfEnvelope["recipients"][number]): string | null {
  const ev = e.events.find((x) => (x.action === "SIGNED" || x.action === "APPROVED") && x.detail?.includes(`<${r.email}>`));
  // "… via signing link + email code (typed signature …)", or for approvals "… via signing link. Note: …".
  const m = ev?.detail ? /\bvia (.+?)(?: \(|\. Note:|$)/.exec(ev.detail) : null;
  return m ? m[1] : null;
}

function parseConsent(snapshot: string | null): { version: string; digest: string } | null {
  try {
    const c = snapshot ? JSON.parse(snapshot) : null;
    return c && typeof c.version === "string" && typeof c.digest === "string" ? { version: c.version, digest: c.digest } : null;
  } catch { return null; }
}

const ROUTING_LABEL: Record<string, string> = { PARALLEL: "Everyone at once", SEQUENTIAL: "One after another", STEPS: "Custom steps" };

/** The certificate for an envelope whose signed document is (or is not) stored. */
async function buildCertificate(e: PdfEnvelope, identity: Identity, signedDocument: CertificateInput["signedDocument"]): Promise<Uint8Array> {
  const documentSha256 = e.document?.sha256 ?? (e.contractText ? createHash("sha256").update(e.contractText, "utf8").digest("hex") : e.sha256!);
  // The route as it ran: "One after another (3 steps)", or each custom step with its people, in the document's language.
  const locale = asLocale(e.locale);
  const tr = trFor(locale);
  const words = { everyone: tr("Everyone at once"), oneAfter: (n: number) => tr("One after another ({count} steps)", { count: n }), allOf: tr("all of "), anyOf: tr("any one of ") };
  const route = e.routing ? describeRoute(e.routing, e.recipients, parseStepRules(e.stepRules), words) : null;
  const routing = route ? (e.routing === "STEPS" && route !== words.everyone ? `${tr(ROUTING_LABEL.STEPS)}: ${route}` : route) : null;
  return composeCertificatePdf({
    code: e.publicCode, title: e.title, tenantName: e.tenant.name,
    sealedAt: e.sealedAt!, sentAt: e.createdAt, sealDigest: e.sha256!,
    documentSha256, documentLabel: e.document ? "Original document (SHA-256)" : "Contract text as sent (SHA-256)",
    manifestTimestamp: e.sealTimestampAt && e.sealTimestampTsa ? { at: e.sealTimestampAt, tsa: host(e.sealTimestampTsa) } : null,
    identity: sealIdentityFacts(identity),
    signedDocument,
    recipients: e.recipients.map((r) => ({
      order: r.order, step: r.role === "CC" ? undefined : r.step, name: r.name, email: r.email, role: r.role, status: r.status,
      verification: realizedVerification(e, r), signedAt: r.signedAt, method: r.signatureMethod, image: r.signatureImage,
    })),
    events: e.events.filter((ev) => ev.at.getTime() <= e.sealedAt!.getTime() + 1000).map((ev) => ({ at: ev.at, actor: ev.actor, action: ev.action, detail: ev.detail })),
    routing,
    consent: parseConsent(e.consentSnapshot), locale,
    manifestJson: e.sealManifest, timestampToken: e.sealTimestamp,
  });
}

/**
 * Produce and store the two files of a sealed envelope: the signed document
 * and its signature certificate. Idempotent; never throws (the seal already
 * exists; this adds the files). A certificate that failed alone is produced
 * on its own next time.
 */
export async function sealEnvelopePdf(envelopeId: string): Promise<SealPdfOutcome> {
  const e = await envelopeForPdf(envelopeId);
  if (!e || !e.sealedAt || !e.sha256 || e.status !== "COMPLETED") return { status: "SKIPPED", reason: "not sealed" };
  if (e.filesDeletedAt) return { status: "SKIPPED", reason: "files deleted under the retention policy" };
  if (e.signedPdfKey && e.certificateKey) return { status: "ALREADY" };
  // A template envelope is typeset from its text snapshot; one sent before
  // snapshots existed has no reliable text (the template may have changed).
  if (!e.document && !e.contractText) return { status: "SKIPPED", reason: "no uploaded PDF and no contract text snapshot" };

  try {
    const identity = await getSealIdentity(e.tenantId);
    const tsa = await assignedTsa(e.tenantId);
    const signerText = `${identity.label} (${identity.selfSigned ? "self-signed" : `issued by ${identity.issuer}`}, SHA-256 ${identity.thumbprint.replace(/:/g, "").slice(0, 16).toLowerCase()})`;
    let docSha = e.signedPdfSha256;
    let docLevel = e.signedPdfLevel ?? "";
    let docInfo: CertificateInput["signedDocument"] = null;

    if (!e.signedPdfKey) {
      let fields: SealedPdfInput["fields"] = [];
      try { fields = e.fields ? JSON.parse(e.fields) : []; } catch { fields = []; }
      const common = {
        code: e.publicCode, title: e.title, tenantName: e.tenant.name, locale: asLocale(e.locale),
        sealedAt: e.sealedAt, sealDigest: e.sha256,
        manifestTimestamp: e.sealTimestampAt && e.sealTimestampTsa ? { at: e.sealTimestampAt, tsa: host(e.sealTimestampTsa) } : null,
        identity: sealIdentityFacts(identity),
        signers: e.recipients.filter((r) => r.role === "SIGNER").map((r) => ({
          order: r.order, name: r.name, email: r.email, signedAt: r.signedAt,
          method: r.signatureMethod, font: r.signatureFont, image: r.signatureImage,
        })),
        fields: Array.isArray(fields) ? fields.filter((f) => f && typeof f.id === "string") : [],
      };
      let prepared: Uint8Array;
      if (e.document) {
        const original = await readStoredBytes(e.document.storageKey);
        if (createHash("sha256").update(original).digest("hex") !== e.document.sha256) {
          throw new Error("the stored file no longer matches its upload fingerprint");
        }
        prepared = await composeSealedPdf({ ...common, original, documentSha256: e.document.sha256 });
      } else {
        prepared = await composeTemplateSealedPdf({
          ...common, contractText: e.contractText!, documentSha256: createHash("sha256").update(e.contractText!, "utf8").digest("hex"),
        });
      }
      const doc = await signLongTerm(prepared, identity, tsa?.url ?? null);
      const stored = await storeSealedPdf(e.tenantId, doc.pdf);
      const now = new Date();
      // Conditional: a concurrent producer (download while the sign route seals) that got there first wins.
      const won = await db.$transaction(async (tx) => {
        const claimed = await tx.envelope.updateMany({
          where: { id: e.id, signedPdfKey: null },
          data: {
            signedPdfKey: stored.storageKey, signedPdfSha256: stored.sha256, signedPdfLevel: doc.level, signedPdfSigner: signerText, signedPdfAt: now,
            signedPdfCheckAt: nextLongTermCheck(doc.level, doc.archiveExpires, now, now),
          },
        });
        if (!claimed.count) return false;
        await tx.envelopeEvent.create({
          data: {
            envelopeId: e.id, actor: "Docurama", action: "PDF_SEALED",
            detail: `${doc.level} signed document (${doc.pdf.length} bytes, SHA-256 ${stored.sha256.slice(0, 12)}...) by ${signerText}${doc.note}`,
          },
        });
        return true;
      });
      if (!won) { await deleteSealedPdf(stored.storageKey); return { status: "ALREADY" }; }
      docSha = stored.sha256;
      docLevel = doc.level;
      docInfo = { sha256: stored.sha256, bytes: doc.pdf.length, pages: (await PDFDocument.load(doc.pdf, { updateMetadata: false })).getPageCount(), filename: signedDocumentFilename(e) };
    } else if (e.signedPdfSha256) {
      const bytes = await readSealedPdf(e.signedPdfKey);
      docInfo = { sha256: e.signedPdfSha256, bytes: bytes.length, pages: (await PDFDocument.load(bytes, { updateMetadata: false })).getPageCount(), filename: signedDocumentFilename(e) };
    }

    // The certificate. Its failure keeps the signed document; it is retried on its own.
    let certificate: { sha256: string; level: string } | null = null;
    try {
      const cert = await signLongTerm(await buildCertificate(e, identity, docInfo), identity, tsa?.url ?? null);
      const stored = await storeSealedPdf(e.tenantId, cert.pdf);
      const won = await db.$transaction(async (tx) => {
        const claimed = await tx.envelope.updateMany({ where: { id: e.id, certificateKey: null }, data: { certificateKey: stored.storageKey, certificateSha256: stored.sha256 } });
        if (!claimed.count) return false;
        await tx.envelopeEvent.create({
          data: {
            envelopeId: e.id, actor: "Docurama", action: "CERTIFICATE_SEALED",
            detail: `${cert.level} signature certificate (${cert.pdf.length} bytes, SHA-256 ${stored.sha256.slice(0, 12)}...) by ${signerText}, ` +
              `bound to the signed document SHA-256 ${(docSha ?? "").slice(0, 12)}...${cert.note}`,
          },
        });
        return true;
      });
      if (won) certificate = { sha256: stored.sha256, level: cert.level };
      else await deleteSealedPdf(stored.storageKey);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`[signed-pdf] ${e.publicCode}: certificate: ${reason}`);
      await db.envelopeEvent.create({
        data: { envelopeId: e.id, actor: "Docurama", action: "CERTIFICATE_FAILED", detail: `Signature certificate not produced: ${reason.slice(0, 300)}` },
      }).catch(() => undefined);
    }
    return { status: "SIGNED", level: docLevel, sha256: docSha ?? "", certificate };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(`[signed-pdf] ${e.publicCode}: ${reason}`);
    await db.envelopeEvent.create({
      data: { envelopeId: e.id, actor: "Docurama", action: "PDF_SEAL_FAILED", detail: `Sealed PDF not produced: ${reason.slice(0, 300)}` },
    }).catch(() => undefined);
    return { status: "FAILED", reason };
  }
}

export type EnvelopeFile = {
  kind: "document" | "certificate"; bytes: Buffer; filename: string; sha256: string; level: string | null;
  /** Legacy single file: the certificate is its last page. */
  includesCertificate?: boolean;
};

/** The signed document's bytes, producing the files first when an earlier attempt failed. */
export async function sealedPdfBytes(envelopeId: string): Promise<{ bytes: Buffer; filename: string; level: string | null } | null> {
  const files = await envelopeFiles(envelopeId);
  const doc = files?.find((f) => f.kind === "document");
  return doc ? { bytes: doc.bytes, filename: doc.filename, level: doc.level } : null;
}

/**
 * Both files of a completed envelope: the signed document and the signature
 * certificate (a legacy envelope has one file, the certificate being its last
 * page). Null when the envelope has none: not completed, nothing to seal, or
 * files deleted under the retention policy.
 */
export async function envelopeFiles(envelopeId: string): Promise<EnvelopeFile[] | null> {
  const select = {
    id: true, status: true, title: true, publicCode: true, filesDeletedAt: true,
    signedPdfKey: true, signedPdfSha256: true, signedPdfLevel: true, certificateKey: true, certificateSha256: true,
    document: { select: { filename: true } },
  } as const;
  let e = await db.envelope.findUnique({ where: { id: envelopeId }, select });
  if (!e || e.status !== "COMPLETED" || e.filesDeletedAt) return null;
  if (!e.signedPdfKey || !e.certificateKey) {
    await sealEnvelopePdf(e.id);
    e = await db.envelope.findUnique({ where: { id: envelopeId }, select });
    if (!e?.signedPdfKey) return null;
  }
  const out: EnvelopeFile[] = [{
    kind: "document", bytes: await readSealedPdf(e.signedPdfKey), filename: signedDocumentFilename(e),
    sha256: e.signedPdfSha256 ?? "", level: e.signedPdfLevel, includesCertificate: e.certificateKey === EMBEDDED_CERTIFICATE,
  }];
  if (e.certificateKey && e.certificateKey !== EMBEDDED_CERTIFICATE) {
    const bytes = await readSealedPdf(e.certificateKey).catch(() => null);
    if (bytes) out.push({ kind: "certificate", bytes, filename: certificateFilename(e), sha256: e.certificateSha256 ?? "", level: null });
  }
  return out;
}

/* ── Long-term upkeep ──────────────────────────────────────────────────────── */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Renew an archive timestamp this long before its TSA certificate expires. */
const RENEW_WINDOW_MS = 365 * DAY;
/** Retry a file stuck at B-T or B-LT for this long after sealing. */
const RETRY_FOR_MS = 30 * DAY;
/** A pass holds its envelope this long, so a second worker skips it. */
const LEASE_MS = 10 * MINUTE;

/** When the long-term pass should next look at a signed PDF (null: never). */
export function nextLongTermCheck(level: string | null, archiveExpires: Date | null, sealedAt: Date, now: Date): Date | null {
  if (level === "PAdES-B-LTA") {
    // At least a week apart, so a TSA that has not rotated its certificate yet is not asked daily.
    return archiveExpires ? new Date(Math.max(archiveExpires.getTime() - RENEW_WINDOW_MS, now.getTime() + 7 * DAY)) : null;
  }
  if (level === "PAdES-B-T" || level === "PAdES-B-LT") {
    const age = now.getTime() - sealedAt.getTime();
    if (age > RETRY_FOR_MS) return null;
    return new Date(now.getTime() + Math.min(DAY, Math.max(15 * MINUTE, age / 4)));
  }
  return null; // B-B: no signature timestamp, nothing can be added afterwards
}

type PassOutcome = "EXTENDED" | "RENEWED" | "NONE";

async function maintainOne(envelopeId: string, now: Date): Promise<PassOutcome> {
  const e = await db.envelope.findUnique({
    where: { id: envelopeId },
    select: { id: true, tenantId: true, publicCode: true, signedPdfKey: true, signedPdfSha256: true, signedPdfLevel: true, signedPdfAt: true, signedPdfRevisions: true },
  });
  if (!e?.signedPdfKey || !e.signedPdfSha256) return "NONE";
  const sealedAt = e.signedPdfAt ?? now;
  try {
    const pdf = await readSealedPdf(e.signedPdfKey);
    if (createHash("sha256").update(pdf).digest("hex") !== e.signedPdfSha256) {
      await db.$transaction([
        db.envelope.update({ where: { id: e.id }, data: { signedPdfCheckAt: null } }),
        db.envelopeEvent.create({ data: { envelopeId: e.id, actor: "Docurama", action: "PDF_LTV_FAILED", detail: "The stored signed PDF no longer matches its recorded SHA-256; long-term upkeep stopped." } }),
      ]);
      return "NONE";
    }
    const tsa = await assignedTsa(e.tenantId);
    const pass = await maintainLongTerm(pdf, { tsaUrl: tsa?.url ?? null, renewBefore: new Date(now.getTime() + RENEW_WINDOW_MS) });
    if (pass.action === "NONE") {
      const next = nextLongTermCheck(e.signedPdfLevel, pass.archiveExpires, sealedAt, now);
      await db.envelope.update({ where: { id: e.id }, data: { signedPdfCheckAt: next } });
      if (pass.notes.length) console.warn(`[signed-pdf] ${e.publicCode}: long-term pass: ${pass.notes.join("; ")}`);
      if (!next && (e.signedPdfLevel === "PAdES-B-T" || e.signedPdfLevel === "PAdES-B-LT")) {
        await db.envelopeEvent.create({
          data: { envelopeId: e.id, actor: "Docurama", action: "PDF_LTV_FAILED", detail: `Stays ${e.signedPdfLevel}: long-term validation data could not be obtained within 30 days (${pass.notes.join("; ").slice(0, 240)})` },
        });
      }
      return "NONE";
    }

    const stored = await storeSealedPdf(e.tenantId, pass.pdf);
    const revisions = [...signedPdfRevisions(e.signedPdfRevisions), { sha256: e.signedPdfSha256, bytes: pdf.length, level: e.signedPdfLevel, supersededAt: now.toISOString() }];
    // Conditional on the file we read: a concurrent pass that got there first wins.
    const updated = await db.envelope.updateMany({
      where: { id: e.id, signedPdfSha256: e.signedPdfSha256 },
      data: {
        signedPdfKey: stored.storageKey, signedPdfSha256: stored.sha256, signedPdfLevel: pass.level,
        signedPdfRevisions: JSON.stringify(revisions), signedPdfCheckAt: nextLongTermCheck(pass.level, pass.archiveExpires, sealedAt, now),
      },
    });
    if (!updated.count) { await deleteSealedPdf(stored.storageKey); return "NONE"; }
    // The superseded copy is a prefix of the new file (its fingerprint stays in signedPdfRevisions).
    await deleteSealedPdf(e.signedPdfKey);
    const what = pass.action === "RENEWED"
      ? `Archive timestamp renewed ${pass.archiveTimestamp?.toISOString()}, before the previous one's TSA certificate expires`
      : `Raised from ${e.signedPdfLevel} to ${pass.level}`;
    await db.envelopeEvent.create({
      data: {
        envelopeId: e.id, actor: "Docurama", action: pass.action === "RENEWED" ? "PDF_ARCHIVE_RENEWED" : "PDF_LTV_EXTENDED",
        detail: `${what}; validation data: ${pass.validation.certs} certificate(s), ${pass.validation.ocsps} OCSP response(s), ${pass.validation.crls} CRL(s)` +
          (pass.action === "EXTENDED" && pass.archiveTimestamp ? `; archive timestamp ${pass.archiveTimestamp.toISOString()}` : "") +
          `; SHA-256 ${stored.sha256.slice(0, 12)}... (${pass.pdf.length} bytes). The earlier copy (SHA-256 ${e.signedPdfSha256.slice(0, 12)}...) is its first ${pdf.length} bytes and still verifies.`,
      },
    });
    return pass.action;
  } catch (error) {
    console.warn(`[signed-pdf] ${e.publicCode}: long-term pass failed`, error);
    // Storage or database trouble: try again tomorrow (B-T/B-LT keep their 30-day limit).
    const retry = e.signedPdfLevel === "PAdES-B-LTA" ? new Date(now.getTime() + DAY) : nextLongTermCheck(e.signedPdfLevel, null, sealedAt, now);
    await db.envelope.update({ where: { id: e.id }, data: { signedPdfCheckAt: retry } }).catch(() => undefined);
    return "NONE";
  }
}

/**
 * One worker pass: the signed PDFs whose long-term check is due, oldest first.
 * Each is claimed by moving its check time forward, so concurrent workers
 * (several app instances) never process the same file twice.
 */
export async function maintainSealedPdfs(opts: { limit?: number; now?: Date } = {}): Promise<{ checked: number; extended: number; renewed: number }> {
  const now = opts.now ?? new Date();
  const due = await db.envelope.findMany({
    where: { signedPdfCheckAt: { lte: now }, signedPdfKey: { not: null } },
    orderBy: { signedPdfCheckAt: "asc" }, take: opts.limit ?? 5,
    select: { id: true, signedPdfCheckAt: true },
  });
  const out = { checked: 0, extended: 0, renewed: 0 };
  for (const d of due) {
    const claimed = await db.envelope.updateMany({ where: { id: d.id, signedPdfCheckAt: d.signedPdfCheckAt }, data: { signedPdfCheckAt: new Date(now.getTime() + LEASE_MS) } });
    if (!claimed.count) continue;
    out.checked++;
    const outcome = await maintainOne(d.id, now);
    if (outcome === "EXTENDED") out.extended++;
    if (outcome === "RENEWED") out.renewed++;
  }
  return out;
}
