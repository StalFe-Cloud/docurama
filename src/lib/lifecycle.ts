/**
 * Data lifecycle enforcement (rules in src/lib/retention.ts), run by the
 * background worker beside the signed-PDF upkeep.
 *
 * Every step is idempotent and claims its envelope with a conditional update,
 * so several app instances never act twice. Every action is written to the
 * envelope's ledger (EXPIRED, FILES_DELETED, ANONYMISED) and an active legal
 * hold on the workspace or the envelope pauses deletion and anonymisation.
 *
 * Envelopes from before the lifecycle carry no dates and are left alone until
 * a workspace admin applies the rules to them (applyToEarlierEnvelopes).
 */
import type { Prisma } from "@prisma/client";
import { randomBytes } from "crypto";
import { db } from "@/lib/db";
import { appOrigin } from "@/lib/app-origin";
import { deleteDocumentFile, deleteSealedPdf, isValidDocId } from "@/lib/document-store";
import { mailDate, queueEnvelopeEmails, queueReminders, senderName } from "@/lib/notify";
import { queueEnvelopeEvent } from "@/lib/webhooks";
import { dueNow, parseStepRules } from "@/lib/routing";
import { asLocale } from "@/lib/locale";
import {
  ADOPTION_GRACE_DAYS, CODES_DAYS, DAY_MS, FILES_WARNING_DAYS, MAIL_BODY_DAYS, MAIL_WAIT_MAX_DAYS, SHORTENING_GRACE_DAYS,
  RETENTION_DEFAULTS, UNTIL_DELETED, completedDates, endedDates, normalisePrefs, notBefore, signingDeadlineFor, type RetentionPrefs,
} from "@/lib/retention";

type Client = Prisma.TransactionClient | typeof db;

const ACTIVE = ["SENT", "PARTIALLY_SIGNED"];
const ENDED = ["DECLINED", "VOIDED", "EXPIRED"];

/** The workspace's retention choices, valid for its current plan. */
export async function retentionPrefs(client: Client, tenantId: string): Promise<RetentionPrefs & { planCode: string }> {
  const [prefs, tenant, sub] = await Promise.all([
    client.esignPreferences.findUnique({ where: { tenantId } }),
    client.tenant.findUnique({ where: { id: tenantId }, select: { planCode: true } }),
    client.subscription.findFirst({ where: { tenantId }, orderBy: { renewalAt: "desc" }, select: { planCode: true } }),
  ]);
  const planCode = sub?.planCode ?? tenant?.planCode ?? "STARTER";
  return { ...normalisePrefs(prefs, planCode), planCode };
}

/** Signing deadline for an envelope sent now (the sender's date wins when in range). */
export async function deadlineOnSend(client: Client, tenantId: string, sentAt: Date, chosen?: Date | null): Promise<Date> {
  return signingDeadlineFor(sentAt, await retentionPrefs(client, tenantId), chosen);
}

export async function datesOnCompletion(client: Client, tenantId: string, completedAt: Date) {
  const prefs = await retentionPrefs(client, tenantId);
  return { ...completedDates(completedAt, prefs), attachFiles: prefs.attachFilesToEmail };
}

export async function datesOnEnd(client: Client, tenantId: string, endedAt: Date) {
  return { endedAt, ...endedDates(endedAt, await retentionPrefs(client, tenantId)) };
}

/** Whether an active legal hold covers this envelope (workspace-wide or this one). */
export async function onLegalHold(client: Client, tenantId: string, envelopeId: string): Promise<boolean> {
  const hold = await client.legalHold.findFirst({
    where: { tenantId, status: "ACTIVE", OR: [{ envelopeId: null }, { envelopeId }] },
    select: { id: true },
  });
  return !!hold;
}

/* ── Actions ──────────────────────────────────────────────────────────────── */

export type FilesDeleted = { deleted: true; files: number } | { deleted: false; reason: string };

/**
 * Delete an envelope's files: the uploaded document (its row and fingerprint
 * stay, the seal binds them), the signed document and its earlier revisions,
 * the certificate, drawn signature images and the template text snapshot.
 * The evidence record stays untouched until anonymisation.
 */
export async function deleteEnvelopeFiles(envelopeId: string, opts: { now?: Date; actor?: string; reason: string; force?: boolean }): Promise<FilesDeleted> {
  const now = opts.now ?? new Date();
  const e = await db.envelope.findUnique({
    where: { id: envelopeId },
    select: {
      id: true, tenantId: true, publicCode: true, title: true, status: true, documentId: true, filesDeletedAt: true,
      signedPdfKey: true, certificateKey: true,
      document: { select: { id: true, tenantId: true, storageKey: true, fileDeletedAt: true } },
    },
  });
  if (!e) return { deleted: false, reason: "not found" };
  if (e.filesDeletedAt) return { deleted: false, reason: "already deleted" };
  if (ACTIVE.includes(e.status)) return { deleted: false, reason: "still being signed" };
  if (!opts.force && (await onLegalHold(db, e.tenantId, e.id))) return { deleted: false, reason: "legal hold" };
  // Claim: a second worker (or a double click) does nothing.
  const claimed = await db.envelope.updateMany({ where: { id: e.id, filesDeletedAt: null }, data: { filesDeletedAt: now, signedPdfCheckAt: null } });
  if (!claimed.count) return { deleted: false, reason: "already deleted" };

  let files = 0;
  const sealedKeys = [e.signedPdfKey, e.certificateKey].filter((k): k is string => !!k && k !== "EMBEDDED");
  for (const key of sealedKeys) { await deleteSealedPdf(key); files++; }
  let documentGone = false;
  if (e.document && !e.document.fileDeletedAt) {
    // The upload may back another envelope that still needs it (rare: resent documents).
    const others = await db.envelope.count({ where: { documentId: e.document.id, id: { not: e.id }, filesDeletedAt: null } });
    if (!others && isValidDocId(e.document.id)) {
      await deleteDocumentFile(e.document.id, e.document.tenantId);
      await db.document.update({ where: { id: e.document.id }, data: { fileDeletedAt: now, extractedText: null, detectedFields: null } });
      files++;
      documentGone = true;
    }
  }
  await db.$transaction(async (tx) => {
    await tx.recipient.updateMany({ where: { envelopeId: e.id }, data: { signatureImage: null } });
    await tx.envelope.update({ where: { id: e.id }, data: { signedPdfKey: null, certificateKey: null, contractText: null, filesDeleteAt: null } });
    await tx.envelopeEvent.create({ data: {
      envelopeId: e.id, actor: opts.actor ?? "Docurama", action: "FILES_DELETED", at: now,
      detail: `${opts.reason}. Deleted: ${[documentGone ? "the uploaded document" : null, e.signedPdfKey ? "the signed document" : null,
        e.certificateKey && e.certificateKey !== "EMBEDDED" ? "the signature certificate" : null, "signature images"].filter(Boolean).join(", ")}. ` +
        "Fingerprints, the seal and the evidence record are kept.",
    } });
    await queueEnvelopeEvent(tx, e.tenantId, "envelope.files_deleted", { code: e.publicCode, title: e.title, status: e.status, deletedAt: now.toISOString() });
  });
  return { deleted: true, files };
}

/**
 * Remove personal data from the evidence record. What stays: the code, dates,
 * statuses, roles, document and signature hashes, the seal digest, the RFC
 * 3161 timestamp and the ledger entry, so verification still answers
 * "sealed on <date> by N signers" and an uploaded certificate still checks.
 */
export async function anonymiseEnvelope(envelopeId: string, opts: { now?: Date; force?: boolean } = {}): Promise<boolean> {
  const now = opts.now ?? new Date();
  const e = await db.envelope.findUnique({
    where: { id: envelopeId },
    select: { id: true, tenantId: true, publicCode: true, status: true, anonymisedAt: true, filesDeletedAt: true, documentId: true },
  });
  if (!e || e.anonymisedAt || ACTIVE.includes(e.status)) return false;
  if (!opts.force && (await onLegalHold(db, e.tenantId, e.id))) return false;
  if (!e.filesDeletedAt) {
    const gone = await deleteEnvelopeFiles(e.id, { now, reason: "Evidence retention period ended", force: opts.force });
    if (!gone.deleted && gone.reason !== "already deleted") return false;
  }
  return db.$transaction(async (tx) => {
    const claimed = await tx.envelope.updateMany({ where: { id: e.id, anonymisedAt: null }, data: { anonymisedAt: now } });
    if (!claimed.count) return false;
    const recipients = await tx.recipient.findMany({ where: { envelopeId: e.id }, orderBy: { order: "asc" }, select: { id: true, role: true, order: true } });
    const label = new Map<string, string>();
    for (const r of recipients) {
      const name = `${r.role === "CC" ? "Copy recipient" : r.role === "APPROVER" ? "Approver" : "Signer"} ${r.order}`;
      label.set(r.id, name);
      await tx.recipient.update({ where: { id: r.id }, data: {
        name, email: `anonymised-${r.order}@invalid`, signatureImage: null, signatureFont: null, phone: null,
        accessToken: `anon_${randomBytes(24).toString("base64url")}`,
      } });
    }
    await tx.signerChallenge.deleteMany({ where: { recipient: { envelopeId: e.id } } });
    // The conversation around the envelope (src/lib/envelope-conversation.ts) is personal data too.
    await tx.envelopeNote.deleteMany({ where: { envelopeId: e.id } });
    await tx.envelopeMessage.deleteMany({ where: { envelopeId: e.id } });
    const events = await tx.envelopeEvent.findMany({ where: { envelopeId: e.id }, select: { id: true, actor: true } });
    for (const ev of events) {
      await tx.envelopeEvent.update({ where: { id: ev.id }, data: { actor: ev.actor === "Docurama" ? "Docurama" : "Participant", detail: null, ipHash: null } });
    }
    await tx.envelope.update({ where: { id: e.id }, data: {
      title: `Anonymised document ${e.publicCode}`, titleLower: "", message: null, fields: null, contractText: null,
      sealManifest: null, voidReason: null, anonymiseAt: null,
    } });
    if (e.documentId) await tx.document.updateMany({ where: { id: e.documentId }, data: { filename: "document.pdf", extractedText: null, detectedFields: null } });
    await tx.envelopeEvent.create({ data: {
      envelopeId: e.id, actor: "Docurama", action: "ANONYMISED", at: now,
      detail: "Evidence retention period ended: names, emails, phone numbers, network data, field values, questions, team notes and the title were removed. The code, dates, hashes, seal digest, timestamp and ledger entry are kept.",
    } });
    await queueEnvelopeEvent(tx, e.tenantId, "envelope.anonymised", { code: e.publicCode, title: `Anonymised document ${e.publicCode}`, status: e.status, anonymisedAt: now.toISOString() });
    return true;
  });
}

/** Expire one envelope whose deadline passed. */
async function expireEnvelope(envelopeId: string, now: Date, origin: string): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const e = await tx.envelope.findUnique({
      where: { id: envelopeId },
      include: { createdBy: { select: { email: true, firstName: true, lastName: true, locale: true } } },
    });
    if (!e || !ACTIVE.includes(e.status) || !e.signingDeadline || e.signingDeadline > now) return false;
    const dates = await datesOnEnd(tx, e.tenantId, now);
    const claimed = await tx.envelope.updateMany({ where: { id: e.id, status: { in: ACTIVE } }, data: { status: "EXPIRED", ...dates } });
    if (!claimed.count) return false;
    await tx.envelopeEvent.create({ data: {
      envelopeId: e.id, actor: "Docurama", action: "EXPIRED", at: now,
      detail: `Signing deadline ${e.signingDeadline.toISOString()} passed before every signer completed; signing links no longer work.`,
    } });
    await queueEnvelopeEvent(tx, e.tenantId, "envelope.expired", { code: e.publicCode, title: e.title, status: "EXPIRED", deadline: e.signingDeadline.toISOString() });
    await queueEnvelopeEmails(tx, {
      tenantId: e.tenantId, origin, createdAt: now,
      emails: [{
        kind: "expired", to: e.createdBy.email, link: `${origin}/documents?code=${encodeURIComponent(e.publicCode)}`, locale: asLocale(e.createdBy.locale),
        vars: { "recipient.name": senderName(e.createdBy), "recipient.email": e.createdBy.email, "document.title": e.title, "document.code": e.publicCode },
      }],
    });
    return true;
  });
}

/* ── The worker pass ───────────────────────────────────────────────────────── */

/**
 * The platform defaults, listed in Admin → Compliance → Retention so the
 * register shows what the worker actually enforces (scope "lifecycle:…").
 * Workspaces adjust the envelope rules within their plan in Settings.
 */
export const LIFECYCLE_POLICIES: { scope: string; name: string; days: number; disposition: "DELETE" | "ANONYMIZE" }[] = [
  { scope: "lifecycle:signed-files", name: "Signed files (workspace default, 1 day to until deleted by plan)", days: RETENTION_DEFAULTS.signedFilesDays, disposition: "DELETE" },
  { scope: "lifecycle:ended-files", name: "Files of declined, voided or expired envelopes", days: RETENTION_DEFAULTS.endedFilesDays, disposition: "DELETE" },
  { scope: "lifecycle:evidence", name: "Evidence records of completed envelopes (5 or 10 years)", days: RETENTION_DEFAULTS.evidenceYears * 365, disposition: "ANONYMIZE" },
  { scope: "lifecycle:ended-evidence", name: "Evidence records of unsigned envelopes (1 to 5 years)", days: RETENTION_DEFAULTS.endedEvidenceYears * 365, disposition: "ANONYMIZE" },
  { scope: "lifecycle:uploads", name: "Uploads never attached to an envelope", days: 1, disposition: "DELETE" },
  { scope: "lifecycle:codes", name: "One-time signing codes after the envelope ends", days: CODES_DAYS, disposition: "DELETE" },
  { scope: "lifecycle:mail", name: "Email bodies in the outbox (delivery log kept)", days: MAIL_BODY_DAYS, disposition: "DELETE" },
];

let policiesListed = false;
export async function ensureLifecyclePolicies(): Promise<void> {
  if (policiesListed) return;
  const present = new Set((await db.retentionPolicy.findMany({ where: { scope: { startsWith: "lifecycle:" } }, select: { scope: true } })).map((p) => p.scope));
  for (const p of LIFECYCLE_POLICIES) {
    if (!present.has(p.scope)) await db.retentionPolicy.create({ data: { name: p.name, scope: p.scope, retentionDays: p.days, disposition: p.disposition, status: "ACTIVE" } });
  }
  policiesListed = true;
}

export type LifecycleResult = {
  deadlineReminders: number; expired: number; filesWarned: number; filesDeleted: number;
  draftsDeleted: number; anonymised: number; mailBodiesCleared: number; codesPurged: number;
};

export async function runLifecyclePass(opts: { now?: Date; limit?: number; origin?: string } = {}): Promise<LifecycleResult> {
  const now = opts.now ?? new Date();
  const limit = opts.limit ?? 25;
  const origin = opts.origin ?? appOrigin();
  const out: LifecycleResult = { deadlineReminders: 0, expired: 0, filesWarned: 0, filesDeleted: 0, draftsDeleted: 0, anonymised: 0, mailBodiesCleared: 0, codesPurged: 0 };

  // 1. Deadline reminders, 3 days and 1 day before, to the people whose turn it is.
  const soon = await db.envelope.findMany({
    where: { status: { in: ACTIVE }, signingDeadline: { gt: now, lte: new Date(now.getTime() + 3 * DAY_MS) }, deadlineReminders: { lt: 2 } },
    include: { recipients: true, createdBy: { select: { email: true, firstName: true, lastName: true, locale: true } } },
    take: limit,
  });
  for (const e of soon) {
    const left = e.signingDeadline!.getTime() - now.getTime();
    const stage = left <= DAY_MS ? 2 : 1;
    if (e.deadlineReminders >= stage) continue;
    // Only the people whose turn it is (src/lib/routing.ts): later steps were not invited yet.
    const turn = dueNow(e.recipients, parseStepRules(e.stepRules));
    const sent = await db.$transaction(async (tx) => {
      const claimed = await tx.envelope.updateMany({ where: { id: e.id, deadlineReminders: e.deadlineReminders }, data: { deadlineReminders: stage } });
      if (!claimed.count) return 0;
      const n = await queueReminders(tx, e, turn, { origin, createdAt: now });
      if (n) await tx.envelopeEvent.create({ data: { envelopeId: e.id, actor: "Docurama", action: "REMINDED", at: now,
        detail: `Deadline reminder (${stage === 2 ? "1 day" : "3 days"} before ${e.signingDeadline!.toISOString()}): ${n} email(s) queued` } });
      return n;
    });
    out.deadlineReminders += sent;
  }

  // 2. Expire envelopes past their deadline.
  const late = await db.envelope.findMany({ where: { status: { in: ACTIVE }, signingDeadline: { lte: now } }, select: { id: true }, take: limit });
  for (const e of late) if (await expireEnvelope(e.id, now, origin)) out.expired++;

  // 3. Warn the sender 2 days before files go, when the period was 30 days or more.
  const warn = await db.envelope.findMany({
    where: { filesDeletedAt: null, filesWarnedAt: null, status: "COMPLETED", filesDeleteAt: { gt: now, lte: new Date(now.getTime() + FILES_WARNING_DAYS * DAY_MS) } },
    include: { createdBy: { select: { email: true, firstName: true, lastName: true, locale: true } } },
    take: limit,
  });
  for (const e of warn) {
    const period = e.completedAt ? e.filesDeleteAt!.getTime() - e.completedAt.getTime() : 0;
    const claimed = await db.envelope.updateMany({ where: { id: e.id, filesWarnedAt: null }, data: { filesWarnedAt: now } });
    if (!claimed.count || period < 30 * DAY_MS) continue;
    await queueEnvelopeEmails(db, {
      tenantId: e.tenantId, origin, createdAt: now,
      emails: [{
        kind: "files", to: e.createdBy.email, link: `${origin}/documents?code=${encodeURIComponent(e.publicCode)}`, locale: asLocale(e.createdBy.locale),
        vars: { "recipient.name": senderName(e.createdBy), "recipient.email": e.createdBy.email, "document.title": e.title,
          "document.code": e.publicCode, "files.until": mailDate(e.filesDeleteAt!, asLocale(e.createdBy.locale)) },
      }],
    });
    out.filesWarned++;
  }

  // 4. Delete files (drafts: the whole draft). Completion mail still queued with attachments is waited for, up to 3 days.
  const doomed = await db.envelope.findMany({
    where: { filesDeletedAt: null, filesDeleteAt: { lte: now }, status: { notIn: ACTIVE } },
    select: { id: true, status: true, tenantId: true, filesDeleteAt: true },
    orderBy: { filesDeleteAt: "asc" }, take: limit,
  });
  for (const e of doomed) {
    if (e.status === "DRAFT") {
      if (await onLegalHold(db, e.tenantId, e.id)) continue;
      const draft = await db.envelope.findUnique({ where: { id: e.id }, select: { documentId: true, document: { select: { tenantId: true } } } });
      const gone = await db.envelope.deleteMany({ where: { id: e.id, status: "DRAFT" } });
      if (gone.count && draft?.documentId) {
        const others = await db.envelope.count({ where: { documentId: draft.documentId } });
        if (!others && draft.document) {
          await deleteDocumentFile(draft.documentId, draft.document.tenantId);
          await db.document.delete({ where: { id: draft.documentId } }).catch(() => undefined);
        }
      }
      if (gone.count) out.draftsDeleted++;
      continue;
    }
    const waiting = await db.mailOutbox.count({ where: { status: "QUEUED", attachments: { contains: e.id } } });
    if (waiting && now.getTime() - e.filesDeleteAt!.getTime() < MAIL_WAIT_MAX_DAYS * DAY_MS) continue;
    const r = await deleteEnvelopeFiles(e.id, { now, reason: "Retention period for files ended" });
    if (r.deleted) out.filesDeleted++;
  }

  // 5. Anonymise records whose evidence period ended.
  const old = await db.envelope.findMany({
    where: { anonymisedAt: null, anonymiseAt: { lte: now }, status: { notIn: ACTIVE } },
    select: { id: true }, orderBy: { anonymiseAt: "asc" }, take: limit,
  });
  for (const e of old) if (await anonymiseEnvelope(e.id, { now })) out.anonymised++;

  // 6. Email bodies (they hold signing links) cleared after 90 days; the delivery log stays.
  const cleared = await db.mailOutbox.updateMany({
    where: { bodyClearedAt: null, status: { in: ["SENT", "FAILED"] }, createdAt: { lte: new Date(now.getTime() - MAIL_BODY_DAYS * DAY_MS) } },
    data: { bodyText: "", bodyHtml: null, linkUrl: null, attachments: null, bodyClearedAt: now },
  });
  out.mailBodiesCleared = cleared.count;

  // 7. Signing codes and sessions of envelopes that ended more than 30 days ago.
  const cutoff = new Date(now.getTime() - CODES_DAYS * DAY_MS);
  const purged = await db.signerChallenge.deleteMany({ where: { recipient: { envelope: { OR: [
    { status: "COMPLETED", completedAt: { lte: cutoff } },
    { status: { in: ENDED }, endedAt: { lte: cutoff } },
  ] } } } });
  out.codesPurged = purged.count;

  await ensureLifecyclePolicies().catch(() => undefined);
  await db.retentionPolicy.updateMany({ where: { status: "ACTIVE", scope: { startsWith: "lifecycle:" } }, data: { lastSweepAt: now } }).catch(() => undefined);
  return out;
}

/* ── Workspace actions ─────────────────────────────────────────────────────── */

/**
 * Bring envelopes from before the lifecycle under the current rules. Nothing
 * is deleted sooner than 7 days from now; active envelopes get a deadline of
 * at least 7 days.
 */
export async function applyToEarlierEnvelopes(tenantId: string, now = new Date()): Promise<number> {
  const prefs = await retentionPrefs(db, tenantId);
  const floor = new Date(now.getTime() + ADOPTION_GRACE_DAYS * DAY_MS);
  let changed = 0;
  const legacy = await db.envelope.findMany({
    where: { tenantId, anonymiseAt: null, anonymisedAt: null, signingDeadline: null, status: { not: "DRAFT" } },
    select: { id: true, status: true, createdAt: true, completedAt: true, voidedAt: true },
  });
  for (const e of legacy) {
    let data: Prisma.EnvelopeUpdateInput;
    if (ACTIVE.includes(e.status)) {
      data = { signingDeadline: notBefore(signingDeadlineFor(e.createdAt, prefs), floor) };
    } else if (e.status === "COMPLETED") {
      const d = completedDates(e.completedAt ?? e.createdAt, prefs);
      data = { filesDeleteAt: d.filesDeleteAt ? notBefore(d.filesDeleteAt, floor) : null, anonymiseAt: notBefore(d.anonymiseAt, floor) };
    } else if (ENDED.includes(e.status)) {
      const at = e.voidedAt ?? e.createdAt;
      const d = endedDates(at, prefs);
      data = { endedAt: at, filesDeleteAt: notBefore(d.filesDeleteAt!, floor), anonymiseAt: notBefore(d.anonymiseAt, floor) };
    } else continue;
    await db.envelope.update({ where: { id: e.id }, data });
    changed++;
  }
  return changed;
}

/**
 * A changed signed-files or evidence period applies to completed envelopes
 * whose files are still stored: a longer period keeps them longer at once, a
 * shorter one never deletes sooner than 2 days from now.
 */
export async function recomputeAfterSettingsChange(tenantId: string, before: RetentionPrefs, after: RetentionPrefs, now = new Date()): Promise<number> {
  if (before.signedFilesDays === after.signedFilesDays && before.evidenceYears === after.evidenceYears &&
      before.endedFilesDays === after.endedFilesDays && before.endedEvidenceYears === after.endedEvidenceYears) return 0;
  const floor = new Date(now.getTime() + SHORTENING_GRACE_DAYS * DAY_MS);
  const managed = await db.envelope.findMany({
    where: { tenantId, anonymisedAt: null, anonymiseAt: { not: null }, status: { in: ["COMPLETED", ...ENDED] } },
    select: { id: true, status: true, completedAt: true, endedAt: true, filesDeletedAt: true },
  });
  let changed = 0;
  for (const e of managed) {
    const d = e.status === "COMPLETED" ? completedDates(e.completedAt ?? now, after) : endedDates(e.endedAt ?? now, after);
    const data: Prisma.EnvelopeUpdateInput = { anonymiseAt: notBefore(d.anonymiseAt, floor) };
    if (!e.filesDeletedAt) {
      data.filesDeleteAt = d.filesDeleteAt ? notBefore(d.filesDeleteAt, floor) : null;
      data.filesWarnedAt = null;
    }
    await db.envelope.update({ where: { id: e.id }, data });
    changed++;
  }
  return changed;
}

export { UNTIL_DELETED };
