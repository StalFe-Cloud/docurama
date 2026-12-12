/**
 * Files attached to completion emails: the signed document and the signature
 * certificate.
 *
 * The outbox row stores references only ({ kind, envelopeId }); the bytes are
 * read from storage when the message is sent, so no file is copied into the
 * database. Above MAIL_MAX_ATTACHMENTS_MB (default 15) only the certificate is
 * attached and the document stays behind the download link. When the files
 * are gone (deleted under the retention policy before a late retry), the email
 * goes without them and says so.
 */
import { db } from "@/lib/db";
import { envelopeFiles, type EnvelopeFile } from "@/lib/signed-pdf";
import { asLocale, translate, type Locale } from "@/lib/locale";

export type AttachmentRef = { kind: "document" | "certificate"; envelopeId: string; locale?: Locale };

/** References for both files; `locale` is the language of the lines describing them in the email. */
export function attachmentRefs(envelopeId: string, locale: Locale = "en"): string {
  const refs: AttachmentRef[] = [{ kind: "document", envelopeId }, { kind: "certificate", envelopeId }];
  return JSON.stringify(locale === "en" ? refs : refs.map((r) => ({ ...r, locale })));
}

export function parseAttachmentRefs(json: string | null | undefined): AttachmentRef[] {
  try {
    const raw = json ? JSON.parse(json) : [];
    return Array.isArray(raw)
      ? raw.filter((r) => r && (r.kind === "document" || r.kind === "certificate") && typeof r.envelopeId === "string")
      : [];
  } catch {
    return [];
  }
}

export function maxAttachmentBytes(): number {
  const mb = Number(process.env.MAIL_MAX_ATTACHMENTS_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : 15) * 1024 * 1024;
}

export type ResolvedAttachments = {
  attachments: { filename: string; content: Buffer; contentType: string }[];
  /** Lines describing what is attached (or why not), added to the message. */
  lines: string[];
};

const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const LABEL: Record<EnvelopeFile["kind"], string> = { document: "Signed document", certificate: "Signature certificate" };

/** Pick what fits under the cap: both files, else the certificate alone. Pure, for tests. */
export function chooseAttachments(files: Pick<EnvelopeFile, "kind" | "bytes">[], cap: number): { attach: EnvelopeFile["kind"][]; skipped: EnvelopeFile["kind"][] } {
  const total = files.reduce((n, f) => n + f.bytes.length, 0);
  if (total <= cap) return { attach: files.map((f) => f.kind), skipped: [] };
  const cert = files.find((f) => f.kind === "certificate");
  if (cert && cert.bytes.length <= cap) return { attach: ["certificate"], skipped: files.filter((f) => f.kind !== "certificate").map((f) => f.kind) };
  return { attach: [], skipped: files.map((f) => f.kind) };
}

export async function resolveAttachments(json: string | null | undefined): Promise<ResolvedAttachments> {
  const refs = parseAttachmentRefs(json);
  if (!refs.length) return { attachments: [], lines: [] };
  const tr = (text: string, vars?: Record<string, string>) => translate(asLocale(refs[0].locale), text, vars);
  const wanted = new Set(refs.map((r) => r.kind));
  const files: EnvelopeFile[] = [];
  let deleted = false;
  for (const envelopeId of new Set(refs.map((r) => r.envelopeId))) {
    const found = await envelopeFiles(envelopeId).catch(() => null);
    if (!found) {
      const e = await db.envelope.findUnique({ where: { id: envelopeId }, select: { filesDeletedAt: true } }).catch(() => null);
      if (e?.filesDeletedAt) deleted = true;
      continue;
    }
    files.push(...found.filter((f) => wanted.has(f.kind)));
  }
  if (!files.length) {
    return {
      attachments: [],
      lines: [deleted
        ? tr("The files are no longer attached: they were deleted from Docurama under the sender's retention policy. The verification code still proves the signatures.")
        : tr("The files could not be attached to this email. Use the download link.")],
    };
  }
  const { attach, skipped } = chooseAttachments(files, maxAttachmentBytes());
  const attached = files.filter((f) => attach.includes(f.kind));
  const lines = attached.map((f) => tr("Attached: {file}, {name} ({size})", { file: tr(LABEL[f.kind]), name: f.filename, size: size(f.bytes.length) }));
  if (skipped.length) {
    lines.push(skipped.length > 1
      ? tr("Not attached (too large for email): the signed document and the signature certificate. Use the download link instead.")
      : tr("Not attached (too large for email): {file}. Use the download link instead.", { file: tr(LABEL[skipped[0]]).toLowerCase() }));
  }
  if (files.some((f) => f.includesCertificate)) lines.push(tr("The signature certificate is the last page of the signed document."));
  return {
    attachments: attached.map((f) => ({ filename: f.filename, content: f.bytes, contentType: "application/pdf" })),
    lines,
  };
}
