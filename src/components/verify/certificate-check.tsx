"use client";

/**
 * "Check a signature certificate": the certificate's embedded seal manifest
 * is read and hashed in the browser, then its digest is compared with the
 * one recorded for its code. Works after the files were deleted and after the
 * record was anonymised: the certificate carries the full record itself.
 */

import { useState } from "react";
import { FileCheck2, FileX2, ScrollText } from "lucide-react";
import type { VerifyResult } from "@/lib/verify";
import type { CertificateProof } from "@/lib/certificate-proof";
import { useI18n } from "@/lib/i18n";
import { intlTag, longDate } from "@/lib/locale";

type State =
  | { busy: true }
  | { error: string }
  | { name: string; proof: CertificateProof; verdict: "match" | "mismatch" | "unknown-code" | "not-sealed"; sealedAt: string | null };

const ROLE: Record<string, string> = { SIGNER: "Signer", APPROVER: "Approver", CC: "Copy" };

export function CertificateCheck() {
  const { tr, locale } = useI18n();
  const tag = intlTag(locale);
  const [state, setState] = useState<State | null>(null);

  const check = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 30 * 1024 * 1024) { setState({ error: tr("This file is larger than any Docurama certificate.") }); return; }
    setState({ busy: true });
    try {
      const { readCertificateProof } = await import("@/lib/certificate-proof");
      const proof = await readCertificateProof(new Uint8Array(await file.arrayBuffer()));
      if (!proof || !proof.manifest.code) {
        setState({ error: tr("{name} carries no Docurama seal record. Signature certificates issued since December 2026 do; for older documents, use the verification code.", { name: file.name }) });
        return;
      }
      const res = await fetch(`/api/v1/verify/${encodeURIComponent(proof.manifest.code)}`, { credentials: "same-origin" });
      const body = (await res.json().catch(() => null)) as VerifyResult | null;
      let verdict: "match" | "mismatch" | "unknown-code" | "not-sealed" = "unknown-code";
      let sealedAt: string | null = null;
      if (body?.result === "VERIFIED" || body?.result === "INTEGRITY_FAILED") {
        verdict = body.envelope.sha256 === proof.manifestSha256 ? "match" : "mismatch";
        sealedAt = body.envelope.sealedAt;
      } else if (body?.result === "VERIFIED_ATTESTED") {
        verdict = body.attestation.sha256 === proof.manifestSha256 ? "match" : "mismatch";
        sealedAt = body.attestation.sealedAt;
      } else if (body?.result === "NOT_SEALED" || body?.result === "VOIDED") {
        verdict = "not-sealed";
      }
      setState({ name: file.name, proof, verdict, sealedAt });
    } catch {
      setState({ error: tr("This file could not be read as a PDF.") });
    }
  };

  return (
    <div className="space-y-3" data-testid="certificate-check">
      <label className="flex cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 rounded-md text-sm focus-within:ring-2 focus-within:ring-ring">
        <ScrollText className="h-4 w-4 shrink-0 text-primary" aria-hidden />
        <span className="font-medium">{tr("Check a signature certificate")}</span>
        <span className="text-xs text-muted-foreground">{tr("Read on this device, never uploaded. Works even after the files were deleted.")}</span>
        <input type="file" accept="application/pdf,.pdf" className="sr-only" data-testid="certificate-input"
          onChange={(e) => { void check(e.target.files?.[0]); e.target.value = ""; }} />
        <span className="ml-auto rounded-md border px-2.5 py-1 text-xs font-medium hover:bg-muted">{tr("Choose certificate")}</span>
      </label>
      <div aria-live="polite">
        {state && "busy" in state && <p className="text-xs text-muted-foreground">{tr("Reading the seal record…")}</p>}
        {state && "error" in state && <p className="text-xs text-destructive" data-testid="certificate-error">{state.error}</p>}
        {state && "proof" in state && (
          state.verdict === "match" ? (
            <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3" data-testid="certificate-match">
              <p className="flex items-center gap-1.5 text-sm font-medium text-primary">
                <FileCheck2 className="h-4 w-4 shrink-0" aria-hidden />
                {state.sealedAt
                  ? tr("Authentic: the record inside {name} is exactly what was sealed for {code} on {date}.", { name: state.name, code: state.proof.manifest.code, date: longDate(locale, state.sealedAt) })
                  : tr("Authentic: the record inside {name} is exactly what was sealed for {code}.", { name: state.name, code: state.proof.manifest.code })}
              </p>
              {state.proof.manifest.title && <p className="text-xs text-muted-foreground">{tr("Document: {title}", { title: state.proof.manifest.title })}</p>}
              <ul className="space-y-0.5 text-xs">
                {state.proof.manifest.recipients.map((r) => (
                  <li key={`${r.order}-${r.email}-${r.role}`}>
                    {tr(ROLE[r.role] ?? r.role)} {r.order}: <span className="font-medium">{r.name}</span> ({r.email})
                    {r.signedAt ? `, ${tr("signed {time} UTC", { time: new Date(r.signedAt).toLocaleString(tag, { timeZone: "UTC" }) })}` : r.status ? `, ${r.status.toLowerCase()}` : ""}
                  </li>
                ))}
              </ul>
              <p className="break-all font-mono text-[11px] text-muted-foreground">{tr("Seal digest {digest}", { digest: state.proof.manifestSha256 })}</p>
            </div>
          ) : (
            <p className="flex items-start gap-1.5 text-xs font-medium text-destructive" data-testid="certificate-mismatch">
              <FileX2 className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
              {state.verdict === "mismatch"
                ? tr("{name} names {code}, but its record differs from what was sealed: it was altered, or it is not genuine.", { name: state.name, code: state.proof.manifest.code })
                : state.verdict === "not-sealed"
                  ? tr("{code} is not a sealed document here, so this certificate cannot be confirmed.", { code: state.proof.manifest.code })
                  : tr("Docurama has no sealed document {code}. This certificate was not issued here.", { code: state.proof.manifest.code })}
            </p>
          )
        )}
      </div>
    </div>
  );
}
