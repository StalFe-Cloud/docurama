import type { Metadata } from "next";
import Link from "next/link";
import { BadgeCheck, ChevronLeft, Clock, FileCheck2, FileText, Hourglass, ShieldCheck, Trash2 } from "lucide-react";
import { db } from "@/lib/db";
import { DAY_MS } from "@/lib/retention";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { BrandLogo } from "@/components/brand/logo";
import { MarketingHomeLink } from "@/components/brand/home-link";
import { rich } from "@/components/i18n/rich";
import { asLocale, longDate, trFor, trPlural } from "@/lib/locale";
import { requestLocale } from "@/lib/locale-server";
import { portalReturnFor } from "@/lib/portal-return";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Your signed files · Docurama",
  description: "Download the signed document and its signature certificate.",
  robots: { index: false, follow: false }, // personal links
};


/**
 * /d/{token}: where a completion email's link lands. Both files of the
 * envelope (the signed document and the signature certificate) with the date
 * they are deleted from Docurama; after that, why they are gone and how the
 * signatures stay verifiable. The token is the recipient's own link.
 */
export default async function DownloadPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const recipient = token && token.length <= 256 ? await db.recipient.findUnique({
    where: { accessToken: token },
    select: {
      name: true, locale: true,
      envelope: { select: {
        locale: true, title: true, publicCode: true, status: true, completedAt: true, documentId: true, contractText: true,
        filesDeleteAt: true, filesDeletedAt: true, anonymisedAt: true, certificateKey: true,
        tenantId: true, tenant: { select: { name: true, status: true } },
      } },
    },
  }) : null;
  const e = recipient?.envelope;
  // The recipient's language (their switch on the signing page), else the document's.
  const locale = recipient ? asLocale(recipient.locale ?? recipient.envelope.locale) : await requestLocale();
  const tr = trFor(locale);
  const day = (d: Date) => longDate(locale, d);
  const verifyHref = e ? `/verify?code=${encodeURIComponent(e.publicCode)}` : "/verify";
  const fileHref = (kind: "document" | "certificate") => `/api/sign/${encodeURIComponent(token)}/files/${kind}`;
  const now = Date.now();
  const daysLeft = e?.filesDeleteAt ? Math.max(0, Math.ceil((e.filesDeleteAt.getTime() - now) / DAY_MS)) : null;
  const legacy = e?.certificateKey === "EMBEDDED";
  // Signed in (self-signing, or a member's own copy): the way back to the portal.
  const back = e ? await portalReturnFor(e.tenantId, e.publicCode) : null;

  return (
    <main className="min-h-screen bg-muted/40 px-4 py-8 sm:py-14">
      <div className="mx-auto max-w-xl space-y-6">
        <div className="flex justify-center"><MarketingHomeLink newTab><BrandLogo /></MarketingHomeLink></div>
        {back && (
          <Link href={back.href} data-testid="portal-return"
            className="inline-flex min-h-11 items-center gap-1 rounded-md text-sm font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring">
            <ChevronLeft className="h-4 w-4" aria-hidden />
            {back.kind === "documents" ? tr("Back to your documents") : tr("Back to your workspace")}
          </Link>
        )}
        <Card>
          <CardContent className="space-y-5 p-6 sm:p-8">
            {!e || e.tenant.status === "SUSPENDED" ? (
              <div className="space-y-2 text-center" data-testid="download-invalid">
                <h1 className="text-xl font-semibold">{tr("This link is not valid")}</h1>
                <p className="text-sm text-muted-foreground">{tr("Check the link in your email. To check a document you hold, use the verification portal.")}</p>
                <Button asChild variant="outline" size="sm"><Link href="/verify">{tr("Open the verification portal")}</Link></Button>
              </div>
            ) : e.status !== "COMPLETED" ? (
              <div className="space-y-2 text-center" data-testid="download-pending">
                <Hourglass className="mx-auto h-9 w-9 text-amber-500" aria-hidden />
                <h1 className="text-xl font-semibold">{tr("Not signed by everyone yet")}</h1>
                <p className="text-sm text-muted-foreground">
                  {rich(tr("The files of {title} exist once every party has signed."), { title: <span className="font-medium text-foreground">{e.title}</span> })}
                </p>
                {["SENT", "PARTIALLY_SIGNED"].includes(e.status) && (
                  <Button asChild size="sm"><Link href={`/sign/${encodeURIComponent(token)}`}>{tr("Open the document")}</Link></Button>
                )}
              </div>
            ) : e.filesDeletedAt ? (
              <div className="space-y-3" data-testid="download-deleted">
                <Trash2 className="h-9 w-9 text-muted-foreground" aria-hidden />
                <h1 className="text-xl font-semibold">{tr("The files were deleted on {date}", { date: day(e.filesDeletedAt) })}</h1>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  {e.anonymisedAt ? `${tr("This document's record was later anonymised.")} ` : ""}
                  {tr("{tenant} keeps signed files on Docurama only for a limited time, then deletes them. Every party received the signed document and its signature certificate as attachments to the completion email: keep that email.", { tenant: e.tenant.name })}
                </p>
                <p className="flex items-start gap-2 rounded-lg bg-muted/60 p-3 text-sm">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-hidden />
                  <span>{rich(tr("The signatures stay verifiable: anyone can check code {code}, and compare a copy of either file with the fingerprints recorded at sealing."),
                    { code: <span className="font-mono">{e.publicCode}</span> })}</span>
                </p>
                <Button asChild size="sm"><Link href={verifyHref}><BadgeCheck className="h-4 w-4" aria-hidden /> {tr("Verify a copy")}</Link></Button>
              </div>
            ) : !e.documentId && !e.contractText ? (
              <div className="space-y-3" data-testid="download-none">
                <h1 className="text-xl font-semibold">{e.title}</h1>
                <p className="text-sm text-muted-foreground">{rich(tr("This document was completed and sealed, but has no PDF to download. Verify it with code {code}."), { code: <span className="font-mono">{e.publicCode}</span> })}</p>
                <Button asChild size="sm"><Link href={verifyHref}>{tr("Verify the seal")}</Link></Button>
              </div>
            ) : (
              <div className="space-y-5" data-testid="download-ready">
                <div className="space-y-1">
                  <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-emerald-700">
                    <FileCheck2 className="h-3.5 w-3.5" aria-hidden /> {e.completedAt ? tr("Signed by everyone on {date}", { date: day(e.completedAt) }) : tr("Signed by everyone")}
                  </p>
                  <h1 className="text-xl font-semibold leading-snug">{e.title}</h1>
                  <p className="text-sm text-muted-foreground">{rich(tr("From {tenant} · code {code}"), { tenant: e.tenant.name, code: <span className="font-mono">{e.publicCode}</span> })}</p>
                </div>
                <ul className="space-y-2.5">
                  <li className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3.5">
                    <FileText className="h-5 w-5 shrink-0 text-primary" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium">{tr("Signed document")}</p>
                      <p className="text-xs text-muted-foreground">
                        {legacy ? tr("With the signature certificate as its last page.") : tr("Every signature and value in place, digitally sealed.")}
                      </p>
                    </div>
                    <Button asChild size="sm"><a href={fileHref("document")} data-testid="download-document">{tr("Download")}</a></Button>
                  </li>
                  {!legacy && (
                    <li className="flex flex-wrap items-center gap-3 rounded-lg border bg-card p-3.5">
                      <ShieldCheck className="h-5 w-5 shrink-0 text-emerald-600" aria-hidden />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium">{tr("Signature certificate")}</p>
                        <p className="text-xs text-muted-foreground">{tr("Who signed, when and how; the full audit trail and the seal's proof.")}</p>
                      </div>
                      <Button asChild size="sm" variant="outline"><a href={fileHref("certificate")} data-testid="download-certificate">{tr("Download")}</a></Button>
                    </li>
                  )}
                </ul>
                <p className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200" data-testid="download-expiry">
                  <Clock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  {e.filesDeleteAt
                    ? <span>{rich(tr("This link works until {date} ({left}). Then the files are deleted from Docurama's servers, so keep your copies."), {
                        date: <strong>{day(e.filesDeleteAt)}</strong>,
                        left: daysLeft === 0 || daysLeft === null ? tr("less than a day left") : trPlural(locale, daysLeft, "{count} day left", "{count} days left"),
                      })}</span>
                    : <span>{tr("{tenant} keeps these files until it deletes them. Keep your own copies all the same.", { tenant: e.tenant.name })}</span>}
                </p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {tr("The certificate carries the seal's manifest and timestamp, so it proves the signatures on its own, even after the files are gone.")}{" "}
                  <Link href={verifyHref} className="font-medium text-foreground underline underline-offset-2">{tr("Verify the seal")}</Link>
                </p>
              </div>
            )}
          </CardContent>
        </Card>
        <p className="text-center text-xs text-muted-foreground">{tr("This page is personal: do not forward its link.")}</p>
      </div>
    </main>
  );
}
