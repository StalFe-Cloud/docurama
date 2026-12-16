"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Ban, BellRing, CalendarClock, Check, Eye, FileCheck2, Lock, MailCheck, MessageCircle, MessageCircleQuestion, Search, ShieldCheck, Sparkles, StickyNote, Undo2, UserRound, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { STATUS_LABEL, STATUS_TONE, initials, type Envelope, type EventAction } from "./data";
import { usePlayground } from "./store";

/** One icon per recorded event, as in the portal's envelope history. */
const EVENT_ICON: Record<EventAction, typeof Check> = {
  SENT: MailCheck, VIEWED: Eye, TURN: UserRound, SIGNED: Check, SEALED: ShieldCheck,
  REMINDED: BellRing, DEADLINE_CHANGED: CalendarClock, DECLINED: XCircle, VOIDED: Ban,
  QUESTION_ASKED: MessageCircleQuestion, QUESTION_ANSWERED: MessageCircle,
};

type Mode = "reminder" | "answer" | "note";

export function DocumentsTab() {
  const { state, select } = usePlayground();
  const [query, setQuery] = useState("");
  const [mobileDetail, setMobileDetail] = useState(false);
  const selected = state.envelopes.find((e) => e.id === state.selectedId) ?? state.envelopes[0];

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? state.envelopes.filter((e) => `${e.title} ${e.code} ${e.signers.map((s) => s.name).join(" ")}`.toLowerCase().includes(q)) : state.envelopes;
  }, [query, state.envelopes]);

  return (
    <div className="grid h-full min-h-0 grid-cols-1 md:grid-cols-[17rem_minmax(0,1fr)]">
      {/* Envelope list */}
      <aside className={cn("min-h-0 flex-col border-r", mobileDetail ? "hidden md:flex" : "flex")} aria-label="Envelopes">
        <label className="relative m-3">
          <span className="sr-only">Search envelopes</span>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by title, code or signer"
            className="h-8 w-full rounded-lg border bg-background pl-8 pr-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {list.length === 0 && <li className="px-4 py-6 text-center text-xs text-muted-foreground">No envelope matches "{query}".</li>}
          {list.map((e) => {
            const last = e.thread[e.thread.length - 1];
            const active = e.id === selected.id;
            return (
              <li key={e.id}>
                <button
                  type="button"
                  onClick={() => { select(e.id); setMobileDetail(true); }}
                  className={cn(
                    "flex w-full items-start gap-2.5 border-l-2 px-3 py-2.5 text-left transition-colors",
                    active ? "border-primary bg-primary/5" : "border-transparent hover:bg-muted/60",
                  )}
                >
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold text-foreground">
                    {initials(e.signers.find((s) => s.status !== "SIGNED")?.name ?? e.signers[0].name)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={cn("block truncate text-xs", e.unread ? "font-semibold" : "font-medium")}>{e.title}</span>
                    <span className="block truncate text-[11px] text-muted-foreground">{last.text}</span>
                  </span>
                  <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", STATUS_TONE[e.status])} title={STATUS_LABEL[e.status]} aria-label={STATUS_LABEL[e.status]} />
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      <section className={cn("min-h-0 flex-col", mobileDetail ? "flex" : "hidden md:flex")} aria-label={selected.title}>
        <EnvelopeDetail key={selected.id} env={selected} onBack={() => setMobileDetail(false)} />
      </section>
    </div>
  );
}

function EnvelopeDetail({ env, onBack }: { env: Envelope; onBack: () => void }) {
  const { remind, suggest, answer, addNote, extend, voidEnvelope, verify } = usePlayground();
  const [notice, setNotice] = useState<string | null>(null);
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const openQuestion = env.questions.find((q) => !q.answer);
  const [mode, setMode] = useState<Mode>(openQuestion ? "answer" : "reminder");
  const [draft, setDraft] = useState("");
  const timelineRef = useRef<HTMLOListElement>(null);
  const active = env.status === "SENT" || env.status === "PARTIALLY_SIGNED";
  const turn = env.signers.find((s) => s.status !== "SIGNED");

  // Scroll the timeline itself, never the page.
  useEffect(() => {
    const el = timelineRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [env.thread.length]);

  const sendReminder = () => {
    const refused = remind(env.id, draft);
    setNotice(refused ?? `Reminder queued: ${turn?.name} gets an email with their signing link${draft.trim() ? " and your note" : ""}.`);
    if (!refused) setDraft("");
  };
  const submit = () => {
    const text = draft.trim();
    if (mode === "reminder") return sendReminder();
    if (!text) return;
    if (mode === "answer" && openQuestion) {
      answer(env.id, openQuestion.id, text);
      setNotice(`Answer sent: ${openQuestion.by} gets it by email and on their signing page.`);
    } else if (mode === "note") {
      addNote(env.id, text);
      setNotice("Note saved. Only your workspace sees it.");
    }
    setDraft("");
  };

  return (
    <>
      <header className="flex items-center gap-2 border-b px-4 py-2.5">
        <button type="button" onClick={onBack} className="rounded-md p-1 text-muted-foreground hover:bg-muted md:hidden" aria-label="Back to envelopes">
          <ArrowLeft className="h-4 w-4" aria-hidden />
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{env.title}</p>
          <p className="truncate text-[11px] text-muted-foreground">
            <span className="font-mono">{env.code}</span> · {env.pages} pages{active && <> · sign by {env.deadline}</>}
          </p>
        </div>
        <span className="hidden shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium sm:inline-flex">
          <span className={cn("h-1.5 w-1.5 rounded-full", STATUS_TONE[env.status])} aria-hidden />
          {STATUS_LABEL[env.status]}
        </span>
      </header>

      {/* Recipients in signing order */}
      <ol className="flex flex-wrap gap-1.5 border-b px-4 py-2" aria-label="Signing order">
        {env.signers.map((s, i) => (
          <li key={s.email} className="inline-flex items-center gap-1 rounded-md bg-muted px-2 py-0.5 text-[11px]">
            {env.signers.length > 1 && <span className="text-muted-foreground">{i + 1}.</span>}
            <span className="font-medium">{s.name}</span>
            <span className={cn(s.status === "SIGNED" ? "text-primary" : "text-muted-foreground")}>
              {s.status === "SIGNED" ? "signed" : s === turn && active ? (s.status === "VIEWED" ? "opened, to sign" : "to sign") : s.status === "VIEWED" ? "opened" : "waiting"}
            </span>
          </li>
        ))}
      </ol>

      {/* Envelope history: what the audit trail records */}
      <ol ref={timelineRef} className="min-h-0 flex-1 space-y-2 overflow-y-auto bg-muted/20 px-4 py-4" aria-live="polite" aria-label="Envelope history">
        {env.thread.map((item) => {
          const Icon = EVENT_ICON[item.action];
          return (
            <li key={item.id} className="flex items-start gap-2.5 motion-safe:animate-in motion-safe:fade-in">
              <span className={cn(
                "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border bg-background",
                item.action === "SIGNED" || item.action === "SEALED" ? "text-primary" : item.action === "DECLINED" || item.action === "VOIDED" ? "text-rose-600" : "text-muted-foreground",
              )}>
                <Icon className="h-3 w-3" aria-hidden />
              </span>
              <span className="min-w-0 flex-1 text-xs leading-relaxed">
                {item.text}
                <span className="ml-1.5 text-[10px] text-muted-foreground">{item.at}</span>
              </span>
            </li>
          );
        })}
      </ol>

      {/* Questions from signers and team notes, as in the portal's envelope drawer */}
      {(env.questions.length > 0 || env.notes.length > 0) && (
        <div className="max-h-40 space-y-2 overflow-y-auto border-t px-4 py-3">
          {env.questions.map((q) => (
            <div key={q.id} className="space-y-1 text-xs">
              <p className="rounded-lg bg-muted/60 px-3 py-2"><span className="font-medium">{q.by} asks:</span> {q.text}</p>
              {q.answer
                ? <p className="ml-6 rounded-lg border-l-2 border-primary bg-primary/5 px-3 py-2"><span className="font-medium">You:</span> {q.answer.text}</p>
                : <p className="ml-6 text-[11px] text-muted-foreground">Waiting for your answer. Automatic reminders to {q.by.split(" ")[0]} pause until then.</p>}
            </div>
          ))}
          {env.notes.map((n) => (
            <p key={n.id} className="rounded-lg border border-dashed px-3 py-2 text-xs">
              <span className="mb-0.5 flex items-center gap-1 text-[10px] text-muted-foreground"><Lock className="h-2.5 w-2.5" aria-hidden /> Team note · {n.by} · {n.at}</span>
              {n.text}
            </p>
          ))}
        </div>
      )}

      {/* Actions the portal offers on an envelope */}
      <div className="space-y-2 border-t bg-background p-3">
        {notice && <p className="text-[11px] text-muted-foreground" role="status">{notice}</p>}
        {voiding ? (
          <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (reason.trim()) { voidEnvelope(env.id, reason.trim()); setVoiding(false); setNotice("Voided. The signers were told by email."); } }}>
            <label className="min-w-0 flex-1">
              <span className="sr-only">Reason for voiding</span>
              <input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (required, the signers see it)"
                className="h-8 w-full rounded-lg border bg-background px-2.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring" />
            </label>
            <button type="submit" disabled={!reason.trim()} className="h-8 rounded-lg bg-rose-600 px-3 text-xs font-medium text-white disabled:opacity-50">Void</button>
            <button type="button" onClick={() => setVoiding(false)} className="h-8 rounded-lg border px-2.5 text-xs" aria-label="Cancel"><Undo2 className="h-3.5 w-3.5" aria-hidden /></button>
          </form>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {active && (
              <form className="w-full space-y-2" onSubmit={(e) => { e.preventDefault(); submit(); }}>
                <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="What to write">
                  {([
                    ["reminder", "Reminder", BellRing],
                    ...(openQuestion ? [["answer", "Answer the question", MessageCircleQuestion] as const] : []),
                    ["note", "Team note", StickyNote],
                  ] as const).map(([key, label, Icon]) => (
                    <button key={key} type="button" role="tab" aria-selected={mode === key} onClick={() => { setMode(key); setDraft(""); }}
                      className={cn("inline-flex items-center gap-1 border-b-2 px-2 pb-1 text-[11px] font-medium", mode === key ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
                      <Icon className="h-3 w-3" aria-hidden /> {label}
                    </button>
                  ))}
                  {mode === "reminder" && (
                    <button type="button" onClick={() => setDraft(suggest(env.id))} className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-primary hover:bg-primary/10">
                      <Sparkles className="h-3 w-3" aria-hidden /> Suggest wording
                    </button>
                  )}
                </div>
                <label className="block">
                  <span className="sr-only">{mode === "reminder" ? "Personal note for the reminder (optional)" : mode === "answer" ? "Your answer" : "Team note"}</span>
                  <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={2} maxLength={500}
                    placeholder={mode === "reminder" ? "Optional note, added to the reminder email" : mode === "answer" ? `Your answer to ${openQuestion?.by ?? "the signer"}` : "Only your workspace sees this"}
                    className="w-full resize-none rounded-lg border bg-background px-3 py-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring" />
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="submit" disabled={mode !== "reminder" && !draft.trim()} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground active:scale-[0.98] disabled:opacity-50">
                    {mode === "reminder" ? <><BellRing className="h-3.5 w-3.5" aria-hidden /> Send reminder</> : mode === "answer" ? "Send answer" : "Save note"}
                  </button>
                <button type="button" onClick={() => { extend(env.id); setNotice("Deadline moved. The signers' links stay the same."); }} className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium hover:bg-muted">
                  <CalendarClock className="h-3.5 w-3.5" aria-hidden /> Extend deadline
                </button>
                <button type="button" onClick={() => { setReason(""); setVoiding(true); }} className="inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium text-rose-600 hover:bg-rose-500/10">
                  <Ban className="h-3.5 w-3.5" aria-hidden /> Void
                </button>
                </div>
              </form>
            )}
            {env.status === "COMPLETED" && (
              <button type="button" onClick={() => verify(env.code)} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground active:scale-[0.98]">
                <FileCheck2 className="h-3.5 w-3.5" aria-hidden /> Verify the seal
              </button>
            )}
            {(env.status === "DECLINED" || env.status === "VOIDED") && (
              <p className="text-[11px] text-muted-foreground">Closed. The history and the reason stay in the audit trail.</p>
            )}
          </div>
        )}
        {active && (
          <p className="text-[11px] text-muted-foreground">
            Reminders go by email to whoever&apos;s turn it is, one manual reminder every 6 hours, with your note if you add one. Automatic reminders run on your schedule and can switch to one SMS, through your own gateway, for signers whose mobile you entered.
          </p>
        )}
      </div>
    </>
  );
}
