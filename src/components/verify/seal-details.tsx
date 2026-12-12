"use client";

/**
 * Seal details shared by the public verify portal and the workspace Verify
 * page: what the seal covers, the local file check, and the failure panel
 * shown when the records no longer match what was sealed.
 */

import { useState } from "react";
import { Check, Clock, FileCheck2, FileSearch, FileX2, ListTree, Minus, ShieldAlert } from "lucide-react";
import { SEAL_MISMATCH_LABELS, isManifestSeal, type SealCheck } from "@/lib/seal-shared";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n";
import { intlTag, longDate, type Vars } from "@/lib/locale";
import { rich } from "@/components/i18n/rich";

function coverage(seal: SealCheck, tr: Tr, trPlural: TrPlural) {
  const has = (k: SealCheck["scope"][number]) => seal.scope.includes(k);
  return [
    {
      key: "document",
      label: seal.documentSha256 ? tr("Signed file (SHA-256 fingerprint)") : tr("Signed file: none, sent from a template"),
      on: has("document"),
    },
    { key: "signers", label: tr("Signer records ({count})", { count: seal.bound.signers }), on: has("signers") },
    ...(has("signing-order") ? [{ key: "signing-order", label: tr("Signing order (who acted in which step)"), on: true }] : []),
    { key: "audit-trail", label: trPlural(seal.bound.events, "Audit trail ({count} event)", "Audit trail ({count} events)"), on: has("audit-trail") },
    { key: "field-values", label: tr("Field values ({count})", { count: seal.bound.fields }), on: has("field-values") },
  ];
}

type Tr = (text: string, vars?: Vars) => string;
type TrPlural = (count: number, one: string, other: string, vars?: Vars) => string;

/** What the seal binds, and whether it is anchored in the transparency log. */
export function SealCoverage({ seal }: { seal: SealCheck }) {
  const { tr, trPlural, locale } = useI18n();
  const v2 = isManifestSeal(seal.format);
  const anonymised = seal.lifecycle?.anonymisedAt;
  return (
    <div className="space-y-2.5 rounded-lg border bg-card p-3">
      <p className="text-xs font-medium">
        {anonymised
          ? tr("Personal data was removed from this record under the retention policy; the seal still checks by its digest, timestamp and ledger entry")
          : tr("Seal recomputed from the records just now: they match what was sealed")}
      </p>
      <LifecycleNotice seal={seal} />
      {!anonymised && <ul className="grid gap-1.5 text-sm sm:grid-cols-2">
        {coverage(seal, tr, trPlural).map((item) => (
          <li key={item.key} className={cn("flex items-center gap-2", !item.on && "text-muted-foreground")}>
            {item.on
              ? <Check className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
              : <Minus className="h-3.5 w-3.5 shrink-0" aria-hidden />}
            <span>{item.label}</span>
            <span className="sr-only">{item.on ? tr("covered by the seal") : tr("not covered by the seal")}</span>
          </li>
        ))}
      </ul>}
      {!v2 && !anonymised && (
        <p className="text-xs leading-relaxed text-muted-foreground">
          {seal.documentSha256
            ? tr("This envelope was sealed before signer data was bound into the seal. Its digest covers the signed file only. Envelopes sealed now also bind signer names, event details and field values.")
            : tr("This envelope was sealed before signer data was bound into the seal. Its digest covers the signer roster and event list, without names, event details or field values. Envelopes sealed now also bind signer names, event details and field values.")}
        </p>
      )}
      <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
        <Clock className="mt-px h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
        {seal.timestamp
          ? tr("RFC 3161 timestamp from {tsa}: the seal existed at {time} UTC.", { tsa: seal.timestamp.tsa, time: new Date(seal.timestamp.at).toLocaleString(intlTag(locale), { timeZone: "UTC" }) })
          : tr("No trusted timestamp: the sealing time comes from Docurama's clock.")}
      </p>
      <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
        <ListTree className="mt-px h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
        {seal.transparency.status === "MATCHES"
          ? tr("Seal digest committed to the workspace transparency log, entry #{seq}.", { seq: seal.transparency.seq })
          : tr("Not yet committed to the transparency log (it is committed at the latest when the evidence pack is exported).")}
      </p>
    </div>
  );
}

/** Files deleted, or the record anonymised, under the workspace's retention policy. */
export function LifecycleNotice({ seal }: { seal: SealCheck }) {
  const { tr, locale } = useI18n();
  const l = seal.lifecycle;
  if (!l) return null;
  const day = (iso: string) => longDate(locale, iso);
  return (
    <p className="rounded-md bg-muted/60 px-2.5 py-2 text-xs leading-relaxed text-muted-foreground" data-testid="lifecycle-notice">
      {l.anonymisedAt
        ? tr("Anonymised on {date}: names, emails and field values are no longer held here. A party's signature certificate still carries the full record, and its fingerprint is checked below.", { date: day(l.anonymisedAt) })
        : l.filesDeletedAt
          ? tr("Files deleted on {date} under the sender's retention policy. Every party received them by email; check your copy below.", { date: day(l.filesDeletedAt) })
          : null}
    </p>
  );
}

async function sha256OfFile(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Hash a copy of the file in the browser and compare fingerprints: the
 * original upload, the PAdES-signed PDF, or an earlier copy of it that a
 * long-term update (validation data, archive timestamp) has since extended.
 */
export function FileFingerprintCheck({ documentSha256, signedPdfSha256 = null, earlierSignedPdfs = [], certificateSha256 = null }: {
  documentSha256: string; signedPdfSha256?: string | null; earlierSignedPdfs?: { sha256: string; level: string | null }[];
  certificateSha256?: string | null;
}) {
  const { tr } = useI18n();
  const [state, setState] = useState<{ name: string; match: "original" | "signed" | "earlier" | "certificate" | null; level?: string | null } | { busy: true } | { error: string } | null>(null);

  const check = async (file: File | undefined) => {
    if (!file) return;
    setState({ busy: true });
    try {
      const hash = await sha256OfFile(file);
      const earlier = earlierSignedPdfs.find((r) => r.sha256 === hash);
      setState({
        name: file.name, level: earlier?.level,
        match: hash === documentSha256 ? "original" : hash === signedPdfSha256 ? "signed" : hash === certificateSha256 ? "certificate" : earlier ? "earlier" : null,
      });
    } catch {
      setState({ error: tr("This browser could not read the file.") });
    }
  };

  return (
    <div className="space-y-2 rounded-lg border border-dashed p-3">
      <label className="flex cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 rounded-md text-sm focus-within:ring-2 focus-within:ring-ring">
        <FileSearch className="h-4 w-4 shrink-0 text-primary" aria-hidden />
        <span className="font-medium">{tr("Check your copy of the file")}</span>
        <span className="text-xs text-muted-foreground">{tr("Hashed on this device, never uploaded.")}</span>
        <input
          type="file" accept="application/pdf,.pdf" className="sr-only"
          onChange={(e) => { void check(e.target.files?.[0]); e.target.value = ""; }}
        />
        <span className="ml-auto rounded-md border px-2.5 py-1 text-xs font-medium hover:bg-muted">{tr("Choose file")}</span>
      </label>
      <div aria-live="polite">
        {state && "busy" in state && <p className="text-xs text-muted-foreground">{tr("Computing SHA-256…")}</p>}
        {state && "error" in state && <p className="text-xs text-destructive">{state.error}</p>}
        {state && "match" in state && (state.match ? (
          <p className="flex items-center gap-1.5 text-xs font-medium text-primary">
            <FileCheck2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {state.match === "signed"
              ? tr("{name} is the signed PDF sealed by Docurama, byte for byte.", { name: state.name })
              : state.match === "certificate"
                ? tr("{name} is the signature certificate Docurama issued for this document, byte for byte.", { name: state.name })
              : state.match === "earlier"
                ? tr("{name} is an earlier copy of the signed PDF, byte for byte. It is still valid; the current copy adds long-term validation data.", { name: state.level ? `${state.name} (${state.level.replace("-", " ")})` : state.name })
                : tr("{name} is the exact file that was sent for signature.", { name: state.name })}
          </p>
        ) : (
          <p className="flex items-center gap-1.5 text-xs font-medium text-destructive">
            <FileX2 className="h-3.5 w-3.5 shrink-0" aria-hidden /> {tr("{name} is not the original, the signed PDF or its certificate: its fingerprint differs by at least one byte.", { name: state.name })}
          </p>
        ))}
      </div>
    </div>
  );
}

/** Shown instead of the verified card when the records no longer match. */
export function SealIntegrityFailed({ seal, title, tenantName, sealedAt }: {
  seal: SealCheck; title: string; tenantName: string; sealedAt: string;
}) {
  const { tr, locale } = useI18n();
  return (
    <div className="space-y-3 rounded-lg border border-destructive/40 bg-destructive/5 p-4">
      <p className="flex items-center gap-2 text-sm font-semibold text-destructive">
        <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden /> {tr("Not verified: the records changed after sealing")}
      </p>
      <p className="text-sm text-muted-foreground">
        {tr("“{title}” from {tenant} was sealed on {date}, but recomputing the seal from today's records gives a different result. These parts no longer match:", { title, tenant: tenantName, date: new Date(sealedAt).toLocaleString(intlTag(locale)) })}
      </p>
      <ul className="list-disc space-y-0.5 pl-5 text-sm">
        {seal.mismatches.map((m) => <li key={m}>{tr(SEAL_MISMATCH_LABELS[m])}</li>)}
      </ul>
      <p className="text-xs text-muted-foreground">
        {rich(tr("Do not rely on this document until the sender explains the difference. The digest sealed at signing was {digest}."), { digest: <span className="break-all font-mono">{seal.sealDigest}</span> })}
      </p>
    </div>
  );
}
