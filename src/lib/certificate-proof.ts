/**
 * Read the proof a Docurama signature certificate carries inside it: the
 * seal manifest (seal-manifest.json, whose SHA-256 is the sealed digest) and
 * the RFC 3161 timestamp token (seal-timestamp.tsr), both PDF embedded files.
 * Runs in the browser as well as on the server: the certificate never has to
 * leave the device to be checked.
 */
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString, decodePDFRawStream } from "pdf-lib";

export const MANIFEST_FILENAME = "seal-manifest.json";
export const TIMESTAMP_FILENAME = "seal-timestamp.tsr";

/** Every embedded file of a PDF, by name (the EmbeddedFiles name tree). */
export async function embeddedFiles(bytes: Uint8Array | ArrayBuffer): Promise<Map<string, Uint8Array>> {
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const out = new Map<string, Uint8Array>();
  const names = pdf.catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  const root = names?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
  const seen = new Set<PDFDict>();
  const walk = (node: PDFDict | undefined, depth: number) => {
    if (!node || seen.has(node) || depth > 16) return;
    seen.add(node);
    const pairs = node.lookupMaybe(PDFName.of("Names"), PDFArray);
    if (pairs) {
      for (let i = 0; i + 1 < pairs.size(); i += 2) {
        const key = pairs.lookup(i);
        const name = key instanceof PDFString || key instanceof PDFHexString ? key.decodeText() : null;
        const spec = pairs.lookup(i + 1);
        if (!name || !(spec instanceof PDFDict)) continue;
        const ef = spec.lookupMaybe(PDFName.of("EF"), PDFDict);
        const stream = ef?.lookup(PDFName.of("F"));
        if (stream instanceof PDFRawStream) out.set(name, decodePDFRawStream(stream).decode());
      }
    }
    const kids = node.lookupMaybe(PDFName.of("Kids"), PDFArray);
    if (kids) for (let i = 0; i < kids.size(); i++) {
      const kid = kids.lookup(i);
      if (kid instanceof PDFDict) walk(kid, depth + 1);
    }
  };
  walk(root, 0);
  return out;
}

export type ManifestSummary = {
  code: string | null; title: string | null; sealedAt: string | null; documentSha256: string | null;
  recipients: { order: number; name: string; email: string; role: string; status: string; signedAt: string | null }[];
};

export type CertificateProof = {
  manifestBytes: Uint8Array; manifestSha256: string; manifest: ManifestSummary; timestampToken: Uint8Array | null;
};

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function summarise(json: string): ManifestSummary | null {
  try {
    const m = JSON.parse(json) as {
      envelope?: { code?: string; title?: string; sealedAt?: string };
      document?: { sha256?: string | null };
      recipients?: { order?: number; name?: string; email?: string; role?: string; status?: string; signedAt?: string | null }[];
    };
    if (!m || typeof m !== "object" || !m.envelope) return null;
    return {
      code: typeof m.envelope.code === "string" ? m.envelope.code : null,
      title: typeof m.envelope.title === "string" ? m.envelope.title : null,
      sealedAt: typeof m.envelope.sealedAt === "string" ? m.envelope.sealedAt : null,
      documentSha256: typeof m.document?.sha256 === "string" ? m.document.sha256 : null,
      recipients: Array.isArray(m.recipients) ? m.recipients.map((r) => ({
        order: Number(r.order ?? 0), name: String(r.name ?? ""), email: String(r.email ?? ""), role: String(r.role ?? "SIGNER"),
        status: String(r.status ?? ""), signedAt: typeof r.signedAt === "string" ? r.signedAt : null,
      })) : [],
    };
  } catch {
    return null;
  }
}

/** The proof inside a certificate, or null when the PDF carries no Docurama seal manifest. */
export async function readCertificateProof(bytes: Uint8Array | ArrayBuffer): Promise<CertificateProof | null> {
  const files = await embeddedFiles(bytes);
  const manifestBytes = files.get(MANIFEST_FILENAME);
  if (!manifestBytes) return null;
  const manifest = summarise(new TextDecoder().decode(manifestBytes));
  if (!manifest) return null;
  return { manifestBytes, manifestSha256: await sha256Hex(manifestBytes), manifest, timestampToken: files.get(TIMESTAMP_FILENAME) ?? null };
}
