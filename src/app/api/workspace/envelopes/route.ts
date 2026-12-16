import { NextRequest } from "next/server";
import { frozenWorkspaceConsent } from "@/lib/consent-freeze";
import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { requireUser, type SessionUser } from "@/lib/auth";
import { currentAllowance, envelopeDeniedMessage, reserveEnvelopeAllowance } from "@/lib/billing";
import { serializableTransaction } from "@/lib/transaction";
import { db } from "@/lib/db";
import { queueEnvelopeEvent, retryFailedDeliveries } from "@/lib/webhooks";
import { processOutbox } from "@/lib/mail";
import { queueInvitations } from "@/lib/notify";
import { EnvelopeActionError, remindEnvelope, suggestReminderFor } from "@/lib/envelope-actions";
import { addNote, answerQuestion, deleteNote } from "@/lib/envelope-conversation";
import { jsonError, jsonOk } from "@/lib/serializers";
import { foldForSearch } from "@/lib/search";
import { requestClientIp } from "@/lib/request-metadata";
import { GET as workspaceGet } from "../[section]/route";
import { requestOrigin } from "@/lib/onboarding";
import { parseSignerAuthMethod, type SignerAuthMethod } from "@/lib/signing-policy";
import { SignerAuthError, normalizePhone, resolveRecipientAuthMethods } from "@/lib/signer-auth";
import { checkPlacedFields } from "@/lib/placed-fields";
import { datesOnEnd, deadlineOnSend, deleteEnvelopeFiles } from "@/lib/lifecycle";
import { RANGES, DAY_MS, endOfChosenDay } from "@/lib/retention";
import { RouteError, describeRoute } from "@/lib/routing";
import { asLocale, isLocale } from "@/lib/locale";
import {
  SwapError, announceTurn, parseRecipientRole, parseStepRulesInput, parseViewStep, planRecipients, resolveNotifyEachStep, resolveRoutingMode,
  revealCopies, swapRecipient, type RecipientDraft,
} from "@/lib/route-send";

/**
 * A self-signer verifies on the signing page like any signer who needs a code,
 * which offers "continue with my account": evidence then records an
 * authenticated account session (src/lib/signer-auth.ts), not a link that was
 * never emailed. A one-time code by email stays available as the fallback.
 */
const SELF_SIGN_VERIFICATION = "EMAIL_OTP";

/** "2026-12-24" or an ISO date-time from the send dialog's "Sign by" field. */
function parseSignBy(value: unknown): Date | null | "invalid" {
  if (value === undefined || value === null || value === "") return null;
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? "invalid" : d;
}

export const dynamic = "force-dynamic";
/** Preserve the existing list contract while moving mutations to their own route. */
export function GET(req: NextRequest) {
  return workspaceGet(req, { params: Promise.resolve({ section: "envelopes" }) });
}

async function requireActiveMembership(tx: Prisma.TransactionClient, me: SessionUser) {
  if (!me.tenantId) throw jsonError("No workspace membership for this account", 403);
  const membership = await tx.member.findFirst({ where: {
    userId: me.id, tenantId: me.tenantId, status: "ACTIVE",
    user: { status: "ACTIVE" }, tenant: { status: { not: "SUSPENDED" } },
  } });
  if (!membership) throw jsonError("Workspace membership is no longer active", 403);
  return me.tenantId;
}

function wakeDelivery() {
  void retryFailedDeliveries(20).catch((error) => console.warn("[envelopes] webhook wake-up failed", error));
  void processOutbox(20).catch((error) => console.warn("[envelopes] mail wake-up failed", error));
}

export async function POST(req: NextRequest) {
  try {
    const me = await requireUser();
    if (!me.tenantId) return jsonError("No workspace membership for this account", 403);
    const input: unknown = await req.json().catch(() => null);
    if (!input || typeof input !== "object" || Array.isArray(input)) return jsonError("Invalid envelope request", 400);
    const body = input as Record<string, unknown>;
    const data = body.data && typeof body.data === "object" && !Array.isArray(body.data)
      ? body.data as Record<string, unknown> : {};
    const id = typeof body.id === "string" ? body.id : "";
    const actor = `${me.firstName} ${me.lastName}`;
    const now = new Date();
    const ip = requestClientIp(req);
    const origin = requestOrigin(req);

    if (body.op === "send") {
      const title = String(data.title ?? "").trim();
      if (!title || title.length > 500) return jsonError("Document title is required (maximum 500 characters)");
      // Self-signing: the signed-in user is the only signer, nobody is emailed,
      // and they sign straight away in this browser. Whatever recipients the
      // client sent are replaced, so the signer is always this account.
      const selfSign = data.selfSign === true;
      if (selfSign) {
        data.recipients = [{ name: actor.trim() || me.email, email: me.email, role: "SIGNER", verification: SELF_SIGN_VERIFICATION }];
        data.routing = "PARALLEL";
        data.stepRules = undefined;
      }
      if (!Array.isArray(data.recipients) || data.recipients.length === 0 || data.recipients.length > 500) {
        return jsonError("Provide between 1 and 500 recipients per request");
      }
      // Per-signer verification (EMAIL | EMAIL_OTP | SMS_OTP | EMAIL_AND_SMS_OTP);
      // omitted means the workspace default.
      const requested: Array<{ role: string; verification?: SignerAuthMethod }> = [];
      const recipients: RecipientDraft[] = data.recipients.map((value: unknown) => {
        if (!value || typeof value !== "object" || Array.isArray(value)) throw jsonError("Invalid recipient");
        const item = value as Record<string, unknown>;
        const email = String(item.email ?? "").trim().toLowerCase();
        const name = String(item.name ?? "").trim() || email;
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !name || name.length > 200) {
          throw jsonError("Every recipient must have a valid email and name");
        }
        const verification = parseSignerAuthMethod(item.verification);
        if (verification === null) throw jsonError("Unknown verification method for a recipient");
        const role = parseRecipientRole(item.role);
        requested.push({ role, verification });
        const step = typeof item.step === "number" ? item.step : undefined;
        // Copy recipients: "can also view from step N" (null: a copy at the end only).
        const viewStep = role === "CC" ? parseViewStep(item.viewStep) : null;
        // Optional mobile for SMS reminders; copy recipients are never texted.
        const rawPhone = typeof item.phone === "string" ? item.phone.trim() : "";
        const phone = rawPhone && role !== "CC" ? normalizePhone(rawPhone) : null;
        if (rawPhone && role !== "CC" && !phone) throw jsonError(`The mobile number for ${name} is not valid (use the international format, e.g. +33 6 12 34 56 78)`);
        return { name, email, role, step, viewStep, phone };
      });
      if (!recipients.some((item) => item.role === "SIGNER")) return jsonError("At least one signer is required");
      const stepRulesInput = parseStepRulesInput(data.stepRules);
      const signBy = parseSignBy(data.signBy);
      if (signBy === "invalid") return jsonError("The signing deadline is not a valid date");
      if (signBy && signBy.getTime() < now.getTime()) return jsonError("The signing deadline must be in the future");
      const documentId = typeof data.documentId === "string" && data.documentId ? data.documentId : undefined;
      const templateId = typeof data.templateId === "string" && data.templateId ? data.templateId : undefined;
      const signerEmails = recipients.filter((item) => item.role === "SIGNER").map((item) => item.email);
      // Paid-term catch-up is separate; capacity is decided again in the transaction.
      await currentAllowance(me.tenantId, now);
      const envelope = await serializableTransaction(async (tx) => {
        const tenantId = await requireActiveMembership(tx, me);
        const document = documentId ? await tx.document.findFirst({ where: { id: documentId, tenantId } }) : null;
        if (documentId && !document) throw jsonError("Document not found in this workspace", 404);
        const template = templateId ? await tx.template.findFirst({
          where: { id: templateId, OR: [{ tenantId }, { isBuiltIn: true }] },
        }) : null;
        if (templateId && !template) throw jsonError("Template not found in this workspace", 404);
        // Placed fields must sit on the document and belong to a signer (src/lib/placed-fields.ts).
        const placed = checkPlacedFields(data.fields, signerEmails, Math.max(1, document ? document.pageCount : template?.pages ?? 1));
        if (!placed.ok) throw jsonError(placed.error);
        const fieldsJson = placed.fields.length > 0 ? JSON.stringify(placed.fields) : null;
        const reservation = await reserveEnvelopeAllowance(tenantId, tx, now);
        if (!reservation) throw jsonError(await envelopeDeniedMessage(tx, tenantId, now), 402);
        const code = `DOC-${randomBytes(4).toString("hex").toUpperCase()}`;
        // The document's language (signing page, recipients' emails, consent wording, certificate): the sender's choice, else the workspace's.
        const locale = isLocale(data.locale) ? data.locale : asLocale((await tx.tenant.findUnique({ where: { id: tenantId }, select: { locale: true } }))?.locale);
        const consentSnapshot = await frozenWorkspaceConsent(tx, tenantId, locale);
        const signingDeadline = await deadlineOnSend(tx, tenantId, now, signBy);
        // Signing order: steps and starting statuses (src/lib/route-send.ts).
        const routing = await resolveRoutingMode(tx, tenantId, data.routing);
        let planned: ReturnType<typeof planRecipients>;
        try {
          planned = planRecipients(routing, recipients, stepRulesInput, now);
        } catch (error) {
          throw error instanceof RouteError ? jsonError(error.message) : error;
        }
        // "Notify me when each step completes": the sender's choice, else the workspace default.
        const notifyEachStep = await resolveNotifyEachStep(tx, tenantId, data.notifyEachStep, selfSign);
        const created = await tx.envelope.create({ data: {
          locale, routing, stepRules: Object.keys(planned.rules).length ? JSON.stringify(planned.rules) : null, notifyEachStep,
          publicCode: code, title, titleLower: foldForSearch(title), tenantId, createdById: me.id, signingDeadline,
          documentId, templateId, status: "SENT", message: String(data.message ?? "").slice(0, 10_000),
          pages: document?.pageCount ?? template?.pages ?? 1, sha256: document?.sha256, createdAt: now,
          fields: fieldsJson, contractText: document ? null : template?.bodyMarkdown || null, consentSnapshot,
        } });
        if (template) await tx.template.update({ where: { id: template.id }, data: {
          usageCount: { increment: 1 }, lastUsedAt: now,
        } });
        const methods = await resolveRecipientAuthMethods(tx, tenantId, requested).catch((error) => {
          throw error instanceof SignerAuthError ? jsonError(error.message, error.status) : error;
        });
        await tx.recipient.createMany({ data: planned.recipients.map((item, index) => ({
          envelopeId: created.id, name: item.name, email: item.email, role: item.role, authMethod: methods[index],
          order: index + 1, step: item.step, status: item.status, invitedAt: item.invitedAt, accessToken: item.accessToken,
          viewFromStep: item.viewFromStep, phone: item.phone ?? null,
        })) });
        // Invited now: the first step's people and every copy recipient; later steps when their turn comes.
        const now1 = planned.recipients.filter((item) => item.status === "PENDING");
        const firstActors = now1.filter((item) => item.role !== "CC");
        if (selfSign) {
          await tx.envelopeEvent.createMany({ data: [
            { envelopeId: created.id, actor, action: "CREATED", at: now, detail: "Document prepared in Builder" },
            { envelopeId: created.id, actor, action: "SENT", at: now,
              detail: `Self-signing: ${me.email} is the only signer and signs in their own session; no invitation was emailed` },
          ] });
          await queueEnvelopeEvent(tx, tenantId, "envelope.sent", {
            code, title, status: "SENT", recipientCount: 1, recipients, selfSign: true,
          });
          return { ...created, signToken: now1[0]?.accessToken ?? null };
        }
        await queueInvitations(tx, { tenantId, publicCode: code, title, message: created.message, createdBy: me, signingDeadline, locale },
          now1, { origin, createdAt: now });
        await announceTurn(tx, tenantId, { publicCode: code, title }, firstActors[0]?.step ?? 1, firstActors);
        const route = describeRoute(routing, planned.recipients.map((item, index) => ({ id: String(index), role: item.role, step: item.step, status: item.status, order: index + 1, name: item.name })), planned.rules);
        await tx.envelopeEvent.createMany({ data: [
          { envelopeId: created.id, actor, action: "CREATED", at: now, detail: "Document prepared in Builder" },
          { envelopeId: created.id, actor: "Docurama", action: "SENT", at: now,
            detail: `Signing order: ${route}. Invitations queued for ${firstActors.length} recipient${firstActors.length === 1 ? "" : "s"}` +
              (now1.length > firstActors.length ? `, copy notices for ${now1.length - firstActors.length}` : "") +
              (notifyEachStep ? ". The sender is emailed as each step completes" : "") },
        ] });
        // Copy recipients who may view from the first step: their view-only link now, after the SENT event.
        await revealCopies(tx, { ...created, createdBy: me }, planned.recipients.filter((item) => item.role === "CC" && item.invitedAt), { origin, now, stepIndex: 1 });
        await queueEnvelopeEvent(tx, tenantId, "envelope.sent", {
          code, title, status: "SENT", recipientCount: recipients.length, recipients,
        });
        return { ...created, signToken: null as string | null };
      });
      wakeDelivery();
      if (selfSign) {
        if (!envelope.signToken) return jsonError("The signing link could not be created", 500);
        return jsonOk({ ok: true, message: `Ready to sign - code ${envelope.publicCode}`, signUrl: `/sign/${envelope.signToken}` });
      }
      return jsonOk({ ok: true, message: `Sent to ${recipients.length} recipient${recipients.length > 1 ? "s" : ""} - code ${envelope.publicCode}` });
    }

    if (body.op === "remind") {
      await serializableTransaction((tx) => requireActiveMembership(tx, me));
      const result = await remindEnvelope({ tenantId: me.tenantId, key: id, actor, message: data.message, origin, now });
      wakeDelivery();
      return jsonOk({ ok: true, message: "Reminder queued", reminded: result.reminded });
    }

    if (body.op === "remind.suggest") {
      await serializableTransaction((tx) => requireActiveMembership(tx, me));
      const suggestion = await suggestReminderFor({ tenantId: me.tenantId, key: id, senderName: actor, now });
      return jsonOk({ ok: true, ...suggestion });
    }

    // ── Envelope conversation (src/lib/envelope-conversation.ts) ──
    if (body.op === "note.add" || body.op === "note.delete" || body.op === "answer") {
      const result = await serializableTransaction(async (tx) => {
        const tenantId = await requireActiveMembership(tx, me);
        if (body.op === "note.add") {
          const added = await addNote(tx, { tenantId, envelopeId: id, author: { id: me.id, name: actor }, body: data.body, mentionIds: data.mentions, origin, now });
          return added.mentioned ? `Note added; ${added.mentioned} teammate${added.mentioned > 1 ? "s" : ""} notified` : "Note added";
        }
        if (body.op === "note.delete") {
          const membership = await tx.member.findFirst({ where: { tenantId, userId: me.id }, select: { role: true } });
          await deleteNote(tx, { tenantId, noteId: String(data.noteId ?? ""), userId: me.id, canModerate: membership?.role === "OWNER" || membership?.role === "ADMIN" });
          return "Note deleted";
        }
        await answerQuestion(tx, { tenantId, questionId: String(data.questionId ?? ""), author: actor, body: data.body, origin, now });
        return "Answer sent";
      });
      wakeDelivery();
      return jsonOk({ ok: true, message: result });
    }

    if (body.op === "void") {
      const reason = String(data.reason ?? "").trim();
      if (!reason || reason.length > 1000) return jsonError("A void reason is required (maximum 1000 characters)");
      await serializableTransaction(async (tx) => {
        const tenantId = await requireActiveMembership(tx, me);
        const envelope = await tx.envelope.findFirst({ where: { id, tenantId } });
        if (!envelope) throw jsonError("Envelope not found", 404);
        if (["COMPLETED", "VOIDED", "DECLINED", "EXPIRED"].includes(envelope.status)) throw jsonError("This envelope can no longer be voided");
        await tx.envelope.update({ where: { id }, data: { status: "VOIDED", voidedAt: now, voidReason: reason, ...(await datesOnEnd(tx, tenantId, now)) } });
        await tx.envelopeEvent.create({ data: { envelopeId: id, actor, action: "VOIDED", detail: reason, at: now } });
        await tx.auditEvent.create({ data: {
          actor, actorUserId: me.id, tenantId, actorRole: me.role, action: "envelope.voided",
          resource: `envelope:${envelope.publicCode}`, severity: "WARNING", tenantName: me.tenantName, detail: reason, ip,
        } });
        await queueEnvelopeEvent(tx, tenantId, "envelope.voided", {
          code: envelope.publicCode, title: envelope.title, status: "VOIDED", reason,
        });
      });
      wakeDelivery();
      return jsonOk({ ok: true, message: "Envelope voided" });
    }
    if (body.op === "extend") {
      // A new signing deadline, before the current one passes (an expired envelope is sent again instead).
      const until = parseSignBy(data.signBy);
      if (!until || until === "invalid") return jsonError("Choose the new signing deadline");
      const max = now.getTime() + RANGES.deadlineDays.max * DAY_MS;
      if (until.getTime() <= now.getTime() || until.getTime() > max) return jsonError(`The new deadline must be within the next ${RANGES.deadlineDays.max} days`);
      const end = endOfChosenDay(until);
      await serializableTransaction(async (tx) => {
        const tenantId = await requireActiveMembership(tx, me);
        const envelope = await tx.envelope.findFirst({ where: { id, tenantId } });
        if (!envelope) throw jsonError("Envelope not found", 404);
        if (!["SENT", "PARTIALLY_SIGNED"].includes(envelope.status)) throw jsonError("Only documents still being signed have a deadline to extend");
        if (envelope.signingDeadline && envelope.signingDeadline <= now) throw jsonError("The deadline has already passed; send the document again");
        await tx.envelope.update({ where: { id }, data: { signingDeadline: end, deadlineReminders: 0 } });
        await tx.envelopeEvent.create({ data: { envelopeId: id, actor, action: "DEADLINE_CHANGED", at: now,
          detail: `Signing deadline ${envelope.signingDeadline ? `moved from ${envelope.signingDeadline.toISOString()} ` : ""}to ${end.toISOString()}` } });
      });
      return jsonOk({ ok: true, message: "Deadline updated", signingDeadline: end.toISOString() });
    }

    if (body.op === "replaceRecipient") {
      // Someone else in a recipient's place before they acted: a wrong address, or a colleague instead.
      const recipientId = String(data.recipientId ?? "");
      const name = String(data.name ?? "").trim();
      const email = String(data.email ?? "").trim().toLowerCase();
      const reason = String(data.reason ?? "").trim().slice(0, 500);
      if (!recipientId) return jsonError("Choose the recipient to replace");
      if (!name || name.length > 200) return jsonError("Enter the new recipient's name");
      const result = await serializableTransaction(async (tx) => {
        const tenantId = await requireActiveMembership(tx, me);
        const envelope = await tx.envelope.findFirst({ where: { id, tenantId }, include: { recipients: true } });
        if (!envelope) throw jsonError("Envelope not found", 404);
        const recipient = envelope.recipients.find((r) => r.id === recipientId);
        if (!recipient) throw jsonError("Recipient not found", 404);
        try {
          const swapped = await swapRecipient(tx, { ...envelope, createdBy: me }, recipient, { name, email },
            { kind: "REPLACED", actor, reason, origin, now });
          await tx.auditEvent.create({ data: {
            actor, actorUserId: me.id, tenantId, actorRole: me.role, action: "envelope.recipient_replaced",
            resource: `envelope:${envelope.publicCode}`, severity: "INFO", tenantName: me.tenantName, ip,
            detail: `${recipient.email} -> ${email}${reason ? ` (${reason})` : ""}`,
          } });
          return swapped;
        } catch (error) {
          throw error instanceof SwapError ? jsonError(error.message, error.status) : error;
        }
      });
      wakeDelivery();
      return jsonOk({ ok: true, message: result.invited ? `Replaced: ${name} has been sent a new link` : `Replaced: ${name} will be invited when their step's turn comes` });
    }

    if (body.op === "deleteFiles") {
      // "Delete files now": the sender (or an admin) removes the stored files of an ended envelope.
      const envelope = await db.envelope.findFirst({ where: { id, tenantId: me.tenantId }, select: { id: true, status: true, createdById: true } });
      if (!envelope) return jsonError("Envelope not found", 404);
      if (envelope.createdById !== me.id && !["OWNER", "ADMIN"].includes(me.workspaceRole ?? "")) return jsonError("Only the sender or a workspace admin can delete the files", 403);
      const result = await deleteEnvelopeFiles(envelope.id, { now, actor, reason: `Deleted on request by ${actor}` });
      if (!result.deleted) {
        return jsonError(result.reason === "legal hold" ? "A legal hold covers this document; its files cannot be deleted until the hold is released."
          : result.reason === "still being signed" ? "The document is still being signed. Void it first." : "The files were already deleted.", 409);
      }
      await db.auditEvent.create({ data: {
        actor, actorUserId: me.id, tenantId: me.tenantId, actorRole: me.role, action: "envelope.files_deleted",
        resource: `envelope:${id}`, severity: "INFO", tenantName: me.tenantName, detail: "Files deleted on request", ip,
      } }).catch(() => undefined);
      wakeDelivery();
      return jsonOk({ ok: true, message: "Files deleted. The evidence record and verification code are kept." });
    }

    return jsonError("Unsupported operation");
  } catch (error) {
    if (error instanceof Response) return error;
    if (error instanceof EnvelopeActionError) return jsonError(error.message, error.status);
    console.error("[envelopes POST]", error);
    return jsonError("Operation failed", 500);
  }
}
