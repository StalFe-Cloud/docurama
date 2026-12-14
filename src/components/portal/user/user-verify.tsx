"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BadgeCheck, ShieldX, FileQuestion, Search, ShieldCheck, Clock, ServerCog, Globe, ListTree } from "lucide-react";
import { apiGet } from "@/lib/client";
import { CopyableCode, PageHeader, StatusBadge, fmtDate } from "@/components/portal/shared";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { VerifyResult } from "@/lib/verify";
import { sealLevelLabel } from "@/lib/seal-shared";
import { FileFingerprintCheck, SealCoverage, SealIntegrityFailed } from "@/components/verify/seal-details";
import { CertificateCheck } from "@/components/verify/certificate-check";

import { useI18n } from "@/lib/i18n";
/** ?code=DOC-XXXX (the signer's "Verify the seal" link) prefills and runs the check. */
function codeFromUrl(): string {
  if (typeof window === "undefined") return "";
  return (new URLSearchParams(window.location.search).get("code") ?? "").trim().toUpperCase().slice(0, 64);
}

export function UserVerify() {
  const { tr } = useI18n();
  const [code, setCode] = useState(codeFromUrl);
  const [submitted, setSubmitted] = useState(codeFromUrl);

  const { data, isFetching, error, refetch } = useQuery({
    queryKey: ["workspace", "verify", submitted],
    queryFn: () => apiGet<VerifyResult>(`/api/workspace/verify?code=${encodeURIComponent(submitted)}`),
    enabled: !!submitted,
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!code.trim()) return;
    setSubmitted(code.trim().toUpperCase());
    refetch();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={tr("Verify a document")}
        description={tr("Enter a verification code from a certificate of completion. Results state exactly what the evidence shows - nothing more.")}
      />

      <div className="mx-auto w-full max-w-2xl space-y-6">
        <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row sm:items-end" noValidate>
          <div className="flex-1 space-y-1.5">
            <Label htmlFor="verify-code">{tr("Verification code")}</Label>
            <Input
              id="verify-code" value={code} onChange={(e) => setCode(e.target.value)}
              placeholder="DOC-XXXXXXXX" className="h-12 font-mono text-base uppercase"
              aria-describedby="verify-hint"
            />
            <p id="verify-hint" className="text-xs text-muted-foreground">{tr("Printed on every certificate and confirmation email.")}</p>
          </div>
          <Button type="submit" className="h-12 px-6" disabled={!code.trim() || isFetching}>
            {isFetching ? "Checking…" : <><Search className="h-4 w-4" aria-hidden />{" "}{tr("Verify")}</>}
          </Button>
        </form>

        <div className="rounded-lg border border-dashed p-3"><CertificateCheck /></div>

        {error && (
          <Card className="border-destructive/40">
            <CardContent className="flex items-start gap-3 p-5">
              <ShieldX className="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden />
              <div>
                <p className="text-sm font-semibold text-destructive">{tr("Lookup failed")}</p>
                <p className="text-sm text-muted-foreground">{(error as Error).message}</p>
              </div>
            </CardContent>
          </Card>
        )}

        {data && (
          <>
            {/* VERIFIED */}
            {data.result === "VERIFIED" && (
              <Card className="border-success/40">
                <CardContent className="space-y-4 p-6">
                  <div className="flex items-center gap-3">
                    <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-success-soft">
                      <BadgeCheck className="h-6 w-6 text-success" aria-hidden />
                    </span>
                    <div>
                      <p className="text-base font-semibold text-success">{tr("Signature verified")}</p>
                      <p className="text-xs text-muted-foreground">{tr("Seal recomputed from the evidence records -")}{" "}{data.code}</p>
                    </div>
                  </div>
                  <dl className="space-y-2 text-sm">
                    <div className="flex justify-between gap-4"><dt className="text-muted-foreground">{tr("Document")}</dt><dd className="text-right font-medium">{data.envelope.title}</dd></div>
                    <div className="flex justify-between gap-4"><dt className="text-muted-foreground">{tr("Workspace")}</dt><dd>{data.envelope.tenantName}</dd></div>
                    <div className="flex justify-between gap-4"><dt className="text-muted-foreground">{tr("Sealed")}</dt><dd>{fmtDate(data.envelope.sealedAt, true)}</dd></div>
                    <div className="flex justify-between gap-4"><dt className="text-muted-foreground">{tr("Seal level")}</dt><dd className="text-right">{sealLevelLabel(data.envelope.conformance)}</dd></div>
                    {data.envelope.signedPdf?.level && (
                      <div className="flex justify-between gap-4">
                        <dt className="text-muted-foreground">{tr("Signed PDF")}</dt>
                        <dd className="text-right">{data.envelope.signedPdf.level.replace("-", " ")}{data.envelope.signedPdf.signer ? ` · ${data.envelope.signedPdf.signer.split(" (")[0]}` : ""}</dd>
                      </div>
                    )}
                    {data.envelope.verifiedSenderDomain && (
                      <div className="flex justify-between gap-4">
                        <dt className="text-muted-foreground">{tr("Sender domain")}</dt>
                        <dd className="flex items-center gap-1.5 font-medium text-primary-deep">
                          <Globe className="h-3.5 w-3.5" aria-hidden /> {data.envelope.verifiedSenderDomain}{" "}{tr("(DNS TXT verified)")}</dd>
                      </div>
                    )}
                    <div className="flex flex-wrap justify-between gap-2">
                      <dt className="text-muted-foreground">{tr("Seal digest")}</dt>
                      <dd><CopyableCode value={data.envelope.sha256} max={26} /></dd>
                    </div>
                    {data.envelope.seal.documentSha256 && data.envelope.seal.documentSha256 !== data.envelope.sha256 && (
                      <div className="flex flex-wrap justify-between gap-2">
                        <dt className="text-muted-foreground">{tr("Signed file SHA-256")}</dt>
                        <dd><CopyableCode value={data.envelope.seal.documentSha256} max={26} /></dd>
                      </div>
                    )}
                  </dl>
                  <SealCoverage seal={data.envelope.seal} />
                  {data.envelope.seal.documentSha256 && <FileFingerprintCheck documentSha256={data.envelope.seal.documentSha256} signedPdfSha256={data.envelope.signedPdf?.sha256} earlierSignedPdfs={data.envelope.signedPdf?.earlier} certificateSha256={data.envelope.certificateSha256} />}
                  <div>
                    <p className="mb-2 text-sm font-medium">{tr("Signers")}</p>
                    <ul className="space-y-1.5">
                      {data.envelope.signers.map((s) => (
                        <li key={s.id} className="flex items-center justify-between gap-3 rounded-lg bg-muted/60 p-3 text-sm">
                          <span className="min-w-0 truncate">{s.name} <span className="text-xs text-muted-foreground">{s.email}</span></span>
                          <span className="shrink-0 text-xs text-success">{tr("signed")}{" "}{fmtDate(s.signedAt)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <p className="flex items-start gap-2 rounded-lg bg-success-soft/50 p-3 text-xs text-muted-foreground">
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />{tr("Every claim above comes from the envelope's sealed evidence records, checked against the seal digest when you ran this check. It does not certify the document's legal meaning.")}</p>
                </CardContent>
              </Card>
            )}

            {/* INTEGRITY_FAILED — sealed, but the records changed since */}
            {data.result === "INTEGRITY_FAILED" && (
              <SealIntegrityFailed
                seal={data.envelope.seal} title={data.envelope.title}
                tenantName={data.envelope.tenantName} sealedAt={data.envelope.sealedAt}
              />
            )}

            {/* VERIFIED_ATTESTED — sealed on a self-hosted instance */}
            {data.result === "VERIFIED_ATTESTED" && (
              <Card className="border-primary/40">
                <CardContent className="space-y-4 p-6">
                  <div className="flex items-center gap-3">
                    <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary-soft">
                      <ServerCog className="h-6 w-6 text-primary" aria-hidden />
                    </span>
                    <div>
                      <p className="text-base font-semibold text-primary-deep">{tr("Verified - attested by a self-hosted instance")}</p>
                      <p className="text-xs text-muted-foreground">{tr("Sealed outside this platform -")}{" "}{data.code}</p>
                    </div>
                  </div>
                  <dl className="space-y-2 text-sm">
                    <div className="flex justify-between gap-4"><dt className="text-muted-foreground">{tr("Instance")}</dt><dd className="font-medium">{data.attestation.instance.label}</dd></div>
                    <div className="flex justify-between gap-4"><dt className="text-muted-foreground">{tr("Instance key first seen")}</dt><dd>{fmtDate(data.attestation.instance.firstSeenAt, true)}</dd></div>
                    <div className="flex justify-between gap-4"><dt className="text-muted-foreground">{tr("Sealed")}</dt><dd>{fmtDate(data.attestation.sealedAt, true)}</dd></div>
                    <div className="flex justify-between gap-4"><dt className="text-muted-foreground">{tr("Conformance")}</dt><dd>PAdES {data.attestation.conformance ?? "-"}</dd></div>
                    <div className="flex justify-between gap-4"><dt className="text-muted-foreground">{tr("Signers on record")}</dt><dd>{data.attestation.signerCount}</dd></div>
                    {data.attestation.transparency?.chainSeq != null && (
                      <div className="flex justify-between gap-4">
                        <dt className="text-muted-foreground">{tr("Transparency registry")}</dt>
                        <dd className="flex items-center gap-1.5 font-medium text-primary-deep">
                          <ListTree className="h-3.5 w-3.5" aria-hidden />{" "}{tr("Entry #")}{data.attestation.transparency.chainSeq}{" "}{tr("in the public append-only log")}</dd>
                      </div>
                    )}
                    {data.attestation.verifiedDomain && (
                      <div className="flex justify-between gap-4">
                        <dt className="text-muted-foreground">{tr("Sender domain")}</dt>
                        <dd className="flex items-center gap-1.5 font-medium text-primary-deep">
                          <Globe className="h-3.5 w-3.5" aria-hidden /> {data.attestation.verifiedDomain}{" "}{tr("(DNS TXT verified)")}</dd>
                      </div>
                    )}
                    <div className="flex flex-wrap justify-between gap-2">
                      <dt className="text-muted-foreground">{tr("SHA-256 digest (as attested)")}</dt>
                      <dd><CopyableCode value={data.attestation.sha256} max={26} /></dd>
                    </div>
                  </dl>
                  <p className="flex items-start gap-2 rounded-lg bg-muted/60 p-3 text-xs text-muted-foreground">
                    <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />{tr("The document was sealed on the customer's own infrastructure; this platform holds only the minimal signed fingerprint it pushed (code, digest, seal date - no personal data). Ask the sender for the evidence pack to inspect the document itself.")}{data.attestation.transparency?.chainSeq != null && (
                      <>
                        {" "}{tr("The fingerprint is witnessed in the public append-only log — inclusion proof at")}{" "}
                        <span className="font-mono">{data.attestation.transparency.proof}</span>.
                      </>
                    )}
                  </p>
                </CardContent>
              </Card>
            )}

            {/* NOT SEALED */}
            {data.result === "NOT_SEALED" && (
              <Card className="border-warning/40">
                <CardContent className="flex items-start gap-3 p-6">
                  <Clock className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden />
                  <div>
                    <p className="text-sm font-semibold text-warning">{tr("Document found - not yet sealed")}</p>
                    <p className="mt-1 text-sm text-muted-foreground">
                      “{data.title}{tr("” exists but is still")}{" "}<StatusBadge status={data.status} className="mx-1" />{tr(". A verification certificate becomes available only when all parties have signed and the document is sealed.")}</p>
                  </div>
                </CardContent>
              </Card>
            )}

            {/* VOIDED */}
            {data.result === "VOIDED" && (
              <Card className="border-destructive/40">
                <CardContent className="flex items-start gap-3 p-6">
                  <ShieldX className="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden />
                  <div>
                    <p className="text-sm font-semibold text-destructive">{tr("This envelope was voided")}</p>
                    <p className="mt-1 text-sm text-muted-foreground">{tr("Voided")}{" "}{fmtDate(data.voidedAt)}{data.voidReason ? ` - ${data.voidReason}` : ""}{tr(". It carries no valid signature.")}</p>
                  </div>
                </CardContent>
              </Card>
            )}

            {/* NOT FOUND */}
            {data.result === "NOT_FOUND" && (
              <Card>
                <CardContent className="flex items-start gap-3 p-6">
                  <FileQuestion className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
                  <div>
                    <p className="text-sm font-semibold">{tr("No envelope with this code")}</p>
                    <p className="mt-1 text-sm text-muted-foreground">{tr("We could not find")}{" "}<span className="font-mono">{data.code}</span>{tr(". Check the code and try again - an unknown code is reported as unknown, never as “unsigned”.")}</p>
                  </div>
                </CardContent>
              </Card>
            )}
          </>
        )}

        <div className={cn("rounded-xl border bg-card p-4 text-xs text-muted-foreground")}>
          <p className="mb-1 font-medium text-foreground">{tr("Try these demo codes")}</p>
          <ul className="space-y-1">
            <li><button type="button" className="font-mono text-primary hover:underline" onClick={() => { setCode(""); setSubmitted(""); }}>{tr("Enter any sealed document's code from Documents →")}</button></li>
            <li>{tr("Open")}{" "}<strong>{tr("Documents")}</strong>{tr(", copy a completed envelope's code (green status) and paste it here.")}</li>
            <li>{tr("An unknown code such as")}{" "}<span className="font-mono">DOC-DOESNOTEXIST</span>{" "}{tr("shows the honest “not found” state.")}</li>
          </ul>
        </div>
      </div>
    </div>
  );
}
