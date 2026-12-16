"use client";

/**
 * Public signer portal — the recipient-facing signing experience.
 *
 * This is the anonymous face of /sign/{token}: no account, no session, the
 * 32-byte token in the URL is the authentication. The full state machine is
 * resolved server-side (see src/app/sign/[token]/page.tsx) and arrives as a
 * serializable snapshot; this component renders each phase and drives the
 * sign / decline actions against /api/sign/{token}.
 *
 * Design goals (competitive teardown: DocuSign's 11-step Wizard vs Dropbox
 * Sign's one-pager): everything on ONE page — document, adopt-signature,
 * consent, sign — finishable in under a minute on a phone. Every state
 * change lands in the envelope event ledger server-side.
 */

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import Markdown from "react-markdown";
import {
  BadgeCheck, Ban, CalendarClock, CheckCircle2, ChevronLeft, Clock, Eye, FileSignature, FileText,
  Forward, Loader2, Lock, PenLine, ShieldCheck, ThumbsUp, Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { InputOTP, InputOTPGroup, InputOTPSlot } from "@/components/ui/input-otp";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { BrandLogo } from "@/components/brand/logo";
import { MarketingHomeLink } from "@/components/brand/home-link";
import { PortalProviders } from "@/components/portal/providers";
import { SignDocumentPreview, type SignDocument } from "@/components/marketing/sign-document-preview";
import { SignatureAdopter, SIGNATURE_FONTS, type Adoption, type SavedSignature } from "@/components/marketing/signature-adopter";
import { celebrate } from "@/components/marketing/confetti";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { checkFieldEntry, fieldLabel, fieldOptions, isEnteredField } from "@/lib/field-kinds";
import { cn } from "@/lib/utils";
import { I18nProvider, useI18n } from "@/lib/i18n";
import type { Locale } from "@/lib/locale";
import { rich } from "@/components/i18n/rich";
import type { PortalReturn } from "@/lib/portal-return";

/** Envelope statuses as words a signer reads (translated with tr). */
const STATUS_WORDS: Record<string, string> = { VOIDED: "voided", DECLINED: "declined", EXPIRED: "expired", UNAVAILABLE: "unavailable" };


/** The signing order as a signer sees it (src/app/sign/[token]/page.tsx). */
export type RouteView = {
  mode: string;
  steps: { index: number; rule: "ALL" | "ANY"; current: boolean; people: { name: string; role: string; status: string; me: boolean }[] }[];
  copies: number;
};

export type SignPageState =
  | { phase: "invalid" }
  | { phase: "terminal"; status: string; title: string; code: string; voidReason: string | null }
  | { phase: "cc"; title: string; code: string; tenantName: string; recipientName: string }
  /** A copy recipient whose view step was reached: read-only, no fields, no actions. */
  | { phase: "ccview"; title: string; code: string; tenantName: string; recipientName: string; waitingOn: string[];
      step: { index: number; total: number }; route: RouteView; document: SignDocument | null; bodyMarkdown: string | null }
  | { phase: "signed"; title: string; code: string; tenantName: string; recipientName: string; sealed: boolean; hasDocument?: boolean; document: SignDocument | null;
      approver?: boolean; waitingOn?: string[] }
  | { phase: "skipped"; title: string; code: string; tenantName: string; recipientName: string; byName: string | null }
  | { phase: "completed"; title: string; code: string; tenantName: string; hasDocument?: boolean }
  | { phase: "verify"; title: string; code: string; tenantName: string; recipientName: string;
      maskedEmail: string; channels: Array<"EMAIL" | "SMS">; accountName: string | null;
      /** The mobile the sender entered for this signer, masked ("••• 1234"); used when the field is left empty. */
      knownPhone?: string | null }
  | { phase: "wait"; title: string; code: string; tenantName: string; waitingOn: string[]; step: { index: number; total: number };
      route: RouteView; approver: boolean; document: SignDocument | null }
  | {
      phase: "active";
      /** Signed in with the address this document was sent to. */
      signedIn?: boolean;
      savedSignature?: SavedSignature | null;
      title: string; code: string; tenantName: string;
      message: string | null; pages: number; senderName: string;
      /** The signing deadline, as a date for people ("31 December 2026"). */
      signBy?: string | null;
      senderDomainVerified: string | null;
      recipientName: string; recipientEmail: string;
      /** Signers sign; approvers review, then approve or reject. */
      role: "SIGNER" | "APPROVER";
      /** This person's questions to the sender, with the answers (src/lib/envelope-conversation.ts). */
      questions?: SignerQuestion[];
      route: RouteView;
      /** The sender's workspace lets recipients forward the document to a colleague. */
      canDelegate?: boolean;
      bodyMarkdown: string | null;
      /** Consent terms frozen on this envelope; the signer acknowledges exactly these. */
      consent: { text: string; version: string; digest: string };
      document: { filename: string; pages: number; sha256: string } | null;
      fields?: Array<{
        id: string; type: string; pageNumber: number; x: number; y: number; width: number; height: number;
        recipientEmail: string; recipientName: string; label?: string; value?: string;
        options?: string[]; required?: boolean; mustTick?: boolean;
      }>;
    };

/** The sending workspace's Personalization (logo, after-signing message and button, confetti). */
export type SignBrand = {
  logoUrl: string | null; name: string;
  completedMessage: string | null; redirectUrl: string | null; redirectLabel: string | null; confetti: boolean;
};

type Reverify = { channels: Array<"EMAIL" | "SMS">; maskedEmail: string; accountName: string | null };

/** The server refused a signing action because the signer's verification
 * lapsed (sessions last 15 minutes); carries what the page needs to verify
 * again in place. */
class ReverifyError extends Error {
  constructor(message: string, readonly info: Reverify) { super(message); }
}

/**
 * The page speaks the document's language (the sender's choice), or the one
 * the recipient switched to; switching is remembered for this recipient only
 * (their emails follow it), never for whoever is signed in on this browser.
 */
export function PublicSign({ token, state, brand = null, locale = "en", portalReturn = null }: { token: string; state: SignPageState; brand?: SignBrand | null; locale?: Locale; portalReturn?: PortalReturn | null }) {
  return (
    <PortalProviders>
      <I18nProvider initialLocale={locale} persist={false}>
        <SignInner token={token} state={state} brand={brand} portalReturn={portalReturn} />
      </I18nProvider>
    </PortalProviders>
  );
}

/** EN | FR on the signing page: remembered for this recipient (their emails follow it). */
function LanguageToggle({ token }: { token: string }) {
  const { locale, setLocale } = useI18n();
  return (
    <span className="flex overflow-hidden rounded-md border" role="radiogroup" aria-label="Language">
      {(["en", "fr"] as const).map((l) => (
        <button key={l} type="button" role="radio" aria-checked={locale === l} data-testid={`sign-lang-${l}`}
          className={cn("px-2 py-1 font-medium uppercase", locale === l ? "bg-primary text-primary-foreground" : "hover:bg-muted")}
          onClick={() => {
            if (locale === l) return;
            setLocale(l);
            void fetch(`/api/sign/${encodeURIComponent(token)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "locale", locale: l }) }).catch(() => undefined);
          }}>
          {l}
        </button>
      ))}
    </span>
  );
}

function SignInner({ token, state, brand, portalReturn }: { token: string; state: SignPageState; brand: SignBrand | null; portalReturn: PortalReturn | null }) {
  const { tr, trPlural } = useI18n();
  const [phase, setPhase] = useState<SignPageState["phase"] | "delegated">(state.phase);
  const approver = state.phase === "active" && state.role === "APPROVER";
  const [approveNote, setApproveNote] = useState("");
  const [approveConfirm, setApproveConfirm] = useState(false);
  const [waitingOn, setWaitingOn] = useState<string[]>(state.phase === "signed" ? state.waitingOn ?? [] : []);
  const [delegateOpen, setDelegateOpen] = useState(false);
  const [delegate, setDelegate] = useState({ name: "", email: "", reason: "" });
  const [delegatedTo, setDelegatedTo] = useState("");
  const [name, setName] = useState(state.phase === "active" ? state.recipientName : "");
  const [font, setFont] = useState<string>("caveat");
  const saved = state.phase === "active" ? state.savedSignature ?? null : null;
  const [adoption, setAdoption] = useState<Adoption>({ method: saved ? "saved" : "type", image: null });
  const [saveSignature, setSaveSignature] = useState(false);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState<"sign" | "decline" | "approve" | "delegate" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Sealed starts from the SERVER truth: a signer revisiting their link after
  // everyone signed must see the sealed state immediately, not a stale
  // "still pending" (the local flag only flips it earlier for in-session signs).
  const [sealed, setSealed] = useState(state.phase === "signed" ? state.sealed : false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [declineReason, setDeclineReason] = useState("");
  // Set when signing or declining needs a fresh identity check: the page
  // shows the code step in place and retries, keeping everything entered.
  const [reverify, setReverify] = useState<(Reverify & { retry: "sign" | "decline" | "approve" | "delegate" }) | null>(null);
  const viewed = useRef(false);
  // Date holders are stamped with the signing day (UTC), as the server does.
  const today = new Date().toISOString().slice(0, 10);

  // Fields the sender placed for THIS signer (text, number, dropdown, radio,
  // checkbox): filled here, checked with the rules the server applies again
  // (src/lib/field-kinds.ts), and recorded in the sealed evidence.
  const myFields = state.phase === "active"
    ? (state.fields ?? []).filter((f) => isEnteredField(f) && f.recipientEmail.toLowerCase() === state.recipientEmail.toLowerCase())
    : [];
  const [fieldValues, setFieldValues] = useState<Record<string, string>>(() => Object.fromEntries(
    myFields.map((f) => [f.id, state.phase === "active" && f.type === "text" && /name|nom/i.test(f.label ?? "") ? state.recipientName : ""]),
  ));
  const setField = (id: string, value: string) => setFieldValues((prev) => ({ ...prev, [id]: value }));
  const myDates = state.phase === "active"
    ? (state.fields ?? []).filter((f) => f.type === "date" && f.recipientEmail.toLowerCase() === state.recipientEmail.toLowerCase())
    : [];

  // First open of an active link records VIEWED + DELIVERED (idempotent
  // server-side: only fires for PENDING recipients).
  useEffect(() => {
    if (viewed.current || (state.phase !== "active" && state.phase !== "verify")) return;
    viewed.current = true;
    fetch(`/api/sign/${encodeURIComponent(token)}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op: "view" }),
    }).catch(() => undefined);
  }, [state.phase, token]);

  const post = async (payload: Record<string, unknown>) => {
    const res = await fetch(`/api/sign/${encodeURIComponent(token)}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; sealed?: boolean; reverify?: Reverify } & Record<string, unknown>;
    if (!res.ok) {
      const message = body.error ?? tr("Request failed (HTTP {status})", { status: res.status });
      if (res.status === 403 && body.reverify && Array.isArray(body.reverify.channels)) throw new ReverifyError(message, body.reverify);
      throw new Error(message);
    }
    return body;
  };

  const sign = async () => {
    if (!name.trim() || name.trim().length < 2) { setError(tr("Please type your full name to sign.")); return; }
    if (!consent) { setError(tr("Please confirm you have read and agree to sign electronically.")); return; }
    for (const f of myFields) {
      const entry = checkFieldEntry(f, fieldValues[f.id]);
      if (!entry.ok) { setError(`${entry.template ? tr(entry.template, { label: fieldLabel(f, tr) }) : entry.error} ${tr("It is on page {page}.", { page: f.pageNumber })}`); return; }
    }
    if ((adoption.method === "draw" || adoption.method === "upload") && !adoption.image) {
      setError(adoption.method === "draw" ? tr("Draw your signature, or choose Type.") : tr("Upload an image of your signature, or choose Type."));
      return;
    }
    setBusy("sign"); setError(null);
    try {
      const r = await post({
        op: "sign", name: name.trim(), font,
        signature: { method: adoption.method, image: adoption.image },
        saveSignature,
        ...(state.phase === "active" ? { consent: true, consentVersion: state.consent.version, consentDigest: state.consent.digest } : {}),
        fieldValues: Object.fromEntries(myFields.map((f) => [f.id, f.type === "checkbox" ? fieldValues[f.id] === "Yes" : (fieldValues[f.id] ?? "").trim()])),
      });
      setSealed(!!r.sealed);
      setWaitingOn(Array.isArray(r.waitingOn) ? r.waitingOn.map(String) : []);
      setPhase("signed");
      if (brand?.confetti) celebrate();
    } catch (e) {
      if (e instanceof ReverifyError) { setReverify({ ...e.info, retry: "sign" }); return; }
      setError(e instanceof Error ? e.message : tr("Signing failed"));
    }
    finally { setBusy(null); }
  };

  const approve = async () => {
    if (!approveConfirm) { setError(tr("Confirm that you reviewed the document and approve it.")); return; }
    setBusy("approve"); setError(null);
    try {
      const r = await post({ op: "approve", confirm: true, note: approveNote.trim() });
      setSealed(!!r.sealed);
      setWaitingOn(Array.isArray(r.waitingOn) ? r.waitingOn.map(String) : []);
      setPhase("signed");
      if (brand?.confetti) celebrate();
    } catch (e) {
      if (e instanceof ReverifyError) { setReverify({ ...e.info, retry: "approve" }); return; }
      setError(e instanceof Error ? e.message : tr("Approval failed"));
    }
    finally { setBusy(null); }
  };

  const forward = async () => {
    setBusy("delegate"); setError(null);
    try {
      await post({ op: "delegate", name: delegate.name.trim(), email: delegate.email.trim(), reason: delegate.reason.trim() });
      setDelegateOpen(false);
      setDelegatedTo(delegate.name.trim());
      setPhase("delegated");
    } catch (e) {
      if (e instanceof ReverifyError) { setDelegateOpen(false); setReverify({ ...e.info, retry: "delegate" }); return; }
      setError(e instanceof Error ? e.message : tr("Forwarding failed"));
      setDelegateOpen(false);
    }
    finally { setBusy(null); }
  };

  const decline = async () => {
    setBusy("decline");
    try {
      await post({ op: "decline", reason: declineReason });
      setDeclineOpen(false);
      setPhase("terminal");
    } catch (e) {
      if (e instanceof ReverifyError) { setDeclineOpen(false); setReverify({ ...e.info, retry: "decline" }); return; }
      setError(e instanceof Error ? e.message : tr("Declining failed"));
    }
    finally { setBusy(null); }
  };

  const activeFont = SIGNATURE_FONTS.find((f) => f.key === (adoption.method === "saved" && saved?.font ? saved.font : font)) ?? SIGNATURE_FONTS[0];
  const previewImage = adoption.method === "saved" ? (saved?.method === "image" ? saved.value : null) : adoption.image;

  // Narrowed views for the JSX below: `phase` (local, changes after actions)
  // and `state.phase` (server snapshot) are separate — TS needs the latter
  // narrowed before field access.
  const terminalState = state.phase === "terminal" ? state : null;
  const signedState: Extract<SignPageState, { phase: "signed" }> | Extract<SignPageState, { phase: "active" }> | null =
    state.phase === "signed" || state.phase === "active" ? (state as Extract<SignPageState, { phase: "signed" }> | Extract<SignPageState, { phase: "active" }>) : null;
  const declinedTitle = state.phase === "active" ? state.title : tr("this document");
  const wasApprover = approver || (state.phase === "signed" && state.approver === true);

  return (
    <div className="flex min-h-screen flex-col bg-muted">
      {/* Header */}
      <header className="border-b bg-background">
        <div className="mx-auto flex h-16 max-w-3xl items-center justify-between gap-3 px-4 sm:px-6">
          {brand?.logoUrl
            ? <img src={brand.logoUrl} alt={brand.name} className="max-h-10 max-w-[180px] object-contain" />
            : <MarketingHomeLink newTab><BrandLogo /></MarketingHomeLink>}
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Lock className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">{tr("Secure signing")}</span>
            <span className="rounded-md bg-muted px-2 py-1 font-mono">{state.phase !== "invalid" ? state.code : "—"}</span>
            {state.phase !== "invalid" && <LanguageToggle token={token} />}
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8 sm:px-6 sm:py-12">
        {/* Signed in (self-signing, or a member's own turn): the way back to the portal. */}
        {portalReturn && (
          <a href={portalReturn.href} data-testid="portal-return"
            className="mb-4 inline-flex min-h-11 items-center gap-1 rounded-md text-sm font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring">
            <ChevronLeft className="h-4 w-4" aria-hidden />
            {portalReturn.kind === "documents" ? tr("Back to your documents") : tr("Back to your workspace")}
          </a>
        )}
        {/* ── invalid link ─────────────────────────────────────────────── */}
        {phase === "invalid" && (
          <Card className="mx-auto max-w-md text-center">
            <CardContent className="space-y-3 p-8">
              <Ban className="mx-auto h-10 w-10 text-destructive" aria-hidden />
              <h1 className="text-xl font-semibold">{tr("This signing link is not valid")}</h1>
              <p className="text-sm text-muted-foreground">
                {tr("The link may have been mistyped, or the invitation was voided by the sender. Please use the exact link from your invitation email.")}
              </p>
            </CardContent>
          </Card>
        )}

        {/* ── terminal (voided / declined / expired) ────────────────────── */}
        {phase === "terminal" && terminalState && (
          <Card className="mx-auto max-w-md text-center">
            <CardContent className="space-y-3 p-8">
              <Ban className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden />
              <h1 className="text-xl font-semibold">{tr("This document is no longer available for signing")}</h1>
              <p className="text-sm text-muted-foreground">
                {tr("Status:")} <span className="font-medium text-foreground">{tr(STATUS_WORDS[terminalState.status] ?? terminalState.status.toLowerCase())}</span>
                {" · "}{terminalState.title}
                {terminalState.voidReason ? ` — ${terminalState.voidReason}` : ""}
              </p>
            </CardContent>
          </Card>
        )}
        {phase === "terminal" && !terminalState && (
          <Card className="mx-auto max-w-md text-center">
            <CardContent className="space-y-3 p-8">
              <Ban className="mx-auto h-10 w-10 text-destructive" aria-hidden />
              <h1 className="text-xl font-semibold">{approver ? tr("You rejected this document") : tr("You declined to sign")}</h1>
              <p className="text-sm text-muted-foreground">
                {rich(approver ? tr("The sender has been notified that you rejected {title}.") : tr("The sender has been notified that you declined {title}."),
                  { title: <span className="font-medium text-foreground">{declinedTitle}</span> })}
              </p>
            </CardContent>
          </Card>
        )}

        {/* ── cc recipient ─────────────────────────────────────────────── */}
        {state.phase === "cc" && (
          <Card className="mx-auto max-w-md text-center">
            <CardContent className="space-y-3 p-8">
              <Users className="mx-auto h-10 w-10 text-primary" aria-hidden />
              <h1 className="text-xl font-semibold">{tr("You receive a copy of this document")}</h1>
              <p className="text-sm text-muted-foreground">
                {rich(tr("{name}, you are in copy of {title} sent by {tenant}. You will get the completed document once everyone has signed."),
                  { name: state.recipientName, title: <span className="font-medium text-foreground">{state.title}</span>, tenant: state.tenantName })}
              </p>
            </CardContent>
          </Card>
        )}

        {/* ── cc recipient, view step reached: read-only ─────────────────── */}
        {state.phase === "ccview" && (
          <div className="space-y-6" data-testid="cc-view">
            <Card className="mx-auto max-w-md text-center">
              <CardContent className="space-y-3 p-8">
                <Eye className="mx-auto h-10 w-10 text-primary" aria-hidden />
                <h1 className="text-xl font-semibold">{tr("View only: no action needed")}</h1>
                <p className="text-sm font-medium" data-testid="wait-progress">
                  {tr("Step {index} of {total}", { index: state.step.index, total: state.step.total })}
                  {state.waitingOn.length > 0 && <> · {tr("waiting on {names}", { names: state.waitingOn.join(", ") })}</>}
                </p>
                <p className="text-sm text-muted-foreground">
                  {rich(tr("{name}, you are in copy of {title} sent by {tenant}. You can read it while it is being signed; there is nothing for you to sign or approve."),
                    { name: state.recipientName, title: <span className="font-medium text-foreground">{state.title}</span>, tenant: state.tenantName })}
                  {" "}
                  {tr("You will receive the signed files once everyone has signed.")}
                </p>
                <div className="text-left"><RouteRail route={state.route} /></div>
              </CardContent>
            </Card>
            {state.document && state.document.pages > 0 && (
              <SignDocumentPreview token={token} document={state.document} />
            )}
            {state.bodyMarkdown && (
              <Card>
                <CardContent className="p-6 sm:p-8">
                  <p className="mb-3 text-xs font-semibold text-muted-foreground">{tr("Document text")}</p>
                  <div className="max-h-96 space-y-3 overflow-y-auto rounded-lg border bg-muted/20 p-5 text-sm leading-relaxed">
                    <Markdown>{state.bodyMarkdown}</Markdown>
                  </div>
                </CardContent>
              </Card>
            )}
          </div>
        )}

        {/* ── "any one of" step completed by someone else ───────────────── */}
        {state.phase === "skipped" && (
          <Card className="mx-auto max-w-md text-center" data-testid="skipped">
            <CardContent className="space-y-3 p-8">
              <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-600" aria-hidden />
              <h1 className="text-xl font-semibold">{tr("Nothing more is needed from you")}</h1>
              <p className="text-sm text-muted-foreground">
                {rich(tr("{name} completed the step you shared on {title}, so you do not need to act. You can close this page."),
                  { name: state.byName ?? tr("Another person"), title: <span className="font-medium text-foreground">{state.title}</span> })}
              </p>
            </CardContent>
          </Card>
        )}

        {/* ── forwarded to a colleague ─────────────────────────────────── */}
        {phase === "delegated" && (
          <Card className="mx-auto max-w-md text-center" data-testid="delegated">
            <CardContent className="space-y-3 p-8">
              <Forward className="mx-auto h-10 w-10 text-primary" aria-hidden />
              <h1 className="text-xl font-semibold">{tr("Forwarded to {name}", { name: delegatedTo })}</h1>
              <p className="text-sm text-muted-foreground">
                {tr("They have been sent their own private link and the sender has been told. Your link no longer works.")}
              </p>
            </CardContent>
          </Card>
        )}

        {/* ── already signed ───────────────────────────────────────────── */}
        {phase === "signed" && signedState && (
          <div className="space-y-6">
          <Card className="mx-auto max-w-lg text-center">
            <CardContent className="space-y-4 p-8">
              <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500/10">
                <CheckCircle2 className="h-8 w-8 text-emerald-600" aria-hidden />
              </span>
              <h1 className="text-2xl font-semibold">{wasApprover ? tr("Document approved") : tr("Document signed")}</h1>
              <p className="text-sm text-muted-foreground">
                {rich(wasApprover ? tr("{name} approved {title}.") : tr("{name} signed {title}."),
                  { name: signedState.recipientName, title: <span className="font-medium text-foreground">{signedState.title}</span> })}
                {" "}
                {sealed
                  ? tr("Everyone has acted — the envelope is sealed and verifiable.")
                  : waitingOn.length
                    ? rich(tr("Next: {names}. You will receive the completed document once everyone has signed."),
                      { names: <span className="font-medium text-foreground" data-testid="next-up">{waitingOn.join(", ")}</span> })
                    : tr("Other signers are still pending; you will receive the completed document once everyone has signed.")}
              </p>
              {brand?.completedMessage && (
                <p className="whitespace-pre-line rounded-lg bg-muted/60 p-3 text-sm" data-testid="completed-message">{brand.completedMessage}</p>
              )}
              {brand?.redirectUrl && (
                <Button asChild className="h-11">
                  <a href={brand.redirectUrl} rel="noopener noreferrer" data-testid="completed-redirect">{brand.redirectLabel || tr("Continue to {name}", { name: brand.name })}</a>
                </Button>
              )}
              {sealed && (
                <div className="rounded-lg border bg-card p-4 text-left">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    <ShieldCheck className="h-4 w-4 text-emerald-600" aria-hidden /> {tr("Envelope sealed")}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {rich(tr("Verification code {code}: anyone can confirm the seal on the public portal, no account needed."),
                      { code: <span className="font-mono text-foreground">{signedState.code}</span> })}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" asChild>
                      {/* Link, not a plain anchor: client-side navigation keeps the
                          transition instant (no full reload) on the success screen. */}
                      <Link href={`/verify?code=${encodeURIComponent(signedState.code)}`}>
                        <BadgeCheck className="h-4 w-4" aria-hidden /> {tr("Verify the seal")}
                      </Link>
                    </Button>
                    {(state.phase === "active" ? !!state.document || !!state.bodyMarkdown : state.phase === "signed" && state.hasDocument === true) && (
                    <Button size="sm" variant="outline" asChild>
                      <a href={`/d/${encodeURIComponent(token)}`} data-testid="download-signed-pdf">
                        <FileText className="h-4 w-4" aria-hidden /> {tr("Your signed files")}
                      </a>
                    </Button>
                    )}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>
          {state.phase === "signed" && state.document && state.document.pages > 0 && (
            <SignDocumentPreview token={token} document={state.document} />
          )}
          </div>
        )}

        {/* ── completed by everyone (late visitor) ──────────────────────── */}
        {state.phase === "completed" && (
          <Card className="mx-auto max-w-md text-center">
            <CardContent className="space-y-3 p-8">
              <CheckCircle2 className="mx-auto h-10 w-10 text-emerald-600" aria-hidden />
              <h1 className="text-xl font-semibold">{tr("This document is fully signed")}</h1>
              <p className="text-sm text-muted-foreground">
                {rich(tr("{title} was completed and sealed. Verify it with code {code}."),
                  { title: <span className="font-medium text-foreground">{state.title}</span>, code: <span className="font-mono">{state.code}</span> })}
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                <Button size="sm" variant="outline" asChild>
                  <Link href={`/verify?code=${encodeURIComponent(state.code)}`}>{tr("Open the verification portal")}</Link>
                </Button>
                {state.hasDocument && (
                  <Button size="sm" variant="outline" asChild>
                    <a href={`/d/${encodeURIComponent(token)}`} data-testid="download-signed-pdf">
                      <FileText className="h-4 w-4" aria-hidden /> {tr("The signed files")}
                    </a>
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        )}

        {/* ── identity verification (one-time code / account match) ────── */}
        {state.phase === "verify" && <VerifyGate state={state} post={post} />}

        {/* ── waiting for earlier signer ───────────────────────────────── */}
        {state.phase === "wait" && (
          <div className="space-y-6">
            <Card className="mx-auto max-w-md text-center">
              <CardContent className="space-y-3 p-8">
                <Clock className="mx-auto h-10 w-10 text-amber-500" aria-hidden />
                <h1 className="text-xl font-semibold">{state.approver ? tr("It is not your turn to approve yet") : tr("It is not your turn to sign yet")}</h1>
                <p className="text-sm font-medium" data-testid="wait-progress">
                  {tr("Step {index} of {total}", { index: state.step.index, total: state.step.total })}
                  {state.waitingOn.length > 0 && <> · {tr("waiting on {names}", { names: state.waitingOn.join(", ") })}</>}
                </p>
                <p className="text-sm text-muted-foreground">
                  {rich(tr("You will get an email when it is your turn on {title}. This link works from then on."),
                    { title: <span className="font-medium text-foreground">{state.title}</span> })}
                </p>
                <div className="text-left"><RouteRail route={state.route} /></div>
              </CardContent>
            </Card>
            {state.document && state.document.pages > 0 && (
              <SignDocumentPreview token={token} document={state.document} />
            )}
          </div>
        )}

        {/* ── active signing experience ────────────────────────────────── */}
        {phase === "active" && state.phase === "active" && (
          <div className="space-y-6">
            {/* Document card */}
            <Card>
              <CardContent className="p-6 sm:p-8">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <p className="inline-flex items-center gap-1.5 text-xs font-medium text-primary">
                      <FileText className="h-3.5 w-3.5" aria-hidden /> {approver ? tr("Document for your approval") : tr("Document for your signature")}
                    </p>
                    <h1 className="text-2xl font-semibold tracking-tight">{state.title}</h1>
                    <p className="text-sm text-muted-foreground">
                      {rich(tr("Sent by {tenant}"), { tenant: <span className="font-medium text-foreground">{state.tenantName}</span> })}
                      {" · "}{trPlural(state.document ? state.document.pages : state.pages, "{count} page", "{count} pages")}
                    </p>
                    {state.signBy && (
                      <p className="inline-flex items-center gap-1.5 text-sm font-medium text-amber-700 dark:text-amber-400" data-testid="sign-by">
                        <CalendarClock className="h-3.5 w-3.5" aria-hidden /> {approver ? tr("Please respond by {date}", { date: state.signBy }) : tr("Please sign by {date}", { date: state.signBy })}
                      </p>
                    )}
                    {state.senderDomainVerified && (
                      <p className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-600">
                        <ShieldCheck className="h-3 w-3" aria-hidden />
                        {tr("Sender domain verified via DNS TXT: {domain}", { domain: state.senderDomainVerified })}
                      </p>
                    )}
                  </div>
                  <span className="rounded-full bg-muted px-3 py-1 font-mono text-xs">{state.code}</span>
                </div>

                {state.message && (
                  <div className="mt-4 rounded-lg border bg-muted/40 p-4">
                    <p className="text-xs font-medium text-muted-foreground">{tr("Message from the sender")}</p>
                    <p className="mt-1 text-sm">{state.message}</p>
                  </div>
                )}

                <SignerQuestions initial={state.questions ?? []} senderName={state.senderName} post={post} />

                {state.document && (
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border p-4">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{state.document.filename}</p>
                      <p className="truncate font-mono text-[11px] text-muted-foreground">SHA-256 {state.document.sha256.slice(0, 32)}…</p>
                    </div>
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-600">
                      <ShieldCheck className="h-3 w-3" aria-hidden /> {tr("Integrity verified")}
                    </span>
                  </div>
                )}

                <RouteRail route={state.route} />
              </CardContent>
            </Card>

            {/* The document itself — page-by-page preview, so the signer
                reviews the actual bytes before consenting. The metadata card
                above stays as the integrity anchor; a rendering failure never
                blocks signing (graceful degradation inside the component). */}
            {state.document && state.document.pages > 0 && (
              <SignDocumentPreview
                token={token}
                document={state.document}
                fields={state.fields}
                currentRecipientEmail={state.recipientEmail}
                signingDate={today}
                onFieldClick={(f) => {
                  // Take the signer to the input for this field, or to the name.
                  const el = document.getElementById(`field-${f.id}`) ?? document.getElementById(`field-${f.id}-0`)
                    ?? document.getElementById("sign-name-input");
                  el?.focus();
                  el?.scrollIntoView({ behavior: "smooth", block: "center" });
                }}
              />
            )}

            {/* Contract text (template-sent envelopes) */}
            {state.bodyMarkdown && (
              <Card>
                <CardContent className="p-6 sm:p-8">
                  <p className="mb-3 text-xs font-semibold text-muted-foreground">{tr("Document text")}</p>
                  <div className="max-h-96 space-y-3 overflow-y-auto rounded-lg border bg-muted/20 p-5 text-sm leading-relaxed">
                    <Markdown>{state.bodyMarkdown}</Markdown>
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Approvers: review, then approve or reject (no signature). */}
            {approver ? (
              <Card data-testid="approval-card">
                <CardContent className="space-y-5 p-6 sm:p-8">
                  <p className="inline-flex items-center gap-1.5 text-xs font-medium text-primary">
                    <ThumbsUp className="h-3.5 w-3.5" aria-hidden /> {tr("Your approval")}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {tr("{tenant} asks you to review this document. You approve or reject it; you do not sign it. Your decision, with the time and how you were verified, is recorded in the sealed evidence.", { tenant: state.tenantName })}
                  </p>
                  <div className="space-y-2">
                    <Label htmlFor="approve-note">{tr("Note for the sender (optional)")}</Label>
                    <Input id="approve-note" value={approveNote} maxLength={500} onChange={(e) => setApproveNote(e.target.value)}
                      placeholder={tr("e.g. Checked against the budget")} />
                  </div>
                  <div className="flex items-start gap-3 rounded-lg border bg-muted/30 p-4">
                    <Checkbox id="approve-confirm" data-testid="approve-confirm" checked={approveConfirm}
                      onCheckedChange={(v) => setApproveConfirm(v === true)} className="mt-0.5" />
                    <Label htmlFor="approve-confirm" className="cursor-pointer text-sm font-normal leading-relaxed text-muted-foreground">
                      {tr("I, {name}, have reviewed “{title}” and approve it.", { name: state.recipientName, title: state.title })}
                    </Label>
                  </div>
                  {reverify && (
                    <VerifyGate
                      inline
                      state={{
                        phase: "verify", title: state.title, code: state.code, tenantName: state.tenantName,
                        recipientName: state.recipientName, maskedEmail: reverify.maskedEmail,
                        channels: reverify.channels, accountName: reverify.accountName,
                      }}
                      post={post}
                      submitLabel={reverify.retry === "approve" ? tr("Verify and approve") : tr("Verify and continue")}
                      onVerified={() => {
                        const retry = reverify.retry;
                        setReverify(null);
                        if (retry === "approve") void approve(); else if (retry === "delegate") setDelegateOpen(true); else setDeclineOpen(true);
                      }}
                    />
                  )}
                  {error && (
                    <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>
                  )}
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <Button data-testid="approve-submit" size="lg" onClick={approve} disabled={busy !== null || reverify !== null || !approveConfirm}>
                      {busy === "approve"
                        ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {tr("Approving…")}</>
                        : <><ThumbsUp className="h-4 w-4" aria-hidden /> {tr("Approve")}</>}
                    </Button>
                    <div className="flex flex-wrap gap-1">
                      {state.canDelegate && (
                        <Button data-testid="delegate-button" variant="ghost" size="sm" onClick={() => setDelegateOpen(true)} disabled={busy !== null}>
                          <Forward className="h-4 w-4" aria-hidden /> {tr("Forward to someone else")}
                        </Button>
                      )}
                      <Button data-testid="decline-button" variant="ghost" size="sm" className="text-destructive"
                        onClick={() => setDeclineOpen(true)} disabled={busy !== null}>
                        {tr("Reject")}
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            ) : (
            <Card>
              <CardContent className="space-y-5 p-6 sm:p-8">
                <p className="inline-flex items-center gap-1.5 text-xs font-medium text-primary">
                  <PenLine className="h-3.5 w-3.5" aria-hidden /> {tr("Adopt your signature")}
                </p>

                <div className="space-y-2">
                  <Label htmlFor="sign-name-input">{tr("Your full name")}</Label>
                  <Input
                    id="sign-name-input" autoComplete="name" value={name}
                    onChange={(e) => setName(e.target.value)} placeholder={tr("Type your full name")}
                  />
                </div>

                {(myFields.length > 0 || myDates.length > 0) && (
                  <div className="space-y-4 rounded-xl border bg-muted/20 p-4">
                    <p className="text-sm font-medium">{tr("Complete your details")}</p>
                    <p className="text-xs text-muted-foreground">
                      {tr("The sender placed these fields for you. They are recorded with your signature.")}
                    </p>
                    {myDates.map((f) => (
                      <p key={f.id} className="text-sm" data-testid="auto-date">
                        <span className="font-medium">{fieldLabel(f, tr)}</span>{" "}
                        <span className="text-xs text-muted-foreground">· {tr("page {page}", { page: f.pageNumber })}</span>
                        <span className="block text-xs text-muted-foreground">
                          {tr("Filled in automatically with the date you sign:")} <span className="font-medium text-foreground" suppressHydrationWarning>{today}</span>
                        </span>
                      </p>
                    ))}
                    {myFields.map((f) => {
                      const where = <span className="text-xs font-normal text-muted-foreground">· {tr("page {page}", { page: f.pageNumber })}{f.type !== "checkbox" && f.required === false ? ` · ${tr("optional")}` : ""}</span>;
                      if (f.type === "checkbox") {
                        return (
                          <label key={f.id} htmlFor={`field-${f.id}`} className="flex cursor-pointer items-start gap-3 text-sm">
                            <Checkbox id={`field-${f.id}`} className="mt-0.5" aria-label={fieldLabel(f, tr)} checked={fieldValues[f.id] === "Yes"}
                              onCheckedChange={(v) => setField(f.id, v === true ? "Yes" : "")} />
                            <span>{fieldLabel(f, tr)}{f.mustTick ? <span className="text-destructive"> *</span> : null} {where}</span>
                          </label>
                        );
                      }
                      if (f.type === "radio") {
                        return (
                          <fieldset key={f.id} className="space-y-2">
                            <legend className="text-sm font-medium">{fieldLabel(f, tr)} {where}</legend>
                            <RadioGroup value={fieldValues[f.id] ?? ""} onValueChange={(v) => setField(f.id, v)} aria-label={fieldLabel(f, tr)}>
                              {fieldOptions(f).map((option, i) => (
                                <label key={option} htmlFor={`field-${f.id}-${i}`} className="flex cursor-pointer items-center gap-2 text-sm">
                                  <RadioGroupItem id={`field-${f.id}-${i}`} value={option} /> {option}
                                </label>
                              ))}
                            </RadioGroup>
                          </fieldset>
                        );
                      }
                      return (
                        <div key={f.id} className="space-y-1.5">
                          <Label htmlFor={`field-${f.id}`}>{fieldLabel(f, tr)} {where}</Label>
                          {f.type === "select" ? (
                            <select
                              id={`field-${f.id}`} value={fieldValues[f.id] ?? ""} onChange={(e) => setField(f.id, e.target.value)}
                              className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              <option value="">{tr("Choose…")}</option>
                              {fieldOptions(f).map((option) => <option key={option} value={option}>{option}</option>)}
                            </select>
                          ) : (
                            <Input
                              id={`field-${f.id}`} value={fieldValues[f.id] ?? ""} onChange={(e) => setField(f.id, e.target.value)}
                              {...(f.type === "number" ? { inputMode: "decimal" as const, maxLength: 24, placeholder: tr("e.g. 1250") } : { maxLength: 200 })}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                <SignatureAdopter
                  name={name} font={font} onFont={setFont}
                  adoption={adoption} onAdoption={setAdoption}
                  saved={saved} signedIn={state.signedIn === true}
                  save={saveSignature} onSave={setSaveSignature}
                />

                {/* Live preview on the signature line */}
                <div className="rounded-xl border-2 border-dashed bg-card p-5">
                  <div className="flex items-end justify-between gap-3">
                    {previewImage
                      ? <img src={previewImage} alt={tr("Your signature")} className="h-14 max-w-[70%] object-contain object-left" />
                      : (adoption.method === "draw" || adoption.method === "upload")
                        ? <span className="text-sm text-muted-foreground">{adoption.method === "draw" ? tr("Draw above to preview") : tr("Upload above to preview")}</span>
                        : <span className={cn("min-w-0 break-all text-4xl leading-tight", activeFont.cls)}>{name.trim() || tr("Your signature")}</span>}
                    <span className="shrink-0 pb-1 text-xs text-muted-foreground">
                      {tr("Signed on the date shown in the audit record")}
                    </span>
                  </div>
                  <div className="mt-3 border-t pt-2 text-xs text-muted-foreground">
                    {state.recipientEmail} · {tr("eIDAS simple electronic signature · sealed in a PAdES-signed PDF")}
                  </div>
                </div>

                <div className="flex items-start gap-3 rounded-lg border bg-muted/30 p-4">
                  <Checkbox
                    id="consent" data-testid="consent" checked={consent}
                    onCheckedChange={(v) => setConsent(v === true)}
                    className="mt-0.5"
                  />
                  <Label htmlFor="consent" className="cursor-pointer text-sm font-normal leading-relaxed text-muted-foreground">
                    <span className="whitespace-pre-wrap" data-testid="consent-text">{state.consent.text}</span>
                  </Label>
                </div>

                {reverify && (
                  <VerifyGate
                    inline
                    state={{
                      phase: "verify", title: state.title, code: state.code, tenantName: state.tenantName,
                      recipientName: state.recipientName, maskedEmail: reverify.maskedEmail,
                      channels: reverify.channels, accountName: reverify.accountName,
                    }}
                    post={post}
                    submitLabel={reverify.retry === "sign" ? tr("Verify and sign") : tr("Verify and continue")}
                    onVerified={() => {
                      const retry = reverify.retry;
                      setReverify(null);
                      if (retry === "sign") void sign(); else if (retry === "delegate") setDelegateOpen(true); else setDeclineOpen(true);
                    }}
                  />
                )}

                {error && (
                  <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
                    {error}
                  </p>
                )}

                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <Button
                    data-testid="sign-submit" size="lg"
                    onClick={sign} disabled={busy !== null || reverify !== null || !consent || name.trim().length < 2}
                  >
                    {busy === "sign"
                      ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {tr("Signing…")}</>
                      : <><FileSignature className="h-4 w-4" aria-hidden /> {tr("Sign document")}</>}
                  </Button>
                  <div className="flex flex-wrap gap-1">
                    {state.canDelegate && (
                      <Button data-testid="delegate-button" variant="ghost" size="sm" onClick={() => setDelegateOpen(true)} disabled={busy !== null}>
                        <Forward className="h-4 w-4" aria-hidden /> {tr("Forward to someone else")}
                      </Button>
                    )}
                    <Button
                      data-testid="decline-button" variant="ghost" size="sm" className="text-destructive"
                      onClick={() => setDeclineOpen(true)} disabled={busy !== null}
                    >
                      {tr("Decline to sign")}
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
            )}

            {/* Decline dialog */}
            <Dialog open={declineOpen} onOpenChange={setDeclineOpen}>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>{approver ? tr("Reject this document?") : tr("Decline to sign this document?")}</DialogTitle>
                  <DialogDescription>
                    {approver
                      ? tr("The sender will be notified that you rejected it, and the document stops for everyone. You can add an optional reason.")
                      : tr("The sender will be notified that you declined, and the document stops for everyone. You can add an optional reason.")}
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-2">
                  <Label htmlFor="decline-reason">{tr("Reason (optional)")}</Label>
                  <Input
                    id="decline-reason" value={declineReason}
                    onChange={(e) => setDeclineReason(e.target.value)}
                    placeholder={tr("e.g. wrong-terms-need-revision")}
                  />
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setDeclineOpen(false)}>{tr("Cancel")}</Button>
                  <Button variant="destructive" data-testid="confirm-decline" onClick={decline} disabled={busy === "decline"}>
                    {busy === "decline" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                    {approver ? tr("Confirm rejection") : tr("Confirm decline")}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>

            {/* Forward (delegation, when the sender's workspace allows it) */}
            <Dialog open={delegateOpen} onOpenChange={setDelegateOpen}>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>{tr("Forward to someone else?")}</DialogTitle>
                  <DialogDescription>
                    {tr("They get their own private link and act in your place; your link stops working. The sender is told who and why.")}
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="delegate-name">{tr("Their full name")}</Label>
                    <Input id="delegate-name" value={delegate.name} maxLength={200} onChange={(e) => setDelegate((d) => ({ ...d, name: e.target.value }))} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="delegate-email">{tr("Their email")}</Label>
                    <Input id="delegate-email" type="email" value={delegate.email} maxLength={254} onChange={(e) => setDelegate((d) => ({ ...d, email: e.target.value }))} />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="delegate-reason">{tr("Why (the sender sees this)")}</Label>
                    <Input id="delegate-reason" value={delegate.reason} maxLength={500} onChange={(e) => setDelegate((d) => ({ ...d, reason: e.target.value }))}
                      placeholder={tr("e.g. My colleague signs contracts for our team")} />
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setDelegateOpen(false)}>{tr("Cancel")}</Button>
                  <Button data-testid="confirm-delegate" onClick={forward}
                    disabled={busy === "delegate" || delegate.name.trim().length < 2 || !delegate.email.includes("@") || !delegate.reason.trim()}>
                    {busy === "delegate" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Forward className="h-4 w-4" aria-hidden />}
                    {tr("Forward")}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
        )}
      </main>

      <footer className="border-t bg-background">
        <div className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-2 px-4 py-4 text-xs text-muted-foreground sm:px-6">
          <span>VOIRIA SAS · Paris, France · EU data residency</span>
          <Link href="/verify" className="inline-flex items-center gap-1 hover:text-foreground">
            <ChevronLeft className="h-3 w-3" aria-hidden /> Verify another document
          </Link>
        </div>
      </footer>
    </div>
  );
}

const PERSON_STATUS: Record<string, string> = { SIGNED: "Signed", APPROVED: "Approved", SKIPPED: "Not needed", DECLINED: "Declined" };

/** The signing order: steps in order, who is in each, and where things stand. */
export type SignerQuestion = {
  id: string; body: string; createdAt: string;
  answers: { body: string; authorName: string; createdAt: string }[];
};

/**
 * Ask the sender before signing. The question is emailed to them; their
 * answer arrives by email and appears here. The audit trail records that a
 * question was asked and answered, and the evidence pack keeps the text.
 */
function SignerQuestions({ initial, senderName, post }: {
  initial: SignerQuestion[]; senderName: string;
  post: (payload: Record<string, unknown>) => Promise<Record<string, unknown>>;
}) {
  const { tr } = useI18n();
  const [questions, setQuestions] = useState<SignerQuestion[]>(initial);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const ask = async () => {
    const question = draft.trim();
    if (!question) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await post({ op: "question", question });
      if (Array.isArray(res.questions)) setQuestions(res.questions as SignerQuestion[]);
      setDraft("");
      setOpen(false);
      setNotice({ ok: true, text: tr("Sent. {sender} gets your question by email; the answer will reach you by email and appear here.", { sender: senderName }) });
    } catch (error) {
      setNotice({ ok: false, text: error instanceof Error ? error.message : tr("The question could not be sent.") });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="mt-4 rounded-lg border p-4" aria-label={tr("Questions for the sender")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">{tr("Questions for the sender")}</p>
        {!open && (
          <Button type="button" variant="outline" size="sm" onClick={() => { setOpen(true); setNotice(null); }}>
            {tr("Ask a question")}
          </Button>
        )}
      </div>
      {questions.length === 0 && !open && (
        <p className="mt-1 text-xs text-muted-foreground">{tr("Unsure about something? Ask {sender} before you sign.", { sender: senderName })}</p>
      )}
      {questions.length > 0 && (
        <ol className="mt-3 space-y-3">
          {questions.map((q) => (
            <li key={q.id} className="space-y-1.5 text-sm">
              <p className="rounded-lg bg-muted/50 px-3 py-2"><span className="sr-only">{tr("Your question:")} </span>{q.body}</p>
              {q.answers.length === 0
                ? <p className="pl-3 text-xs text-muted-foreground">{tr("Waiting for an answer")}</p>
                : q.answers.map((a, i) => (
                    <p key={i} className="ml-6 rounded-lg border-l-2 border-primary bg-primary/5 px-3 py-2">
                      <span className="block text-xs font-medium text-muted-foreground">{a.authorName}</span>
                      {a.body}
                    </p>
                  ))}
            </li>
          ))}
        </ol>
      )}
      {open && (
        <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); void ask(); }}>
          <Label htmlFor="signer-question" className="sr-only">{tr("Your question")}</Label>
          <textarea
            id="signer-question" value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={1000} rows={3}
            placeholder={tr("For example: is the delivery date in clause 7 negotiable?")}
            className="w-full resize-y rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={busy || !draft.trim()}>{busy ? tr("Sending…") : tr("Send the question")}</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>{tr("Cancel")}</Button>
            <span className="text-xs text-muted-foreground">{draft.length}/1000</span>
          </div>
          <p className="text-xs text-muted-foreground">{tr("The audit trail records that you asked; the question and its answer are kept with the document's evidence.")}</p>
        </form>
      )}
      {notice && <p className={cn("mt-2 text-xs", notice.ok ? "text-muted-foreground" : "text-destructive")} role="status">{notice.text}</p>}
    </section>
  );
}

function RouteRail({ route }: { route: RouteView }) {
  const { tr, trPlural } = useI18n();
  const single = route.steps.length === 1;
  const heading = single
    ? (route.steps[0]?.people.length ?? 0) > 1 ? tr("Signers · everyone at the same time") : tr("Signers")
    : trPlural(route.steps.length, "Signing order · {count} step", "Signing order · {count} steps");
  return (
    <div className="mt-5" data-testid="route-rail">
      <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
        <Users className="h-3.5 w-3.5" aria-hidden /> {heading}
      </p>
      <ol className="space-y-1.5">
        {route.steps.map((s) => (
          <li key={s.index} className={cn("rounded-lg border bg-card px-3 py-2", s.current && !single && "border-primary/40")}>
            {!single && (
              <p className="mb-1 flex items-center gap-2 text-[11px] font-semibold text-muted-foreground">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary-soft text-[11px] text-primary" aria-hidden>{s.index}</span>
                {tr("Step {index}", { index: s.index })}
                {s.people.length > 1 && <span className="font-normal">· {s.rule === "ANY" ? tr("any one of them") : tr("all of them")}</span>}
              </p>
            )}
            <ul className="space-y-1">
              {s.people.map((p, i) => {
                const label = tr(PERSON_STATUS[p.status]
                  ?? (p.me && s.current ? (p.role === "APPROVER" ? "Approving now" : "Signing now") : s.current ? "Pending" : "Waiting"));
                return (
                  <li key={i} className="flex items-center justify-between gap-2 text-sm">
                    <span className="min-w-0 truncate">
                      <span className="font-medium">{p.name}</span>
                      {p.role === "APPROVER" && <span className="ml-1.5 text-xs text-muted-foreground">{tr("approver")}</span>}
                      {p.me && <span className="ml-1.5 text-xs font-medium text-primary">{tr("you")}</span>}
                    </span>
                    <span className={cn("shrink-0 text-xs font-medium",
                      p.status === "SIGNED" || p.status === "APPROVED" ? "text-emerald-600" : p.me ? "text-primary" : "text-muted-foreground")}>
                      {label}
                    </span>
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ol>
      {route.copies > 0 && (
        <p className="mt-2 text-xs text-muted-foreground">
          {trPlural(route.copies, "{count} copy recipient will receive the signed files at the end.", "{count} copy recipients will receive the signed files at the end.")}
        </p>
      )}
    </div>
  );
}

/** Second-factor gate before the signing form. The private link proves the
 * recipient received the email; this proves it is really them: a one-time
 * code (email and/or SMS, per the sender's selection) or, for account holders
 * whose email matches, a one-click verified account session. Recipients never
 * need to create an account. */
function VerifyGate({ state, post, inline = false, onVerified, submitLabel }: {
  state: Extract<SignPageState, { phase: "verify" }>;
  post: (payload: Record<string, unknown>) => Promise<Record<string, unknown>>;
  /** Shown inside the signing form when a verification lapsed. */
  inline?: boolean;
  /** Called once verified (the session cookie is set); default reloads the page. */
  onVerified?: () => void;
  /** Label of the final button (inline: what happens once verified). */
  submitLabel?: string;
}) {
  const { tr } = useI18n();
  const finalLabel = submitLabel ?? tr("Verify and continue");
  const [channel, setChannel] = useState<"EMAIL" | "SMS">(state.channels[0] ?? "EMAIL");
  const [done, setDone] = useState<Array<"EMAIL" | "SMS">>([]);
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [masked, setMasked] = useState(state.maskedEmail);
  const [cooldown, setCooldown] = useState(0);
  const [busy, setBusy] = useState<"send" | "verify" | "account" | null>(null);
  const finish = () => { if (onVerified) { setBusy(null); onVerified(); } else window.location.reload(); };
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const pick = (next: "EMAIL" | "SMS") => { setChannel(next); setSent(false); setCode(""); setError(null); setCooldown(0); };

  const send = async () => {
    setBusy("send"); setError(null);
    try {
      const result = await post({ op: "otp-request", channel, phone: channel === "SMS" ? phone.trim() : undefined });
      setSent(true); setCode("");
      if (typeof result.maskedDestination === "string") setMasked(result.maskedDestination);
      setCooldown(60);
    } catch (e) { setError(e instanceof Error ? e.message : tr("Could not send the code")); }
    finally { setBusy(null); }
  };

  const verify = async () => {
    setBusy("verify"); setError(null);
    try {
      const result = await post({ op: "otp-verify", code });
      const pending = Array.isArray(result.pending) ? result.pending as Array<"EMAIL" | "SMS"> : [];
      if (pending.length) {
        // Email + SMS: one channel verified, the other still to go.
        setDone((d) => [...d, channel]); pick(pending[0]); setBusy(null);
        return;
      }
      // The signing session is an HttpOnly cookie; a reload re-resolves the
      // server state with the full signing form (inline: the form is kept).
      finish();
    } catch (e) {
      // Empty the boxes: a full six-digit field accepts no new digits, so the
      // signer could not retype after a wrong code without deleting first.
      setCode("");
      setError(e instanceof Error ? e.message : tr("Verification failed")); setBusy(null);
    }
  };

  const verifyAccount = async () => {
    setBusy("account"); setError(null);
    try {
      await post({ op: "verify-as-account" });
      finish();
    } catch (e) { setError(e instanceof Error ? e.message : tr("Verification failed")); setBusy(null); }
  };

  const both = state.channels.length > 1;
  return (
    <Card className={inline ? "border-primary/40 text-center" : "mx-auto max-w-lg text-center"} data-testid={inline ? "reverify" : undefined}>
      <CardContent className={inline ? "space-y-4 p-5" : "space-y-5 p-8"}>
        <span className={cn("mx-auto flex items-center justify-center rounded-full bg-primary-soft", inline ? "h-10 w-10" : "h-14 w-14")}>
          <ShieldCheck className={inline ? "h-5 w-5 text-primary" : "h-7 w-7 text-primary"} aria-hidden />
        </span>
        {inline ? (
          <div className="space-y-1" role="alert">
            <h2 className="text-lg font-semibold">{tr("Verify it's you again")}</h2>
            <p className="text-sm text-muted-foreground">
              {tr("For your security, a verification lasts 15 minutes. Get a new code to finish. Everything you entered is kept.")}
            </p>
          </div>
        ) : (
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold">{tr("Verify it's you")}</h1>
            <p className="text-sm text-muted-foreground">
              {rich(tr("{name}, {tenant} requires identity verification before you sign {title}. No account is needed."), {
                name: <span className="font-medium text-foreground">{state.recipientName}</span>, tenant: state.tenantName,
                title: <span className="font-medium text-foreground">{state.title}</span>,
              })}
            </p>
          </div>
        )}

        {state.accountName && done.length === 0 && (
          <>
            <Button data-testid="account-verify" className="w-full" onClick={verifyAccount} disabled={busy !== null}>
              {busy === "account" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <BadgeCheck className="h-4 w-4" aria-hidden />}
              {tr("Continue as {name}", { name: state.accountName })}
            </Button>
            <p className="text-xs text-muted-foreground">{tr("or verify with a one-time code below")}</p>
          </>
        )}

        {both && (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">{tr("This document needs both an email code and an SMS code.")}</p>
            <div className="flex justify-center gap-2" role="radiogroup" aria-label="Verification channel">
              {(["EMAIL", "SMS"] as const).map((c) => (
                <Button key={c} type="button" size="sm" role="radio" aria-checked={channel === c}
                  variant={channel === c ? "default" : "outline"} disabled={done.includes(c) || busy !== null} onClick={() => pick(c)}>
                  {done.includes(c) && <CheckCircle2 className="h-4 w-4" aria-hidden />}
                  {c === "EMAIL" ? tr("Email code") : tr("SMS code")}
                </Button>
              ))}
            </div>
          </div>
        )}

        {channel === "SMS" && !sent && (
          <div className="space-y-2 text-left">
            <Label htmlFor="otp-phone">{tr("Mobile number (international format)")}</Label>
            <Input id="otp-phone" inputMode="tel" autoComplete="tel" placeholder={state.knownPhone ? tr("Leave empty to use {phone}", { phone: state.knownPhone }) : "+33612345678"}
              value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
        )}

        {!sent ? (
          <Button data-testid="otp-send" className="w-full" onClick={send}
            disabled={busy !== null || (channel === "SMS" && !state.knownPhone && phone.trim().length < 8)}>
            {busy === "send" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Lock className="h-4 w-4" aria-hidden />}
            {channel === "EMAIL" ? tr("Email a code to {email}", { email: state.maskedEmail }) : tr("Text me a code")}
          </Button>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {rich(tr("Code sent to {destination}"), { destination: <span className="font-medium text-foreground">{masked}</span> })}
            </p>
            <div className="flex justify-center" data-testid="otp-input">
              <InputOTP maxLength={6} value={code} onChange={setCode} aria-label="One-time code">
                <InputOTPGroup>
                  {[0, 1, 2, 3, 4, 5].map((slot) => <InputOTPSlot key={slot} index={slot} />)}
                </InputOTPGroup>
              </InputOTP>
            </div>
            <Button data-testid="otp-verify" className="w-full" onClick={verify} disabled={busy !== null || code.length < 6}>
              {busy === "verify" ? <><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {tr("Verifying…")}</> : finalLabel}
            </Button>
            <Button variant="ghost" size="sm" className="w-full" onClick={send} disabled={busy !== null || cooldown > 0}>
              {cooldown > 0 ? tr("Resend available in {seconds}s", { seconds: cooldown }) : tr("Resend code")}
            </Button>
          </div>
        )}

        {error && (
          <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {error}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
