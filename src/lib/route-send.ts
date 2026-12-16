/**
 * Sending with a signing order: the routing a new envelope uses, each
 * recipient's step and starting status, and who is invited right away.
 * Shared by every send path so they cannot disagree. The rules themselves
 * live in src/lib/routing.ts.
 */
import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { isRoutingMode, planRoute, type RecipientRole, type RoutingMode, type StepRules } from "@/lib/routing";
import { queueEnvelopeEvent } from "@/lib/webhooks";
import { queueCopyView, queueTurn, queueWithdrawn } from "@/lib/notify";

type Tx = Prisma.TransactionClient;

export type RecipientDraft = { name: string; email: string; role: RecipientRole; step?: number;
  /** Optional E.164 mobile for SMS reminders. */
  phone?: string | null;
  /** Copy recipients: the step from which they may also view the document (null: a copy at the end only). */
  viewStep?: number | null };

export const parseRecipientRole = (v: unknown): RecipientRole => (v === "CC" ? "CC" : v === "APPROVER" ? "APPROVER" : "SIGNER");

/** The sender's choice, else the workspace default (Settings > eSign), else one after another. */
export async function resolveRoutingMode(tx: Tx, tenantId: string, requested: unknown): Promise<RoutingMode> {
  if (isRoutingMode(requested)) return requested;
  const prefs = await tx.esignPreferences.findUnique({ where: { tenantId }, select: { defaultRouting: true } });
  return isRoutingMode(prefs?.defaultRouting) ? prefs.defaultRouting : "SEQUENTIAL";
}

/** "Notify me when each step completes": the sender's choice, else the workspace default; never for self-signing. */
export async function resolveNotifyEachStep(tx: Tx, tenantId: string, requested: unknown, selfSign = false): Promise<boolean> {
  if (selfSign) return false;
  if (typeof requested === "boolean") return requested;
  const prefs = await tx.esignPreferences.findUnique({ where: { tenantId }, select: { defaultNotifyEachStep: true } });
  return prefs?.defaultNotifyEachStep ?? false;
}

/** A copy recipient's view step from a request body (a whole number), else null. */
export const parseViewStep = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) ? v : null);

/** {"2": "ANY"} from a request body; anything else is ignored. */
export function parseStepRulesInput(v: unknown): StepRules {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: StepRules = {};
  for (const [k, rule] of Object.entries(v as Record<string, unknown>)) {
    if (/^\d{1,2}$/.test(k) && (rule === "ANY" || rule === "ALL")) out[k] = rule;
  }
  return out;
}

export type PlannedRecipient = RecipientDraft & { step: number; status: string; invitedAt: Date | null; accessToken: string; viewFromStep: number | null };

/**
 * Steps and starting statuses (throws RouteError on an impossible route):
 * the first step's people are PENDING and invited now, later steps WAITING
 * until their turn, copy recipients PENDING (told at sending, outside the
 * route). A copy recipient who may view from the first step is revealed now
 * (invitedAt set); one who views from a later step when it comes.
 */
export function planRecipients(mode: RoutingMode, drafts: RecipientDraft[], rules: StepRules, now: Date): { recipients: PlannedRecipient[]; rules: StepRules } {
  const plan = planRoute(mode, drafts, rules);
  const first = Math.min(...plan.steps.filter((s) => s > 0));
  return {
    rules: plan.rules,
    recipients: drafts.map((d, i) => {
      const step = plan.steps[i];
      const now1 = d.role === "CC" || step === first;
      const viewFromStep = d.role === "CC" ? plan.viewSteps[i] ?? null : null;
      const invitedAt = d.role === "CC" ? (viewFromStep === first ? now : null) : step === first ? now : null;
      return { ...d, step, status: now1 ? "PENDING" : "WAITING", invitedAt, viewFromStep, accessToken: randomBytes(32).toString("base64url") };
    }),
  };
}

/** Webhook `recipient.turn` for each person whose turn starts (at sending: the first step). */
export async function announceTurn(tx: Tx, tenantId: string, envelope: { publicCode: string; title: string; status?: string }, step: number, people: { name: string; email: string; role: string }[]): Promise<void> {
  for (const p of people) {
    await queueEnvelopeEvent(tx, tenantId, "recipient.turn", {
      code: envelope.publicCode, title: envelope.title, status: envelope.status ?? "SENT", step,
      recipient: { name: p.name, email: p.email, role: p.role },
    });
  }
}

/**
 * Copy recipients whose view step has come (their invitedAt is already set by
 * the caller): an event each and their view-only link. `stepIndex` is the
 * step's position in the route ("step 2"), as the audit trail counts.
 */
export async function revealCopies(tx: Tx, envelope: {
  id: string; tenantId: string; publicCode: string; title: string; message?: string | null; signingDeadline?: Date | null; locale?: string | null;
  createdBy: { email: string; firstName?: string | null; lastName?: string | null; locale?: string | null };
}, copies: { name: string; email: string; accessToken: string | null; locale?: string | null }[], input: { origin: string; now: Date; stepIndex: number }): Promise<void> {
  if (!copies.length) return;
  await tx.envelopeEvent.createMany({ data: copies.map((c) => ({
    envelopeId: envelope.id, actor: "Docurama", action: "COPY_VIEW", at: input.now,
    detail: `${c.name} <${c.email}> can now view the document (step ${input.stepIndex}); view-only link queued`,
  })) });
  await queueCopyView(tx, envelope, copies, { origin: input.origin, createdAt: input.now });
}

export class SwapError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type SwapEnvelope = {
  id: string; tenantId: string; publicCode: string; title: string; status: string; message?: string | null;
  signingDeadline?: Date | null; fields: string | null; locale?: string | null;
  recipients: { id: string; email: string }[];
  createdBy: { email: string; firstName?: string | null; lastName?: string | null; locale?: string | null };
};
type SwapRecipient = { id: string; name: string; email: string; role: string; status: string; step: number; invitedAt: Date | null; locale?: string | null; viewFromStep?: number | null };

/**
 * Someone else takes a recipient's place before they acted: the sender
 * replaces them (a wrong address, a colleague instead), or a signer forwards
 * the document (delegation, when the workspace allows it). Same row, same
 * step and verification method; a new private link (the old one stops
 * working), their placed fields move to the new person, and it is audited.
 * The new person is invited at once when it is already this step's turn. A
 * copy recipient keeps the row's view step: the new person gets the
 * view-only link too when that step was already reached (invitedAt set).
 */
export async function swapRecipient(tx: Tx, envelope: SwapEnvelope, recipient: SwapRecipient, to: { name: string; email: string }, input: {
  kind: "REPLACED" | "DELEGATED"; actor: string; reason?: string; origin: string; now: Date;
}): Promise<{ accessToken: string; invited: boolean }> {
  const email = to.email.trim().toLowerCase();
  const name = to.name.trim().slice(0, 200) || email;
  if (!EMAIL_RE.test(email) || email.length > 254) throw new SwapError("Enter a valid email address");
  if (!["SENT", "PARTIALLY_SIGNED"].includes(envelope.status)) throw new SwapError("Only a document that is still being signed can change recipients", 409);
  if (!["WAITING", "PENDING", "DELIVERED"].includes(recipient.status)) throw new SwapError(`${recipient.name} has already acted on this document`, 409);
  if (envelope.recipients.some((r) => r.id !== recipient.id && r.email.toLowerCase() === email)) {
    throw new SwapError(`${email} is already a recipient of this document`, 409);
  }
  const accessToken = randomBytes(32).toString("base64url");
  const invited = recipient.role === "CC" || recipient.status !== "WAITING";
  // Placed fields follow the person, not the old address.
  let fields = envelope.fields;
  if (fields) {
    try {
      const placed = JSON.parse(fields) as { recipientEmail?: string }[];
      if (Array.isArray(placed)) {
        for (const f of placed) if (String(f?.recipientEmail ?? "").toLowerCase() === recipient.email.toLowerCase()) f.recipientEmail = email;
        fields = JSON.stringify(placed);
      }
    } catch { /* unreadable fields stay as they are */ }
  }
  if (fields !== envelope.fields) await tx.envelope.update({ where: { id: envelope.id }, data: { fields } });
  await tx.recipient.update({ where: { id: recipient.id }, data: {
    name, email, accessToken, locale: null, // the new person starts in the document's language
    status: recipient.role === "CC" ? recipient.status : invited ? "PENDING" : "WAITING",
    invitedAt: invited && recipient.role !== "CC" ? input.now : recipient.invitedAt,
  } });
  // Verification codes and sessions belonged to the previous person.
  await tx.signerChallenge.updateMany({ where: { recipientId: recipient.id, consumedAt: null }, data: { consumedAt: input.now } });
  const reason = input.reason?.trim().slice(0, 500);
  await tx.envelopeEvent.create({ data: {
    envelopeId: envelope.id, actor: input.actor, action: input.kind, at: input.now,
    detail: `${input.kind === "DELEGATED" ? "Forwarded" : "Recipient replaced"}: ${recipient.name} <${recipient.email}> -> ${name} <${email}>` +
      ` (${recipient.role.toLowerCase()}, step ${recipient.step})${reason ? `. Reason: ${reason}` : ""}` +
      (invited ? ". New private link queued" : ". They will be invited when their step's turn comes"),
  } });
  if (invited) {
    await queueTurn(tx, envelope, [{ name, email, role: recipient.role, accessToken }], { origin: input.origin, createdAt: input.now });
    if (recipient.role !== "CC") await announceTurn(tx, envelope.tenantId, envelope, recipient.step, [{ name, email, role: recipient.role }]);
  }
  // The view step already came for the previous copy recipient: the new one may view too.
  if (recipient.role === "CC" && recipient.viewFromStep != null && recipient.invitedAt) {
    await queueCopyView(tx, envelope, [{ name, email, accessToken }], { origin: input.origin, createdAt: input.now });
  }
  // The sender replaced someone who already had a link: tell them it stopped working.
  if (input.kind === "REPLACED" && (recipient.role === "CC" || recipient.status !== "WAITING")) {
    await queueWithdrawn(tx, envelope, recipient, { origin: input.origin, createdAt: input.now, reason: reason ?? "" });
  }
  return { accessToken, invited };
}
