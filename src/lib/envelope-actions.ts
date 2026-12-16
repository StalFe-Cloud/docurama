/**
 * Envelope actions shared by the portal (src/app/api/workspace/envelopes)
 * and the public API (src/app/api/v1): one set of rules, whoever asks.
 */
import { serializableTransaction } from "@/lib/transaction";
import { queueReminders } from "@/lib/notify";
import { queueEnvelopeEvent } from "@/lib/webhooks";
import { dueNow, parseStepRules } from "@/lib/routing";
import { suggestReminder } from "@/lib/reminder-wording";
import { asLocale } from "@/lib/locale";
import { db } from "@/lib/db";

/** A refusal with its HTTP status; callers turn it into their own error response. */
export class EnvelopeActionError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export const REMINDER_PAUSE_MS = 6 * 3_600_000;
export const REMINDER_MESSAGE_MAX = 500;

/** id or public code (DOC-…), within one workspace. */
function byKey(tenantId: string, key: string) {
  return { tenantId, OR: [{ id: key }, { publicCode: key.toUpperCase() }] };
}

/**
 * Remind whoever's turn it is, by email, with the sender's optional note.
 * At most one manual reminder every 6 hours per envelope.
 */
export async function remindEnvelope(input: {
  tenantId: string; key: string; actor: string; message?: unknown; origin: string; now?: Date;
}): Promise<{ code: string; reminded: string[] }> {
  const now = input.now ?? new Date();
  const message = typeof input.message === "string" ? input.message.trim() : "";
  if (message.length > REMINDER_MESSAGE_MAX) throw new EnvelopeActionError(400, `The reminder message is limited to ${REMINDER_MESSAGE_MAX} characters`);
  return serializableTransaction(async (tx) => {
    const envelope = await tx.envelope.findFirst({
      where: byKey(input.tenantId, input.key),
      include: { recipients: true, createdBy: { select: { email: true, firstName: true, lastName: true, locale: true } } },
    });
    if (!envelope) throw new EnvelopeActionError(404, "Envelope not found");
    if (!["SENT", "PARTIALLY_SIGNED"].includes(envelope.status)) throw new EnvelopeActionError(409, "Reminders can only be sent for active envelopes");
    if (envelope.lastRemindedAt && now.getTime() - envelope.lastRemindedAt.getTime() < REMINDER_PAUSE_MS) {
      throw new EnvelopeActionError(429, "A reminder was already sent recently - please wait before sending another.");
    }
    // Only the people whose turn it is; later steps have not been invited yet.
    const pending = dueNow(envelope.recipients, parseStepRules(envelope.stepRules));
    if (!pending.length) throw new EnvelopeActionError(409, "Nobody is waiting to sign or approve right now");
    await queueReminders(tx, {
      tenantId: envelope.tenantId, publicCode: envelope.publicCode, title: envelope.title, createdBy: envelope.createdBy,
      signingDeadline: envelope.signingDeadline, locale: envelope.locale,
    }, pending, { origin: input.origin, createdAt: now, message });
    await tx.envelope.update({ where: { id: envelope.id }, data: { lastRemindedAt: now, reminderCount: { increment: 1 } } });
    await tx.envelopeEvent.create({ data: { envelopeId: envelope.id, actor: input.actor, action: "REMINDED", at: now,
      detail: `${pending.length} reminder email(s) queued${message ? " with a personal message" : ""}` } });
    await queueEnvelopeEvent(tx, envelope.tenantId, "reminder.sent", { code: envelope.publicCode, title: envelope.title, status: envelope.status });
    return { code: envelope.publicCode, reminded: pending.map((r) => r.email) };
  });
}

/** Suggested reminder wording for the first person whose turn it is, in their language. */
export async function suggestReminderFor(input: { tenantId: string; key: string; senderName: string; now?: Date }): Promise<{ to: string[]; text: string }> {
  const envelope = await db.envelope.findFirst({
    where: byKey(input.tenantId, input.key),
    include: { recipients: true, events: { where: { action: { in: ["VIEWED", "DOCUMENT_VIEWED"] } }, orderBy: { at: "asc" } } },
  });
  if (!envelope) throw new EnvelopeActionError(404, "Envelope not found");
  const pending = dueNow(envelope.recipients, parseStepRules(envelope.stepRules));
  const first = pending[0];
  if (!first) throw new EnvelopeActionError(409, "Nobody is waiting to sign or approve right now");
  const openedAt = envelope.events.find((e) => e.actor === first.name)?.at ?? null;
  return {
    to: pending.map((r) => r.name),
    text: suggestReminder({
      signerName: first.name, senderName: input.senderName, title: envelope.title, pages: envelope.pages,
      openedAt, signingDeadline: envelope.signingDeadline, locale: asLocale(first.locale ?? envelope.locale), now: input.now,
    }),
  };
}
