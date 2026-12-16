/**
 * Serializers that strip sensitive fields before responses leave the server.
 *
 * This is the fix for the original P0-2 vulnerability class: recipient
 * signing tokens (and verification code hashes) must never be serialized
 * into envelope payloads that other signers or workspace members can read.
 */

export type PublicRecipient = {
  id: string; name: string; email: string; role: string;
  status: string; order: number; authMethod: string; signedAt: string | null;
  /** Signing step (src/lib/routing.ts); 0 for copy recipients. */
  step: number;
  /** Copy recipients: the step from which they may also view the document (null: a copy at the end only; always null for others). */
  viewFromStep: number | null;
};

export function publicRecipient(r: {
  id: string; name: string; email: string; role: string;
  status: string; order: number; authMethod: string; signedAt: Date | null; step?: number; viewFromStep?: number | null;
}): PublicRecipient {
  return {
    id: r.id, name: r.name, email: r.email, role: r.role,
    status: r.status, order: r.order, authMethod: r.authMethod,
    signedAt: r.signedAt ? r.signedAt.toISOString() : null,
    step: r.role === "CC" ? 0 : r.step ?? r.order,
    viewFromStep: r.role === "CC" ? r.viewFromStep ?? null : null,
  };
}

export function iso<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = v instanceof Date ? v.toISOString() : v;
  }
  return out as T;
}

export function isos<T extends Record<string, unknown>>(rows: T[]): T[] {
  return rows.map(iso);
}

/** An envelope row for JSON responses: dates as ISO strings, without the
 * seal manifest and timestamp token (kilobytes each; the evidence pack and
 * the verify endpoints are where those are served and checked) and without
 * the sealed PDF's internal storage key. */
export function envelopeRow<T extends { sealManifest?: string | null; sealTimestamp?: string | null; signedPdfKey?: string | null; certificateKey?: string | null; contractText?: string | null; signedPdfRevisions?: string | null; signedPdfCheckAt?: Date | null } & Record<string, unknown>>(e: T) {
  const { sealManifest: _manifest, sealTimestamp: _token, signedPdfKey: _key, certificateKey, signedPdfRevisions: _revisions, signedPdfCheckAt: _check, contractText, ...rest } = e;
  void _manifest; void _token; void _key; void _revisions; void _check;
  // The certificate is a separate file unless the envelope was sealed before the split ("EMBEDDED").
  return { ...iso(rest), hasContractText: Boolean(contractText), separateCertificate: Boolean(certificateKey) && certificateKey !== "EMBEDDED" };
}

export const jsonError = (message: string, status = 400) =>
  new Response(JSON.stringify({ error: message }), {
    status, headers: { "content-type": "application/json" },
  });

export const jsonOk = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status, headers: { "content-type": "application/json" },
  });

/**
 * What the platform admin console may see of a customer's envelope: metadata
 * only (GDPR Art. 5(1)(c) data minimisation, Art. 25 privacy by design). No
 * title, no document, no signer or sender identity: support works from the
 * verification code, the workspace and the status. A data subject's own
 * export (DSAR) is the one place titles leave the workspace, by law.
 */
export const ADMIN_ENVELOPE_SELECT = {
  id: true, publicCode: true, status: true, createdAt: true, sealedAt: true, completedAt: true,
  conformanceLevel: true, pages: true,
  recipients: { select: { role: true, status: true } },
} as const;

export function adminEnvelopeMeta(e: {
  id: string; publicCode: string; status: string; createdAt: Date; sealedAt: Date | null; completedAt: Date | null;
  conformanceLevel: string | null; pages: number; recipients: { role: string; status: string }[];
}) {
  const parties = e.recipients.filter((r) => r.role !== "CC");
  return {
    id: e.id, publicCode: e.publicCode, status: e.status, pages: e.pages, conformanceLevel: e.conformanceLevel,
    createdAt: e.createdAt.toISOString(), sealedAt: e.sealedAt?.toISOString() ?? null, completedAt: e.completedAt?.toISOString() ?? null,
    signerCount: parties.length,
    signedCount: parties.filter((r) => r.status === "SIGNED" || r.status === "APPROVED").length,
    ccCount: e.recipients.length - parties.length,
  };
}
