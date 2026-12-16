/**
 * Automated reminders (Settings > Notifications > Reminders), run by the
 * background worker.
 *
 * An active envelope is reminded when its workspace runs the platform job, or
 * when the sender turned auto-remind on for it. The workspace policy applies:
 * interval since the last reminder (or since sending), maximum count, no
 * weekends, no quiet hours (Europe/Paris, as the settings page states). Only
 * the signer whose turn it is gets the email; the others cannot sign yet.
 *
 * Two refinements:
 * - A signer with a question still waiting for an answer is not reminded
 *   (src/lib/envelope-conversation.ts): they are waiting on the sender.
 * - SMS escalation (Settings > Notifications): when the workspace turned it
 *   on, has a working SMS gateway, and the signer has a mobile number and has
 *   been idle for "escalate after" days, that reminder goes once by SMS
 *   instead of email. A failed SMS falls back to the email.
 */
import type { NotificationSettings } from "@prisma/client";
import { db } from "@/lib/db";
import { appOrigin } from "@/lib/app-origin";
import { queueReminders } from "@/lib/notify";
import { queueEnvelopeEvent } from "@/lib/webhooks";
import { dueNow, parseStepRules } from "@/lib/routing";
import { recipientsWithOpenQuestions } from "@/lib/envelope-conversation";
import { sendSmsThroughGateway, smsGatewayReady } from "@/lib/sms";
import { maskPhone } from "@/lib/signer-auth";
import { mailDate } from "@/lib/notify";
import { asLocale } from "@/lib/locale";

type Policy = Pick<NotificationSettings, "reminderMode" | "reminderIntervalDays" | "reminderMaxCount" | "quietHoursStart" | "quietHoursEnd" | "skipWeekends">;

const DEFAULT_POLICY: Policy = {
  reminderMode: "manual", reminderIntervalDays: 3, reminderMaxCount: 5, quietHoursStart: "21:00", quietHoursEnd: "08:00", skipWeekends: true,
};

/** Hour (0-23) and weekend flag in Europe/Paris. */
function parisClock(now: Date): { hour: number; weekend: boolean } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", hour: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const weekday = parts.find((p) => p.type === "weekday")?.value ?? "";
  return { hour, weekend: weekday === "Sat" || weekday === "Sun" };
}

type Escalation = Pick<NotificationSettings, "escalateToSms" | "escalateAfterDays">;

/** Whether this signer's reminder goes by SMS now (once, after N idle days, with a number and a gateway). */
export function smsEscalationDue(settings: Escalation | null, gatewayReady: boolean, recipient: {
  phone: string | null; smsRemindedAt: Date | null; invitedAt: Date | null;
}, envelopeCreatedAt: Date, now: Date): boolean {
  if (!settings?.escalateToSms || !gatewayReady || !recipient.phone || recipient.smsRemindedAt) return false;
  const idleDays = (now.getTime() - (recipient.invitedAt ?? envelopeCreatedAt).getTime()) / 86_400_000;
  return idleDays >= settings.escalateAfterDays;
}

/** A short SMS: who asks, what, by when, and the personal link. */
export function smsReminderText(input: { senderName: string; title: string; deadline: Date | null; link: string; locale: "en" | "fr" }): string {
  const title = input.title.length > 60 ? `${input.title.slice(0, 57)}...` : input.title;
  if (input.locale === "fr") {
    return `${input.senderName} vous rappelle de signer « ${title} »${input.deadline ? ` avant le ${mailDate(input.deadline, "fr")}` : ""} : ${input.link}`;
  }
  return `${input.senderName} reminds you to sign "${title}"${input.deadline ? ` by ${mailDate(input.deadline, "en")}` : ""}: ${input.link}`;
}

export type ReminderDecision = { due: true; reason: string } | { due: false; skip: "manual" | "max" | "throttle" | "weekend" | "quiet" };

/** Whether an envelope is due a reminder now; shared by the worker and the settings preview. */
export function reminderDecision(policy: Policy | null, envelope: { autoRemind: boolean; reminderCount: number; lastRemindedAt: Date | null; createdAt: Date }, now: Date): ReminderDecision {
  const p = policy ?? DEFAULT_POLICY;
  if (p.reminderMode !== "platform_job" && !envelope.autoRemind) return { due: false, skip: "manual" };
  if (envelope.reminderCount >= p.reminderMaxCount) return { due: false, skip: "max" };
  const since = (now.getTime() - (envelope.lastRemindedAt ?? envelope.createdAt).getTime()) / 86_400_000;
  if (since < p.reminderIntervalDays) return { due: false, skip: "throttle" };
  const clock = parisClock(now);
  if (p.skipWeekends && clock.weekend) return { due: false, skip: "weekend" };
  const start = Number(p.quietHoursStart.slice(0, 2));
  const end = Number(p.quietHoursEnd.slice(0, 2));
  const quiet = start > end ? clock.hour >= start || clock.hour < end : clock.hour >= start && clock.hour < end;
  if (quiet) return { due: false, skip: "quiet" };
  return { due: true, reason: envelope.autoRemind ? "auto-remind on this envelope" : "workspace reminder schedule" };
}

/**
 * One worker pass. Each reminder is claimed by bumping the envelope's
 * reminder count conditionally, so two app instances never both send it.
 */
export async function runReminderPass(opts: { now?: Date; limit?: number } = {}): Promise<{ reminded: number }> {
  const now = opts.now ?? new Date();
  const candidates = await db.envelope.findMany({
    where: {
      status: { in: ["SENT", "PARTIALLY_SIGNED"] },
      tenant: { status: { not: "SUSPENDED" } },
      OR: [{ autoRemind: true }, { tenant: { notificationSettings: { is: { reminderMode: "platform_job" } } } }],
    },
    include: {
      recipients: true,
      createdBy: { select: { email: true, firstName: true, lastName: true, locale: true } },
      tenant: { select: { notificationSettings: true } },
    },
    orderBy: { createdAt: "asc" },
    take: 200,
  });
  let reminded = 0;
  const waitingOnSender = await recipientsWithOpenQuestions(db, candidates.map((e) => e.id));
  const gateways = new Map<string, boolean>();
  for (const e of candidates) {
    if (reminded >= (opts.limit ?? 50)) break;
    const decision = reminderDecision(e.tenant.notificationSettings, e, now);
    if (!decision.due) continue;
    // Only the people whose turn it is (src/lib/routing.ts): in parallel, all of them,
    // except someone whose question is still waiting for the sender's answer.
    const due = dueNow(e.recipients, parseStepRules(e.stepRules)).filter((r) => r.accessToken && !waitingOnSender.has(r.id));
    if (!due.length) continue;
    const settings = e.tenant.notificationSettings;
    if (settings?.escalateToSms && !gateways.has(e.tenantId)) {
      gateways.set(e.tenantId, smsGatewayReady(await db.smsGateway.findUnique({ where: { tenantId: e.tenantId } })));
    }
    const bySms = due.filter((r) => smsEscalationDue(settings, gateways.get(e.tenantId) ?? false, r, e.createdAt, now));
    const byEmail = due.filter((r) => !bySms.includes(r));
    const sent = await db.$transaction(async (tx) => {
      const claimed = await tx.envelope.updateMany({
        where: { id: e.id, reminderCount: e.reminderCount, status: { in: ["SENT", "PARTIALLY_SIGNED"] } },
        data: { reminderCount: { increment: 1 }, lastRemindedAt: now },
      });
      if (!claimed.count) return false;
      if (byEmail.length) await queueReminders(tx, e, byEmail, { origin: appOrigin(), createdAt: now });
      // Claim the one SMS per signer before sending, so a retry never texts twice.
      if (bySms.length) await tx.recipient.updateMany({ where: { id: { in: bySms.map((r) => r.id) }, smsRemindedAt: null }, data: { smsRemindedAt: now } });
      await tx.envelopeEvent.create({ data: {
        envelopeId: e.id, actor: "Docurama", action: "REMINDED", at: now,
        detail: [
          byEmail.length ? `Automated reminder queued for ${byEmail.map((r) => r.name).join(", ")}` : "",
          bySms.length ? `Reminder by SMS to ${bySms.map((r) => `${r.name} (${maskPhone(r.phone!)})`).join(", ")}` : "",
        ].filter(Boolean).join("; ") + ` (${decision.reason})`,
      } });
      await queueEnvelopeEvent(tx, e.tenantId, "reminder.sent", { code: e.publicCode, title: e.title, status: e.status });
      return true;
    });
    if (!sent) continue;
    reminded++;
    const sender = [e.createdBy.firstName, e.createdBy.lastName].filter(Boolean).join(" ").trim() || e.createdBy.email;
    for (const r of bySms) {
      try {
        await sendSmsThroughGateway(e.tenantId, r.phone!, smsReminderText({
          senderName: sender, title: e.title, deadline: e.signingDeadline, link: `${appOrigin()}/sign/${r.accessToken}`,
          locale: asLocale(r.locale ?? e.locale) === "fr" ? "fr" : "en",
        }));
      } catch (error) {
        // The gateway refused: the signer still gets the reminder, by email.
        console.warn("[reminders] SMS escalation failed, falling back to email", error instanceof Error ? error.message : error);
        await db.$transaction(async (tx) => {
          await queueReminders(tx, e, [r], { origin: appOrigin(), createdAt: now });
          await tx.envelopeEvent.create({ data: { envelopeId: e.id, actor: "Docurama", action: "REMINDED", at: now,
            detail: `SMS to ${maskPhone(r.phone!)} failed; reminder emailed to ${r.name} instead` } });
        });
      }
    }
  }
  return { reminded };
}
