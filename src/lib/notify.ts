/**
 * Envelope email: invitations, reminders, sender alerts and signed copies.
 *
 * Every message is rendered with the workspace's Personalization (wording,
 * logo) and written to the mail outbox in the caller's transaction, next to
 * the ledger event it announces; the worker delivers it through the
 * workspace's own SMTP when one is configured (src/lib/mail.ts).
 *
 * Language (src/lib/locale.ts): recipients get the document's language, or
 * the one they switched to on the signing page; senders get their account's.
 */
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { publicVerifyUrl } from "@/lib/app-origin";
import { parseEmailOverrides, renderEmail, type EmailKind, type EmailVars } from "@/lib/email-templates";
import { attachmentRefs } from "@/lib/mail-attachments";
import { asLocale, longDate, translate, type Locale } from "@/lib/locale";

type Client = Prisma.TransactionClient | typeof db;

export const OUTBOX_TEMPLATE: Record<EmailKind, string> = {
  invite: "SIGN_INVITE", reminder: "REMINDER", completed: "COMPLETED_NOTICE", copy: "DOCUMENT_COPY",
  cc: "COPY_NOTICE", signed: "SIGNED_NOTICE", viewed: "VIEWED_NOTICE", declined: "DECLINED_NOTICE", sent: "SENT_NOTICE",
  expired: "EXPIRED_NOTICE", files: "FILES_NOTICE",
  approve: "APPROVAL_REQUEST", approved: "APPROVED_NOTICE", skipped: "NOT_NEEDED_NOTICE", withdrawn: "WITHDRAWN_NOTICE", delegated: "DELEGATED_NOTICE",
  stepdone: "STEP_COMPLETED_NOTICE", ccview: "COPY_VIEW_LINK",
  question: "SIGNER_QUESTION", answer: "SENDER_ANSWER", mention: "TEAM_MENTION",
};

export type OutgoingEmail = {
  kind: EmailKind; to: string; link?: string | null; vars: EmailVars;
  /** JSON file references read at send time (src/lib/mail-attachments.ts). */
  attachments?: string | null;
  /** Hold the message until this time (completion mail waits for its files; released early once they exist). */
  holdUntil?: Date | null;
  /** The email's language (default English). */
  locale?: Locale;
};

/** "Signer 2" (a builder placeholder) or the bare email is not a name to greet anyone by. */
export function isPlaceholderName(name: string | null | undefined, email?: string | null): boolean {
  const n = (name ?? "").trim();
  return !n || (!!email && n.toLowerCase() === email.toLowerCase()) || /^(signer|recipient|signataire|destinataire)\s*\d+$/i.test(n);
}

const greetingName = (name: string | null | undefined, email?: string | null) => (isPlaceholderName(name, email) ? "" : (name ?? "").trim());

/** A date as people read it in an email: "18 December 2026" / "18 décembre 2026" (Paris time, where the service runs). */
export function mailDate(d: Date, locale: Locale = "en"): string {
  return longDate(locale, d);
}

/** Queue envelope emails in `client` (a transaction, so they commit with the event they announce). */
export async function queueEnvelopeEmails(client: Client, input: {
  tenantId: string; origin: string; replyTo?: string | null; createdAt?: Date; emails: OutgoingEmail[];
}): Promise<number> {
  if (!input.emails.length) return 0;
  const [tenant, look] = await Promise.all([
    client.tenant.findUnique({ where: { id: input.tenantId }, select: { name: true, locale: true } }),
    client.personalization.findUnique({ where: { tenantId: input.tenantId }, select: { emailTemplates: true, logoSha256: true } }),
  ]);
  const workspace = tenant?.name ?? "Docurama";
  const overrides = parseEmailOverrides(look?.emailTemplates);
  const logoUrl = look?.logoSha256 ? `${input.origin}/api/branding/logo/${look.logoSha256}` : null;
  const data = input.emails.map((email) => {
    const vars = { "workspace.name": workspace, ...email.vars, ...(email.link ? { link: email.link } : {}) };
    vars["recipient.name"] = greetingName(vars["recipient.name"], vars["recipient.email"] ?? email.to);
    const locale = email.locale ?? "en";
    // The workspace's own wording is in its language: other languages get ours.
    const rendered = renderEmail(email.kind, vars, { overrides: locale === asLocale(tenant?.locale) ? overrides : undefined, logoUrl, brandName: workspace, locale });
    return {
      toEmail: email.to, template: OUTBOX_TEMPLATE[email.kind], subject: rendered.subject,
      bodyText: rendered.text, bodyHtml: rendered.html, linkUrl: email.link ?? null,
      replyTo: input.replyTo ?? null, tenantId: input.tenantId,
      attachments: email.attachments ?? null, nextAttemptAt: email.holdUntil ?? null,
      ...(input.createdAt ? { createdAt: input.createdAt } : {}),
    };
  });
  await client.mailOutbox.createMany({ data });
  return data.length;
}

export type SenderAlert = "sent" | "viewed" | "signed" | "approved" | "completed" | "declined" | "delegated";

/** Workspace Notifications settings; a workspace that never opened them gets the useful defaults. */
export async function senderAlertOn(client: Client, tenantId: string, alert: SenderAlert): Promise<boolean> {
  // Someone else now acts on the sender's document: always worth knowing.
  if (alert === "delegated") return true;
  const n = await client.notificationSettings.findUnique({ where: { tenantId } });
  if (!n) return alert === "signed" || alert === "approved" || alert === "completed" || alert === "declined";
  return { sent: n.alertOnSent, viewed: n.alertOnViewed, signed: n.alertOnSigned, approved: n.alertOnSigned, completed: n.alertOnCompleted, declined: n.alertOnDeclined }[alert];
}

type EnvelopeRef = {
  id?: string; tenantId: string; publicCode: string; title: string; message?: string | null;
  signingDeadline?: Date | null;
  /** The document's language (recipients' emails). */
  locale?: string | null;
  /** The sender's account language (their alerts). */
  createdBy: { email: string; firstName?: string | null; lastName?: string | null; locale?: string | null };
};

/** A recipient's language: theirs if they switched on the signing page, else the document's. */
const recipientLocale = (r: { locale?: string | null }, envelope: EnvelopeRef): Locale => asLocale(r.locale ?? envelope.locale);
const senderLocale = (envelope: EnvelopeRef): Locale => asLocale(envelope.createdBy.locale);

export const senderName = (u: EnvelopeRef["createdBy"]) => [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || u.email;

/** Variables every envelope email shares. */
export function envelopeVars(envelope: EnvelopeRef, locale: Locale = "en"): EmailVars {
  return {
    "sender.name": senderName(envelope.createdBy), "sender.email": envelope.createdBy.email,
    "document.title": envelope.title, "document.code": envelope.publicCode,
    "message": envelope.message?.trim() || "", "verify.link": publicVerifyUrl(envelope.publicCode),
    "sign.by": envelope.signingDeadline ? mailDate(envelope.signingDeadline, locale) : "",
  };
}

/** Tell the sender, if their workspace wants this alert. */
export async function queueSenderAlert(client: Client, envelope: EnvelopeRef, alert: SenderAlert, input: {
  origin: string; createdAt?: Date; signerName?: string; reason?: string;
  /** Signing order: whose turn it is now ("signed" alerts). */
  waitingOn?: string[]; delegateName?: string;
}): Promise<void> {
  if (!(await senderAlertOn(client, envelope.tenantId, alert))) return;
  const locale = senderLocale(envelope);
  await queueEnvelopeEmails(client, {
    tenantId: envelope.tenantId, origin: input.origin, createdAt: input.createdAt,
    emails: [{
      kind: alert, to: envelope.createdBy.email, locale,
      link: `${input.origin}/documents?code=${encodeURIComponent(envelope.publicCode)}`,
      vars: {
        ...envelopeVars(envelope, locale), "recipient.name": senderName(envelope.createdBy), "recipient.email": envelope.createdBy.email,
        "signer.name": input.signerName ?? "", "reason": input.reason ?? "",
        "waiting.on": input.waitingOn?.join(", ") ?? "", "delegate.name": input.delegateName ?? "",
      },
    }],
  });
}

/**
 * The sender asked to hear as each step completes (Envelope.notifyEachStep):
 * an explicit choice on this document, so not subject to the workspace's
 * Notifications settings. Never for the last step (the completion mail).
 */
export async function queueStepDone(client: Client, envelope: EnvelopeRef, input: {
  origin: string; createdAt?: Date; index: number; total: number; waitingOn: string[];
}): Promise<number> {
  const locale = senderLocale(envelope);
  return queueEnvelopeEmails(client, {
    tenantId: envelope.tenantId, origin: input.origin, createdAt: input.createdAt,
    emails: [{
      kind: "stepdone", to: envelope.createdBy.email, locale,
      link: `${input.origin}/documents?code=${encodeURIComponent(envelope.publicCode)}`,
      vars: {
        ...envelopeVars(envelope, locale), "recipient.name": senderName(envelope.createdBy), "recipient.email": envelope.createdBy.email,
        "step.index": String(input.index), "step.total": String(input.total), "waiting.on": input.waitingOn.join(", "),
      },
    }],
  });
}

/** Copy recipients whose view step has come: their view-only link (/sign/<token>). */
export async function queueCopyView(client: Client, envelope: EnvelopeRef, recipients: { name: string; email: string; accessToken: string | null; locale?: string | null }[], input: {
  origin: string; createdAt?: Date;
}): Promise<number> {
  return queueEnvelopeEmails(client, {
    tenantId: envelope.tenantId, origin: input.origin, createdAt: input.createdAt, replyTo: envelope.createdBy.email,
    emails: recipients.filter((r) => r.accessToken).map((r) => {
      const locale = recipientLocale(r, envelope);
      return {
        kind: "ccview" as const, to: r.email, link: `${input.origin}/sign/${r.accessToken}`, locale,
        vars: { ...envelopeVars(envelope, locale), "recipient.name": r.name, "recipient.email": r.email },
      };
    }),
  });
}

type Invitee = { name: string; email: string; role: string; accessToken: string | null; locale?: string | null };

/** A signer's or approver's invitation with their personal link (their turn has started); a copy recipient's notice. */
function turnEmail(envelope: EnvelopeRef, r: Invitee, origin: string): OutgoingEmail {
  const locale = recipientLocale(r, envelope);
  const vars = { ...envelopeVars(envelope, locale), "recipient.name": r.name, "recipient.email": r.email };
  if (r.role === "CC") return { kind: "cc", to: r.email, link: null, vars, locale };
  return { kind: r.role === "APPROVER" ? "approve" : "invite", to: r.email, link: `${origin}/sign/${r.accessToken}`, vars, locale };
}

/** Signing order: the next step's people are invited when it becomes their turn. */
export async function queueTurn(client: Client, envelope: EnvelopeRef, recipients: Invitee[], input: { origin: string; createdAt?: Date }): Promise<number> {
  return queueEnvelopeEmails(client, {
    tenantId: envelope.tenantId, origin: input.origin, createdAt: input.createdAt, replyTo: envelope.createdBy.email,
    emails: recipients.filter((r) => r.accessToken).map((r) => turnEmail(envelope, r, input.origin)),
  });
}

/** "Any one of" step done by someone else: the others are told nothing more is needed. */
export async function queueNotNeeded(client: Client, envelope: EnvelopeRef, recipients: { name: string; email: string; locale?: string | null }[], input: { origin: string; createdAt?: Date; byName: string }): Promise<number> {
  return queueEnvelopeEmails(client, {
    tenantId: envelope.tenantId, origin: input.origin, createdAt: input.createdAt, replyTo: envelope.createdBy.email,
    emails: recipients.map((r) => ({
      kind: "skipped" as const, to: r.email, locale: recipientLocale(r, envelope),
      vars: { ...envelopeVars(envelope, recipientLocale(r, envelope)), "recipient.name": r.name, "recipient.email": r.email, "signer.name": input.byName },
    })),
  });
}

/** A recipient replaced by the sender (or who forwarded it) is told their link stopped working. */
export async function queueWithdrawn(client: Client, envelope: EnvelopeRef, recipient: { name: string; email: string; locale?: string | null }, input: { origin: string; createdAt?: Date; reason?: string }): Promise<number> {
  const locale = recipientLocale(recipient, envelope);
  return queueEnvelopeEmails(client, {
    tenantId: envelope.tenantId, origin: input.origin, createdAt: input.createdAt, replyTo: envelope.createdBy.email,
    emails: [{
      kind: "withdrawn" as const, to: recipient.email, locale,
      vars: { ...envelopeVars(envelope, locale), "recipient.name": recipient.name, "recipient.email": recipient.email, reason: input.reason ?? "" },
    }],
  });
}

/**
 * Invitations for a freshly sent envelope: the people of the first signing
 * step get their personal link (signers to sign, approvers to approve), copy
 * recipients a notice; replies go to the sender. Pass only who is invited
 * now: later steps are invited by queueTurn() when their turn comes.
 */
export async function queueInvitations(client: Client, envelope: EnvelopeRef, recipients: Invitee[], input: {
  origin: string; createdAt?: Date;
}): Promise<void> {
  await queueEnvelopeEmails(client, {
    tenantId: envelope.tenantId, origin: input.origin, createdAt: input.createdAt, replyTo: envelope.createdBy.email,
    emails: recipients.map((r) => turnEmail(envelope, r, input.origin)),
  });
  await queueSenderAlert(client, envelope, "sent", input);
}

/** Reminders to the given signers (their personal links). */
export async function queueReminders(client: Client, envelope: EnvelopeRef, signers: { name: string; email: string; accessToken: string | null; locale?: string | null }[], input: {
  origin: string; createdAt?: Date;
  /** The sender's personal note for this reminder ({{message}}); never the invitation's message again. */
  message?: string | null;
}): Promise<number> {
  return queueEnvelopeEmails(client, {
    tenantId: envelope.tenantId, origin: input.origin, createdAt: input.createdAt, replyTo: envelope.createdBy.email,
    emails: signers.filter((s) => s.accessToken).map((s) => {
      const locale = recipientLocale(s, envelope);
      return {
        kind: "reminder" as const, to: s.email, link: `${input.origin}/sign/${s.accessToken}`, locale,
        vars: { ...envelopeVars(envelope, locale), "message": input.message?.trim() ?? "", "recipient.name": s.name, "recipient.email": s.email },
      };
    }),
  });
}

/** A signer's question, to the sender; a reply to the email reaches the signer. */
export async function queueQuestion(client: Client, envelope: EnvelopeRef, input: {
  origin: string; createdAt?: Date; signer: { name: string; email: string }; question: string;
}): Promise<number> {
  const locale = senderLocale(envelope);
  return queueEnvelopeEmails(client, {
    tenantId: envelope.tenantId, origin: input.origin, createdAt: input.createdAt, replyTo: input.signer.email,
    emails: [{
      kind: "question", to: envelope.createdBy.email, locale,
      link: `${input.origin}/documents?code=${encodeURIComponent(envelope.publicCode)}`,
      vars: { ...envelopeVars(envelope, locale), "recipient.name": senderName(envelope.createdBy), "recipient.email": envelope.createdBy.email,
        "signer.name": input.signer.name, "message": input.question },
    }],
  });
}

/** The sender's answer, to the signer, with their own signing link. */
export async function queueAnswer(client: Client, envelope: EnvelopeRef, input: {
  origin: string; createdAt?: Date; signer: { name: string; email: string; accessToken: string | null; locale?: string | null }; answer: string;
}): Promise<number> {
  const locale = recipientLocale(input.signer, envelope);
  return queueEnvelopeEmails(client, {
    tenantId: envelope.tenantId, origin: input.origin, createdAt: input.createdAt, replyTo: envelope.createdBy.email,
    emails: [{
      kind: "answer", to: input.signer.email, locale,
      link: input.signer.accessToken ? `${input.origin}/sign/${input.signer.accessToken}` : null,
      vars: { ...envelopeVars(envelope, locale), "recipient.name": input.signer.name, "recipient.email": input.signer.email, "message": input.answer },
    }],
  });
}

/** Teammates mentioned in a team note (members of the same workspace only, checked by the caller). */
export async function queueMentions(client: Client, envelope: EnvelopeRef, input: {
  origin: string; createdAt?: Date; author: string; note: string;
  members: { email: string; firstName?: string | null; lastName?: string | null; locale?: string | null }[];
}): Promise<number> {
  return queueEnvelopeEmails(client, {
    tenantId: envelope.tenantId, origin: input.origin, createdAt: input.createdAt,
    emails: input.members.map((m) => {
      const locale = asLocale(m.locale);
      return {
        kind: "mention" as const, to: m.email, locale,
        link: `${input.origin}/documents?code=${encodeURIComponent(envelope.publicCode)}`,
        vars: { ...envelopeVars(envelope, locale), "sender.name": input.author, "recipient.name": senderName(m), "recipient.email": m.email, "message": input.note },
      };
    }),
  });
}

/** How long completion mail waits for its files before going anyway (the sign route releases it sooner). */
export const COMPLETION_HOLD_MS = 10 * 60_000;

/**
 * Completion: the sender's notice (if enabled) and every recipient's copy.
 * The signed document and the signature certificate ride along as
 * attachments (read at send time), and each recipient's link opens their
 * download page (/d/<token>) until the files are deleted. The messages wait
 * until the files exist: releaseCompletionMail() lets them go.
 */
export async function queueCompletion(client: Client, envelope: EnvelopeRef, recipients: { name: string; email: string; accessToken: string | null; locale?: string | null }[], input: {
  origin: string; createdAt?: Date; hasPdf: boolean;
  /** When the files are deleted (null: kept until deleted by hand). */
  filesUntil: Date | null;
  attachFiles: boolean;
}): Promise<void> {
  const files = input.hasPdf && envelope.id;
  // The file list added to each message is written in that message's language.
  const attachmentsIn = (locale: Locale) => (files && input.attachFiles ? attachmentRefs(envelope.id!, locale) : null);
  const holdUntil = files && input.attachFiles ? new Date((input.createdAt ?? new Date()).getTime() + COMPLETION_HOLD_MS) : null;
  const until = (locale: Locale) => (input.filesUntil ? mailDate(input.filesUntil, locale) : translate(locale, "your organisation deletes them"));
  if (await senderAlertOn(client, envelope.tenantId, "completed")) {
    const locale = senderLocale(envelope);
    await queueEnvelopeEmails(client, {
      tenantId: envelope.tenantId, origin: input.origin, createdAt: input.createdAt,
      emails: [{
        kind: "completed", to: envelope.createdBy.email, attachments: attachmentsIn(locale), holdUntil, locale,
        link: `${input.origin}/documents?code=${encodeURIComponent(envelope.publicCode)}`,
        vars: { ...envelopeVars(envelope, locale), "recipient.name": senderName(envelope.createdBy), "recipient.email": envelope.createdBy.email, "files.until": files ? until(locale) : "" },
      }],
    });
  }
  await queueEnvelopeEmails(client, {
    tenantId: envelope.tenantId, origin: input.origin, createdAt: input.createdAt, replyTo: envelope.createdBy.email,
    emails: recipients.filter((r) => r.accessToken).map((r) => {
      const locale = recipientLocale(r, envelope);
      return {
        kind: "copy" as const, to: r.email, attachments: attachmentsIn(locale), holdUntil, locale,
        // No document to download (an envelope without a PDF): the public verification page instead.
        link: files ? `${input.origin}/d/${r.accessToken}` : publicVerifyUrl(envelope.publicCode),
        vars: { ...envelopeVars(envelope, locale), "recipient.name": r.name, "recipient.email": r.email, "files.until": files ? until(locale) : "" },
      };
    }),
  });
}

/** The envelope's files exist (or will not): let its held completion mail go now. */
export async function releaseCompletionMail(envelopeId: string): Promise<number> {
  const released = await db.mailOutbox.updateMany({
    where: { status: "QUEUED", attempts: 0, attachments: { contains: envelopeId }, nextAttemptAt: { gt: new Date() } },
    data: { nextAttemptAt: null },
  });
  return released.count;
}
