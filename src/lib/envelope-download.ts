/**
 * Downloads of a completed envelope's two files (the signed document and the
 * signature certificate), shared by the recipient links, the workspace and
 * the API. A file deleted under the retention policy answers 410 Gone with
 * the date, never a bare error.
 */
import { db } from "@/lib/db";
import { envelopeFiles, type EnvelopeFile } from "@/lib/signed-pdf";
import { jsonError } from "@/lib/serializers";

export type FileKind = EnvelopeFile["kind"];
export const isFileKind = (v: string): v is FileKind => v === "document" || v === "certificate";

export function pdfResponse(file: { bytes: Buffer; filename: string }, disposition: "attachment" | "inline" = "attachment"): Response {
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

type Gate = { id: string; status: string; documentId: string | null; contractText: string | null; filesDeletedAt: Date | null; sealedAt: Date | null };

/** Why there is nothing to download, as a response; null when the files can be read. */
export function unavailable(e: Gate): Response | null {
  if (e.status !== "COMPLETED") return jsonError("The files exist once everyone has signed.", 409);
  if (e.filesDeletedAt) {
    return jsonError(`The files were deleted on ${e.filesDeletedAt.toISOString().slice(0, 10)} under the sender's retention policy. ` +
      "Every party received them by email; the verification code still proves the signatures.", 410);
  }
  if (!e.documentId && !e.contractText) return jsonError("There is no signed PDF for this document (sent before contract text was kept).", 404);
  return null;
}

/** One file of an envelope, producing the files first when an earlier attempt failed. */
export async function envelopeFile(envelopeId: string, kind: FileKind): Promise<EnvelopeFile | "missing"> {
  const files = await envelopeFiles(envelopeId);
  if (!files) return "missing";
  const found = files.find((f) => f.kind === kind);
  // Legacy single file: the certificate is its last page.
  if (!found && kind === "certificate" && files[0]?.includesCertificate) return files[0];
  return found ?? "missing";
}

export async function recordDownload(envelopeId: string, actor: string, kind: FileKind, how: string) {
  await db.envelopeEvent.create({
    data: { envelopeId, actor, action: kind === "document" ? "SIGNED_PDF_DOWNLOADED" : "CERTIFICATE_DOWNLOADED", detail: `${kind === "document" ? "Signed document" : "Signature certificate"} downloaded ${how}` },
  }).catch(() => undefined);
}
