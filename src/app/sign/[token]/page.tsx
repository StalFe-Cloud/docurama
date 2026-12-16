import type { Metadata } from "next";
import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { asLocale, longDate, trFor, type Locale } from "@/lib/locale";
import { requestLocale } from "@/lib/locale-server";
import { ConsentTermsError, envelopeConsentTerms } from "@/lib/consent";
import { getSessionUser } from "@/lib/auth";
import { portalReturnFor } from "@/lib/portal-return";
import { effectiveSignerAuthMethod, methodChannels } from "@/lib/signing-policy";
import { SIGN_SESSION_COOKIE, maskEmail, maskPhone, readSignerSession, sessionSatisfies } from "@/lib/signer-auth";
import { signerQuestions } from "@/lib/envelope-conversation";
import { PublicSign, type RouteView, type SignBrand, type SignPageState } from "@/components/marketing/public-sign";
import { canAct, hasActed, isActor, parseStepRules, routeProgress, ruleOf, stepNumbers, type RouteRecipient, type StepRules } from "@/lib/routing";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Sign a document · Docurama",
  description:
    "Review and electronically sign a document shared with you via Docurama. The link is unique to you - no account needed.",
  robots: { index: false, follow: false }, // signing links are private to the recipient
};

/**
 * /sign/{token} — the public signer portal.
 *
 * The token is a 32-byte secret unique to one recipient of one envelope; it
 * authenticates the signer without an account. The page resolves the full
 * signing state server-side (invalid link, envelope state, turn order) and
 * hands a serializable snapshot to the client component, which drives the
 * adopt-signature / sign / decline flow against /api/sign/{token}.
 */
export default async function SignPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;

  const recipient = await db.recipient.findUnique({
    where: { accessToken: token },
    include: {
      envelope: {
        include: {
          recipients: { orderBy: { order: "asc" } },
          tenant: { select: { name: true, status: true, esignPrefs: { select: { requireReauth: true, part11Mode: true, allowDelegation: true } } } },
          template: { select: { bodyMarkdown: true, sourceNotes: true } },
          document: { select: { filename: true, pageCount: true, sha256: true } },
          createdBy: { select: { email: true } },
        },
      },
    },
  });

  // Settings > Personalization of the sending workspace: logo, and what a signer sees after signing.
  const look = recipient
    ? await db.personalization.findUnique({ where: { tenantId: recipient.envelope.tenantId } })
    : null;
  const brand: SignBrand | null = look ? {
    logoUrl: look.logoSha256 ? `/api/branding/logo/${look.logoSha256}` : null,
    name: recipient!.envelope.tenant.name,
    completedMessage: look.completedMessage, redirectUrl: look.redirectUrl, redirectLabel: look.redirectLabel, confetti: look.confetti,
  } : null;

  // The document's language (the sender chose it), or the one this recipient switched to.
  const locale: Locale = recipient ? asLocale(recipient.locale ?? recipient.envelope.locale) : await requestLocale();
  const tr = trFor(locale);
  let state: SignPageState;
  if (!recipient) {
    state = { phase: "invalid" };
  } else {
    const env = recipient.envelope;
    // Signing order (src/lib/routing.ts): whose turn it is, and the route as the signer sees it.
    const rules = parseStepRules(env.stepRules);
    const route = routeView(env.routing, env.recipients, rules, recipient.id);
    const progress = routeProgress(env.recipients, rules);
    const approver = recipient.role === "APPROVER";

    // The attached document, when there is one — shown to signers as an
    // embedded page-by-page preview (they must see what they are signing).
    const document = env.document
      ? { filename: env.document.filename, pages: env.document.pageCount, sha256: env.document.sha256 }
      : null;

    // Past the deadline, the worker marks it EXPIRED on its next pass; nobody signs in between.
    const lapsed = !!env.signingDeadline && env.signingDeadline.getTime() <= Date.now() && ["SENT", "PARTIALLY_SIGNED"].includes(env.status);
    if (["VOIDED", "DECLINED", "EXPIRED"].includes(env.status) || lapsed) {
      const expired = lapsed || env.status === "EXPIRED";
      state = {
        phase: "terminal", status: expired ? "EXPIRED" : env.status,
        title: env.title, code: env.publicCode,
        voidReason: expired && env.signingDeadline
          ? tr("the signing deadline passed on {date}. Contact the sender if you still need to sign: they can send it again.", { date: longDate(locale, env.signingDeadline) })
          : env.voidReason ?? null,
      };
    } else if (recipient.role === "CC" && env.status === "COMPLETED") {
      // Everyone has acted: a copy recipient gets what any late visitor gets, plus their files.
      state = {
        phase: "completed", title: env.title, code: env.publicCode,
        tenantName: env.tenant.name, hasDocument: !!env.document || !!env.contractText,
      };
    } else if (recipient.role === "CC" && recipient.invitedAt && ["SENT", "PARTIALLY_SIGNED"].includes(env.status)
      && env.tenant.status !== "SUSPENDED") {
      // A copy recipient whose view step was reached (invitedAt is that marker,
      // src/lib/route-send.ts): read-only. Never the fields or anyone's entries.
      state = {
        phase: "ccview", title: env.title, code: env.publicCode,
        tenantName: env.tenant.name, recipientName: recipient.name, waitingOn: progress.waitingOn,
        step: { index: progress.index, total: progress.total },
        route, document,
        bodyMarkdown: env.contractText || env.template?.bodyMarkdown || null,
      };
    } else if (recipient.role === "CC") {
      state = {
        phase: "cc", title: env.title, code: env.publicCode,
        tenantName: env.tenant.name, recipientName: recipient.name,
      };
    } else if (recipient.status === "SKIPPED") {
      const peer = env.recipients.find((r) => r.id !== recipient.id && r.step === recipient.step && hasActed(r));
      state = {
        phase: "skipped", title: env.title, code: env.publicCode, tenantName: env.tenant.name,
        recipientName: recipient.name, byName: peer?.name ?? null,
      };
    } else if (recipient.status === "SIGNED" || recipient.status === "APPROVED") {
      state = {
        phase: "signed", title: env.title, code: env.publicCode,
        tenantName: env.tenant.name, recipientName: recipient.name, approver,
        sealed: env.status === "COMPLETED",
        hasDocument: !!env.document || !!env.contractText,
        document: env.status === "COMPLETED" ? null : document,
        waitingOn: env.status === "COMPLETED" ? [] : progress.waitingOn,
      };
    } else if (env.status === "COMPLETED") {
      state = {
        phase: "completed", title: env.title, code: env.publicCode,
        tenantName: env.tenant.name,
      };
    } else if (!canAct(recipient, env.recipients, rules)) {
      state = {
        phase: "wait", title: env.title, code: env.publicCode,
        tenantName: env.tenant.name, waitingOn: progress.waitingOn,
        step: { index: progress.index, total: progress.total },
        route, approver, document,
      };
    } else if (await needsVerification(recipient.id, recipient.authMethod, env.tenant.esignPrefs)) {
      // Second factor: the link alone never reaches the signing form. An
      // account whose email matches the recipient gets a one-click path;
      // everyone else verifies with an emailed or SMS code. No signup needed.
      const me = await getSessionUser().catch(() => null);
      const accountName = me && me.email.toLowerCase() === recipient.email.toLowerCase()
        ? ([me.firstName, me.lastName].filter(Boolean).join(" ") || me.email) : null;
      state = {
        phase: "verify", title: env.title, code: env.publicCode, tenantName: env.tenant.name,
        recipientName: recipient.name, maskedEmail: maskEmail(recipient.email),
        channels: methodChannels(effectiveSignerAuthMethod(recipient.authMethod, env.tenant.esignPrefs)), accountName,
        knownPhone: recipient.phone ? maskPhone(recipient.phone) : null,
      };
    } else {
      // Anti-phishing trust signal: when the sender's email domain is
      // DNS-TXT-verified for this workspace, the signer sees it next to the
      // sender identity. The lookup is cheap (indexed) and only shown when
      // it is actually true — never a generic “trusted sender” badge.
      const senderDomain = env.createdBy?.email?.split("@")?.[1]?.toLowerCase() ?? null;
      const verifiedDomain = senderDomain
        ? await db.domain.findFirst({
            where: { tenantId: env.tenantId, domain: senderDomain, purpose: "SENDING", status: "VERIFIED" },
            select: { domain: true },
          })
        : null;
      // Adopt once, reuse everywhere: a signer signed in with the address this
      // document was sent to gets their saved signature offered (resolved again
      // server-side when they sign; the client never supplies it).
      const me = await getSessionUser().catch(() => null);
      const own = me && me.email.toLowerCase() === recipient.email.toLowerCase();
      const saved = own
        ? await db.userSignature.findFirst({ where: { userId: me.id, kind: "signature" }, orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }] })
        : null;
      let consent: { text: string; version: string; digest: string } | null = null;
      let consentError: string | null = null;
      try {
        const terms = envelopeConsentTerms(env.consentSnapshot);
        consent = { text: terms.text, version: terms.version, digest: terms.digest };
      } catch (error) {
        if (!(error instanceof ConsentTermsError)) throw error;
        consentError = error.message;
      }
      state = !consent ? {
        phase: "terminal", status: "UNAVAILABLE", title: env.title, code: env.publicCode, voidReason: consentError,
      } : {
        phase: "active",
        consent,
        signedIn: !!own,
        savedSignature: saved ? { method: saved.method === "type" ? "type" : "image", value: saved.value, font: saved.font } : null,
        title: env.title, code: env.publicCode,
        tenantName: env.tenant.name,
        message: env.message || null,
        pages: env.pages,
        signBy: env.signingDeadline ? longDate(locale, env.signingDeadline) : null,
        senderName: env.tenant.name,
        senderDomainVerified: verifiedDomain?.domain ?? null,
        recipientName: recipient.name, recipientEmail: recipient.email,
        role: approver ? "APPROVER" : "SIGNER",
        questions: await signerQuestions(db, recipient.id),
        route,
        canDelegate: !!env.tenant.esignPrefs?.allowDelegation,
        // The text as sent; the template itself may have been edited since.
        bodyMarkdown: env.contractText || env.template?.bodyMarkdown || null,
        document,
        fields: (() => {
          if (!env.fields) return [];
          try { return JSON.parse(env.fields); } catch { return []; }
        })(),
      };
    }
  }

  const portalReturn = recipient ? await portalReturnFor(recipient.envelope.tenantId, recipient.envelope.publicCode) : null;
  return <PublicSign token={token} state={state} brand={brand} locale={locale} portalReturn={portalReturn} />;
}

/** The route as a signer sees it: steps in order, each with its people and their status. */
function routeView(mode: string, recipients: (RouteRecipient & { role: string })[], rules: StepRules, meId: string): RouteView {
  const steps = stepNumbers(recipients);
  const now = routeProgress(recipients, rules).step;
  return {
    mode,
    steps: steps.map((n, i) => ({
      index: i + 1, rule: ruleOf(rules, n), current: n === now,
      people: recipients.filter((r) => isActor(r) && r.step === n)
        .map((r) => ({ name: r.name, role: r.role, status: r.status, me: r.id === meId })),
    })),
    copies: recipients.filter((r) => r.role === "CC").length,
  };
}

/** True while the recipient's method demands a second factor that this
 * browser's signing session (HttpOnly cookie) does not yet satisfy. */
async function needsVerification(recipientId: string, authMethod: string, prefs: { requireReauth: boolean; part11Mode: boolean } | null): Promise<boolean> {
  const method = effectiveSignerAuthMethod(authMethod, prefs);
  if (method === "EMAIL") return false;
  const session = await readSignerSession(recipientId, (await cookies()).get(SIGN_SESSION_COOKIE)?.value);
  return !session || !sessionSatisfies(method, session.channels);
}
