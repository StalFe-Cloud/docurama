"use client";

/**
 * The conversation around an envelope, in the sender's drawer:
 * a reminder with an optional personal note (and suggested wording built
 * from the envelope's facts, no AI), the signers' questions with an answer
 * box, and team notes with @mentions. Server rules live in
 * src/lib/envelope-actions.ts and src/lib/envelope-conversation.ts.
 */

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Bell, Lock, MessageCircleQuestion, Sparkles, StickyNote, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { apiPost, type ApiError } from "@/lib/client";
import { fmtDate } from "@/components/portal/shared";
import { useI18n } from "@/lib/i18n";

export type EnvelopeQuestion = {
  id: string; recipientId: string; authorName: string; body: string; createdAt: string; answeredAt: string | null;
  answers: { id: string; authorName: string; body: string; createdAt: string }[];
};
export type EnvelopeNoteRow = { id: string; authorName: string; body: string; createdAt: string; canDelete: boolean };
export type WorkspaceMember = { id: string; name: string };

const call = (vars: { op: string; id: string; data?: Record<string, unknown> }) =>
  apiPost<{ ok: boolean; message?: string } & Record<string, unknown>>("/api/workspace/envelopes", vars);

// ── Reminder with a personal note ─────────────────────────────────────────────

export function ReminderComposer({ envelopeId, lastRemindedAt, onDone }: { envelopeId: string; lastRemindedAt: string | null; onDone: () => void }) {
  const { tr } = useI18n();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState("");
  const [to, setTo] = useState<string[]>([]);
  const [busy, setBusy] = useState<"suggest" | "send" | null>(null);
  const pausedUntil = lastRemindedAt ? new Date(new Date(lastRemindedAt).getTime() + 6 * 3_600_000) : null;
  const paused = !!pausedUntil && pausedUntil.getTime() > Date.now();

  const suggest = async () => {
    setBusy("suggest");
    try {
      const res = await call({ op: "remind.suggest", id: envelopeId });
      setMessage(String(res.text ?? ""));
      setTo(Array.isArray(res.to) ? (res.to as string[]) : []);
    } catch (err) {
      toast.error((err as ApiError).message);
    } finally {
      setBusy(null);
    }
  };

  const send = async () => {
    setBusy("send");
    try {
      const res = await call({ op: "remind", id: envelopeId, data: { message } });
      toast.success(res.message ?? tr("Reminder queued"));
      setOpen(false);
      setMessage("");
      onDone();
    } catch (err) {
      toast.error((err as ApiError).message);
    } finally {
      setBusy(null);
    }
  };

  if (!open) {
    return (
      <div className="space-y-1">
        <Button className="h-11 w-full" disabled={paused} onClick={() => setOpen(true)}>
          <Bell className="h-4 w-4" aria-hidden />{" "}{tr("Send a reminder")}
        </Button>
        {paused && pausedUntil && (
          <p className="text-center text-xs text-muted-foreground">{tr("Next manual reminder possible from {time}", { time: fmtDate(pausedUntil.toISOString(), true) })}</p>
        )}
      </div>
    );
  }

  return (
    <section className="space-y-2 rounded-lg border p-3" aria-label={tr("Send a reminder")}>
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor="reminder-message" className="text-sm font-medium">{tr("Personal note (optional)")}</Label>
        <Button type="button" variant="ghost" size="sm" disabled={busy !== null} onClick={() => void suggest()}>
          <Sparkles className="h-3.5 w-3.5" aria-hidden />{" "}{tr("Suggest wording")}
        </Button>
      </div>
      <Textarea id="reminder-message" value={message} onChange={(e) => setMessage(e.target.value)} maxLength={500} rows={4}
        placeholder={tr("Added to the reminder email. Leave empty to send the standard reminder.")} />
      <p className="text-xs text-muted-foreground">
        {to.length ? tr("Goes by email to {names}, whose turn it is.", { names: to.join(", ") }) : tr("Goes by email to whoever's turn it is.")}{" "}
        {tr("Suggested wording uses the deadline and signing progress only; nothing leaves Docurama.")}{" "}
        <span className="tabular-nums">{message.length}/500</span>
      </p>
      <div className="flex gap-2">
        <Button className="flex-1" disabled={busy !== null} onClick={() => void send()}>
          <Bell className="h-4 w-4" aria-hidden />{" "}{busy === "send" ? tr("Sending…") : tr("Send reminder")}
        </Button>
        <Button variant="outline" onClick={() => setOpen(false)}>{tr("Cancel")}</Button>
      </div>
    </section>
  );
}

// ── Signer questions ──────────────────────────────────────────────────────────

export function SignerQuestionsPanel({ envelopeId, questions, onDone }: { envelopeId: string; questions: EnvelopeQuestion[]; onDone: () => void }) {
  const { tr } = useI18n();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  if (!questions.length) return null;

  const answer = async (questionId: string) => {
    const body = (drafts[questionId] ?? "").trim();
    if (!body) return;
    setBusy(questionId);
    try {
      const res = await call({ op: "answer", id: envelopeId, data: { questionId, body } });
      toast.success(res.message ?? tr("Answer sent"));
      setDrafts((d) => ({ ...d, [questionId]: "" }));
      onDone();
    } catch (err) {
      toast.error((err as ApiError).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="space-y-3" aria-label={tr("Questions from signers")}>
      <h3 className="flex items-center gap-1.5 text-sm font-semibold">
        <MessageCircleQuestion className="h-4 w-4 text-primary" aria-hidden /> {tr("Questions from signers")}
      </h3>
      <ol className="space-y-3">
        {questions.map((q) => (
          <li key={q.id} className="space-y-2 rounded-lg border p-3 text-sm">
            <p className="text-xs text-muted-foreground">{q.authorName} · {fmtDate(q.createdAt, true)}</p>
            <p className="whitespace-pre-wrap">{q.body}</p>
            {q.answers.map((a) => (
              <p key={a.id} className="whitespace-pre-wrap rounded-md border-l-2 border-primary bg-primary/5 px-3 py-2">
                <span className="block text-xs text-muted-foreground">{a.authorName} · {fmtDate(a.createdAt, true)}</span>
                {a.body}
              </p>
            ))}
            <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void answer(q.id); }}>
              <Label htmlFor={`answer-${q.id}`} className="sr-only">{tr("Your answer")}</Label>
              <Textarea id={`answer-${q.id}`} rows={2} maxLength={2000} value={drafts[q.id] ?? ""}
                onChange={(e) => setDrafts((d) => ({ ...d, [q.id]: e.target.value }))}
                placeholder={q.answers.length ? tr("Add to your answer") : tr("Your answer, emailed to {name} and shown on their signing page", { name: q.authorName })} />
              <Button type="submit" size="sm" disabled={busy === q.id || !(drafts[q.id] ?? "").trim()}>
                {busy === q.id ? tr("Sending…") : q.answers.length ? tr("Send") : tr("Answer")}
              </Button>
            </form>
          </li>
        ))}
      </ol>
    </section>
  );
}

// ── Team notes with @mentions ─────────────────────────────────────────────────

export function TeamNotes({ envelopeId, notes, members, onDone }: { envelopeId: string; notes: EnvelopeNoteRow[]; members: WorkspaceMember[]; onDone: () => void }) {
  const { tr } = useI18n();
  const [body, setBody] = useState("");
  const [mentioned, setMentioned] = useState<WorkspaceMember[]>([]);
  const [busy, setBusy] = useState(false);
  // "@ali" at the end of the text: suggest matching teammates.
  const query = /(?:^|\s)@([\p{L}\p{N}.'-]*)$/u.exec(body)?.[1]?.toLowerCase() ?? null;
  const matches = useMemo(
    () => (query === null ? [] : members.filter((m) => m.name.toLowerCase().includes(query) && !mentioned.some((x) => x.id === m.id)).slice(0, 5)),
    [query, members, mentioned],
  );

  const pick = (m: WorkspaceMember) => {
    setBody((b) => b.replace(/@([\p{L}\p{N}.'-]*)$/u, `@${m.name} `));
    setMentioned((list) => [...list, m]);
  };

  const add = async () => {
    const text = body.trim();
    if (!text) return;
    setBusy(true);
    try {
      // Only names still present in the text count as mentions.
      const ids = mentioned.filter((m) => text.includes(`@${m.name}`)).map((m) => m.id);
      const res = await call({ op: "note.add", id: envelopeId, data: { body: text, mentions: ids } });
      toast.success(res.message ?? tr("Note added"));
      setBody("");
      setMentioned([]);
      onDone();
    } catch (err) {
      toast.error((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (noteId: string) => {
    try {
      await call({ op: "note.delete", id: envelopeId, data: { noteId } });
      onDone();
    } catch (err) {
      toast.error((err as ApiError).message);
    }
  };

  return (
    <section className="space-y-3" aria-label={tr("Team notes")}>
      <h3 className="flex items-center gap-1.5 text-sm font-semibold">
        <StickyNote className="h-4 w-4 text-primary" aria-hidden /> {tr("Team notes")}
      </h3>
      <p className="flex items-center gap-1 text-xs text-muted-foreground"><Lock className="h-3 w-3" aria-hidden /> {tr("Only your workspace sees these: never the signers, the evidence pack or the API.")}</p>
      {notes.length > 0 && (
        <ol className="space-y-2">
          {notes.map((n) => (
            <li key={n.id} className="rounded-lg border border-dashed p-3 text-sm">
              <div className="flex items-start justify-between gap-2">
                <p className="text-xs text-muted-foreground">{n.authorName} · {fmtDate(n.createdAt, true)}</p>
                {n.canDelete && (
                  <button type="button" onClick={() => void remove(n.id)} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive" aria-label={tr("Delete note")}>
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
                  </button>
                )}
              </div>
              <p className="mt-1 whitespace-pre-wrap">{n.body}</p>
            </li>
          ))}
        </ol>
      )}
      <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <Label htmlFor="team-note" className="sr-only">{tr("New team note")}</Label>
        <div className="relative">
          <Textarea id="team-note" rows={2} maxLength={2000} value={body} onChange={(e) => setBody(e.target.value)}
            placeholder={members.length ? tr("Write a note. Type @ to mention a teammate.") : tr("Write a note for your team.")} />
          {matches.length > 0 && (
            <ul className="absolute left-2 top-full z-10 mt-1 w-56 overflow-hidden rounded-md border bg-popover shadow-md" role="listbox" aria-label={tr("Teammates")}>
              {matches.map((m) => (
                <li key={m.id}>
                  <button type="button" role="option" aria-selected={false} onClick={() => pick(m)} className="w-full px-3 py-1.5 text-left text-sm hover:bg-muted">{m.name}</button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <Button type="submit" size="sm" variant="outline" disabled={busy || !body.trim()}>{busy ? tr("Saving…") : tr("Add note")}</Button>
      </form>
    </section>
  );
}
