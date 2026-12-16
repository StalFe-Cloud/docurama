/**
 * The conversation around an envelope, inside the workspace and with its
 * signers:
 *
 * - Team notes: members only. Never shown to signers, the platform admin,
 *   the public API, MCP or the evidence pack. @mentions email teammates of
 *   the same workspace.
 * - Signer questions and the sender's answers: the question reaches the
 *   sender by email (a reply goes to the signer), the answer reaches the
 *   signer by email and on their signing page. The audit trail records that a
 *   question was asked or answered (never the text); the text is exported in
 *   the evidence pack, so an auditor sees what was clarified before signing.
 *
 * All of it is deleted when the envelope's record is anonymised.
 */
import type { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { queueAnswer, queueMentions, queueQuestion } from "@/lib/notify";
import { queueEnvelopeEvent } from "@/lib/webhooks";
import { EnvelopeActionError } from "@/lib/envelope-actions";

type Client = Prisma.TransactionClient | typeof db;

export const NOTE_MAX = 2000;
export const QUESTION_MAX = 1000;
export const ANSWER_MAX = 2000;
/** Unanswered questions one signer may have open at a time. */
export const OPEN_QUESTIONS_MAX = 5;

const sender = { select: { email: true, firstName: true, lastName: true, locale: true } } as const;

function text(value: unknown, max: number, what: string): string {
  const t = typeof value === "string" ? value.replace(/\r\n/g, "\n").trim() : "";
  if (!t) throw new EnvelopeActionError(400, `Write the ${what} first`);
  if (t.length > max) throw new EnvelopeActionError(400, `The ${what} is limited to ${max} characters`);
  return t;
}

// ── Team notes ──────────────────────────────────────────────────────────────

export async function addNote(client: Client, input: {
  tenantId: string; envelopeId: string; author: { id: string; name: string }; body: unknown; mentionIds?: unknown; origin: string; now?: Date;
}): Promise<{ id: string; mentioned: number }> {
  const body = text(input.body, NOTE_MAX, "note");
  const envelope = await client.envelope.findFirst({ where: { id: input.envelopeId, tenantId: input.tenantId }, include: { createdBy: sender } });
  if (!envelope) throw new EnvelopeActionError(404, "Envelope not found");
  if (envelope.anonymisedAt) throw new EnvelopeActionError(409, "This record was anonymised; notes can no longer be added");
  // Only active members of THIS workspace can be mentioned, whatever the client sent.
  const asked = Array.isArray(input.mentionIds) ? input.mentionIds.filter((v): v is string => typeof v === "string").slice(0, 20) : [];
  const members = asked.length
    ? await client.member.findMany({
        where: { tenantId: input.tenantId, status: "ACTIVE", userId: { in: asked, not: input.author.id }, user: { status: "ACTIVE" } },
        select: { user: { select: { id: true, email: true, firstName: true, lastName: true, locale: true } } },
      })
    : [];
  const note = await client.envelopeNote.create({ data: {
    envelopeId: envelope.id, tenantId: input.tenantId, authorId: input.author.id, authorName: input.author.name, body,
    mentions: members.length ? JSON.stringify(members.map((m) => m.user.id)) : null,
    ...(input.now ? { createdAt: input.now } : {}),
  } });
  if (members.length) {
    await queueMentions(client, { tenantId: envelope.tenantId, publicCode: envelope.publicCode, title: envelope.title, createdBy: envelope.createdBy, locale: envelope.locale }, {
      origin: input.origin, createdAt: input.now, author: input.author.name, note: body, members: members.map((m) => m.user),
    });
  }
  return { id: note.id, mentioned: members.length };
}

export async function deleteNote(client: Client, input: { tenantId: string; noteId: string; userId: string; canModerate: boolean }): Promise<void> {
  const note = await client.envelopeNote.findFirst({ where: { id: input.noteId, tenantId: input.tenantId } });
  if (!note) throw new EnvelopeActionError(404, "Note not found");
  if (note.authorId !== input.userId && !input.canModerate) throw new EnvelopeActionError(403, "Only the author or a workspace admin can delete this note");
  await client.envelopeNote.delete({ where: { id: note.id } });
}

// ── Signer questions ────────────────────────────────────────────────────────

/** A signer asks the sender. `recipient` comes from the signing token, never the client. */
export async function askQuestion(client: Prisma.TransactionClient, input: {
  recipient: { id: string; name: string; email: string; role: string };
  envelope: { id: string; tenantId: string; publicCode: string; title: string; status: string; locale: string | null; message?: string | null; signingDeadline?: Date | null;
    createdBy: { email: string; firstName: string | null; lastName: string | null; locale: string | null } };
  body: unknown; origin: string; now: Date;
}): Promise<{ id: string }> {
  const body = text(input.body, QUESTION_MAX, "question");
  if (!["SENT", "PARTIALLY_SIGNED"].includes(input.envelope.status)) throw new EnvelopeActionError(409, "This document is no longer open for questions.");
  if (input.recipient.role === "CC") throw new EnvelopeActionError(403, "Copy recipients cannot ask questions on this document.");
  const open = await client.envelopeMessage.count({ where: { recipientId: input.recipient.id, kind: "QUESTION", answeredAt: null } });
  if (open >= OPEN_QUESTIONS_MAX) throw new EnvelopeActionError(429, "You have several questions waiting for an answer. Please wait for the sender to reply.");
  const question = await client.envelopeMessage.create({ data: {
    envelopeId: input.envelope.id, recipientId: input.recipient.id, kind: "QUESTION", body, authorName: input.recipient.name, createdAt: input.now,
  } });
  await client.envelopeEvent.create({ data: {
    envelopeId: input.envelope.id, actor: input.recipient.name, action: "QUESTION_ASKED", at: input.now,
    detail: `${input.recipient.name} asked the sender a question`,
  } });
  await queueEnvelopeEvent(client, input.envelope.tenantId, "envelope.question", {
    code: input.envelope.publicCode, title: input.envelope.title, status: input.envelope.status,
    recipient: { role: input.recipient.role },
  });
  await queueQuestion(client, input.envelope, { origin: input.origin, createdAt: input.now, signer: input.recipient, question: body });
  return { id: question.id };
}

/** The sender (any member of the workspace) answers; the signer gets it by email and on their page. */
export async function answerQuestion(client: Client, input: {
  tenantId: string; questionId: string; author: string; body: unknown; origin: string; now: Date;
}): Promise<{ id: string }> {
  const body = text(input.body, ANSWER_MAX, "answer");
  const question = await client.envelopeMessage.findFirst({
    where: { id: input.questionId, kind: "QUESTION", envelope: { tenantId: input.tenantId } },
    include: { envelope: { include: { createdBy: sender, recipients: true } } },
  });
  if (!question) throw new EnvelopeActionError(404, "Question not found");
  const envelope = question.envelope;
  if (envelope.anonymisedAt) throw new EnvelopeActionError(409, "This record was anonymised");
  const signer = envelope.recipients.find((r) => r.id === question.recipientId);
  if (!signer) throw new EnvelopeActionError(404, "The person who asked is no longer on this envelope");
  const answer = await client.envelopeMessage.create({ data: {
    envelopeId: envelope.id, recipientId: signer.id, kind: "ANSWER", questionId: question.id, body, authorName: input.author, createdAt: input.now,
  } });
  if (!question.answeredAt) await client.envelopeMessage.update({ where: { id: question.id }, data: { answeredAt: input.now } });
  await client.envelopeEvent.create({ data: {
    envelopeId: envelope.id, actor: input.author, action: "QUESTION_ANSWERED", at: input.now,
    detail: `${input.author} answered ${signer.name}'s question`,
  } });
  // A link only while the signer can still act; afterwards the email carries the answer alone.
  const open = ["SENT", "PARTIALLY_SIGNED"].includes(envelope.status) && !["SIGNED", "APPROVED", "DECLINED", "SKIPPED"].includes(signer.status);
  await queueAnswer(client, envelope, {
    origin: input.origin, createdAt: input.now,
    signer: { name: signer.name, email: signer.email, accessToken: open ? signer.accessToken : null, locale: signer.locale }, answer: body,
  });
  return { id: answer.id };
}

/** Recipients with a question still waiting for an answer (automatic reminders leave them alone). */
export async function recipientsWithOpenQuestions(client: Client, envelopeIds: string[]): Promise<Set<string>> {
  if (!envelopeIds.length) return new Set();
  const rows = await client.envelopeMessage.findMany({
    where: { envelopeId: { in: envelopeIds }, kind: "QUESTION", answeredAt: null }, select: { recipientId: true },
  });
  return new Set(rows.map((r) => r.recipientId));
}

/** One signer's own questions with the answers, for their signing page. */
export async function signerQuestions(client: Client, recipientId: string) {
  const rows = await client.envelopeMessage.findMany({ where: { recipientId }, orderBy: { createdAt: "asc" } });
  return rows.filter((m) => m.kind === "QUESTION").map((q) => ({
    id: q.id, body: q.body, createdAt: q.createdAt.toISOString(),
    answers: rows.filter((a) => a.kind === "ANSWER" && a.questionId === q.id).map((a) => ({ body: a.body, authorName: a.authorName, createdAt: a.createdAt.toISOString() })),
  }));
}
