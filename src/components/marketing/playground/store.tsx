"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, type ReactNode } from "react";
import {
  SEED_ENVELOPES, SEED_TEAM, YOU, newCode, nowLabel,
  type Envelope, type Member, type Signer, type TabKey, type ThreadItem,
} from "./data";

export interface Delivery { id: string; event: string; code: string; status: 200; at: string }

interface State {
  tab: TabKey;
  envelopes: Envelope[];
  selectedId: string;
  team: Member[];
  deliveries: Delivery[];
  /** Envelope the Signing tab works on (latest one sent from the builder, else a seed). */
  signingId: string;
  /** Title handed from Templates to the Builder. */
  builderTitle: string;
  /** Code handed to the Verify tab (auto-verifies on arrival). */
  verifyCode: string | null;
  lastSealedCode: string | null;
}

type Action =
  | { type: "tab"; tab: TabKey }
  | { type: "select"; id: string }
  | { type: "append"; id: string; item: ThreadItem; patch?: (env: Envelope) => Envelope }
  | { type: "patch"; id: string; patch: (env: Envelope) => Envelope }
  | { type: "create"; envelope: Envelope }
  | { type: "sign"; id: string; signerIndex: number; at: string }
  | { type: "invite"; member: Member }
  | { type: "deliver"; delivery: Delivery }
  | { type: "builderTitle"; title: string }
  | { type: "verify"; code: string | null };

let seq = 0;
/** The product refuses a second manual reminder within 6 hours. */
const REMIND_PAUSE_MS = 6 * 3_600_000;
const uid = (p: string) => `${p}${Date.now().toString(36)}${(seq++).toString(36)}`;

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "tab":
      return { ...state, tab: action.tab };
    case "select":
      return {
        ...state, selectedId: action.id,
        envelopes: state.envelopes.map((e) => (e.id === action.id ? { ...e, unread: false } : e)),
      };
    case "append":
      return {
        ...state,
        envelopes: state.envelopes.map((e) => {
          if (e.id !== action.id) return e;
          const next = { ...e, thread: [...e.thread, action.item] };
          return action.patch ? action.patch(next) : next;
        }),
      };
    case "patch":
      return { ...state, envelopes: state.envelopes.map((e) => (e.id === action.id ? action.patch(e) : e)) };
    case "create":
      return {
        ...state,
        envelopes: [action.envelope, ...state.envelopes],
        selectedId: action.envelope.id,
        signingId: action.envelope.id,
      };
    case "sign": {
      let sealedCode: string | null = state.lastSealedCode;
      const envelopes = state.envelopes.map((e) => {
        if (e.id !== action.id) return e;
        const signers = e.signers.map((s, i) => (i === action.signerIndex ? { ...s, status: "SIGNED" as const, signedAt: action.at } : s));
        const done = signers.every((s) => s.status === "SIGNED");
        if (done) sealedCode = e.code;
        const signer = signers[action.signerIndex];
        const thread: ThreadItem[] = [
          ...e.thread,
          { id: uid("t"), action: "SIGNED", actor: signer.name, text: `${signer.name} signed`, at: action.at },
          ...(done
            ? [{ id: uid("t"), action: "SEALED" as const, actor: "Docurama", text: "Sealed: PAdES signature and RFC 3161 timestamp. Evidence pack ready", at: action.at }]
            : (() => {
                const next = signers.find((s) => s.status !== "SIGNED");
                return next ? [{ id: uid("t"), action: "TURN" as const, actor: "Docurama", text: `${next.name}'s turn: invitation sent by email`, at: action.at }] : [];
              })()),
        ];
        return { ...e, signers, thread, status: done ? "COMPLETED" as const : "PARTIALLY_SIGNED" as const };
      });
      return { ...state, envelopes, lastSealedCode: sealedCode };
    }
    case "invite":
      return { ...state, team: [...state.team, action.member] };
    case "deliver":
      return { ...state, deliveries: [action.delivery, ...state.deliveries].slice(0, 8) };
    case "builderTitle":
      return { ...state, builderTitle: action.title };
    case "verify":
      return { ...state, verifyCode: action.code };
  }
}

interface Api {
  state: State;
  setTab: (tab: TabKey) => void;
  select: (id: string) => void;
  /** Manual reminder by email to whoever's turn it is, with an optional note; null when sent, else why not. */
  remind: (id: string, message?: string) => string | null;
  /** Suggested wording from the envelope's facts (the product's "Suggest wording", no AI). */
  suggest: (id: string) => string;
  /** Answer a signer's question: emailed to them and shown on their signing page. */
  answer: (id: string, questionId: string, text: string) => void;
  /** Team-only note. */
  addNote: (id: string, text: string) => void;
  /** New signing deadline, a week later. */
  extend: (id: string) => void;
  /** Void with a reason; the signers are told by email. */
  voidEnvelope: (id: string, reason: string) => void;
  create: (input: { title: string; pages: number; signers: Omit<Signer, "status">[] }) => Envelope;
  sign: (id: string, signerIndex: number) => void;
  invite: (member: Member) => void;
  applyTemplate: (title: string) => void;
  verify: (code: string) => void;
  clearVerify: () => void;
}

const Ctx = createContext<Api | null>(null);

export function usePlayground(): Api {
  const api = useContext(Ctx);
  if (!api) throw new Error("usePlayground outside PlaygroundProvider");
  return api;
}

export function PlaygroundProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(reducer, undefined, (): State => ({
    tab: "documents",
    envelopes: SEED_ENVELOPES,
    selectedId: SEED_ENVELOPES[0].id,
    team: SEED_TEAM,
    deliveries: [
      { id: "d0", event: "envelope.completed", code: "DOC-2HV5N8", status: 200, at: "Mon" },
    ],
    signingId: SEED_ENVELOPES[1].id,
    builderTitle: "Distribution agreement, Nordlicht",
    verifyCode: null,
    lastSealedCode: null,
  }));

  // Scripted reactions are timers; clear them all when the demo unmounts.
  const timers = useRef<number[]>([]);
  useEffect(() => () => { timers.current.forEach((t) => window.clearTimeout(t)); }, []);
  const later = useCallback((ms: number, fn: () => void) => {
    timers.current.push(window.setTimeout(fn, ms));
  }, []);

  const envelopesRef = useRef(state.envelopes);
  useEffect(() => { envelopesRef.current = state.envelopes; }, [state.envelopes]);

  const deliver = useCallback((event: string, code: string) => {
    dispatch({ type: "deliver", delivery: { id: uid("d"), event, code, status: 200, at: nowLabel() } });
  }, []);

  const api = useMemo<Api>(() => ({
    state,
    setTab: (tab) => dispatch({ type: "tab", tab }),
    select: (id) => dispatch({ type: "select", id }),
    remind: (id, message) => {
      const env = envelopesRef.current.find((e) => e.id === id);
      if (!env || !["SENT", "PARTIALLY_SIGNED"].includes(env.status)) return "Reminders can only be sent for active envelopes";
      if (env.remindedAt && Date.now() - env.remindedAt < REMIND_PAUSE_MS) return "A reminder was already sent recently - please wait before sending another.";
      const signer = env.signers.find((s) => s.status !== "SIGNED");
      if (!signer) return "Nobody is waiting to sign right now";
      dispatch({ type: "append", id, item: { id: uid("t"), action: "REMINDED", actor: YOU, text: `Reminder sent to ${signer.name} by email${message?.trim() ? " with your note" : ""}`, at: nowLabel() },
        patch: (e) => ({ ...e, remindedAt: Date.now() }) });
      deliver("reminder.sent", env.code);
      if (signer.status === "PENDING") {
        later(1400, () => dispatch({ type: "append", id, item: { id: uid("t"), action: "VIEWED", actor: signer.name, text: `${signer.name} opened the document`, at: nowLabel() },
          patch: (e) => ({ ...e, signers: e.signers.map((s) => (s.email === signer.email ? { ...s, status: "VIEWED" as const } : s)) }) }));
        later(1500, () => deliver("envelope.viewed", env.code));
      }
      if (env.script === "sign") {
        later(3200, () => {
          const index = env.signers.findIndex((s) => s.status !== "SIGNED");
          dispatch({ type: "sign", id, signerIndex: index, at: nowLabel() });
          deliver("envelope.signed", env.code);
          if (env.signers.filter((s) => s.status !== "SIGNED").length === 1) deliver("envelope.completed", env.code);
        });
      }
      return null;
    },
    suggest: (id) => {
      const env = envelopesRef.current.find((e) => e.id === id);
      const signer = env?.signers.find((s) => s.status !== "SIGNED");
      if (!env || !signer) return "";
      const opened = signer.status === "VIEWED" ? " You opened it today." : "";
      return `Hello ${signer.name.split(" ")[0]}, a quick note about "${env.title}" (${env.pages} pages).${opened} It needs your signature by ${env.deadline}. If anything is unclear, you can ask me a question from the signing page.\n\nThank you, ${YOU.split(" ")[0]}`;
    },
    answer: (id, questionId, text) => {
      const env = envelopesRef.current.find((e) => e.id === id);
      const q = env?.questions.find((x) => x.id === questionId);
      if (!env || !q) return;
      const at = nowLabel();
      dispatch({ type: "append", id, item: { id: uid("t"), action: "QUESTION_ANSWERED", actor: YOU, text: `You answered ${q.by}'s question; emailed to them and shown on their signing page`, at },
        patch: (e) => ({ ...e, questions: e.questions.map((x) => (x.id === questionId ? { ...x, answer: { by: YOU, text, at } } : x)) }) });
      // Scripted: with the answer in hand, the signer signs.
      if (env.script === "sign" && ["SENT", "PARTIALLY_SIGNED"].includes(env.status)) {
        later(2600, () => {
          const index = env.signers.findIndex((s) => s.status !== "SIGNED");
          if (index < 0) return;
          dispatch({ type: "sign", id, signerIndex: index, at: nowLabel() });
          deliver("envelope.signed", env.code);
          if (env.signers.filter((s) => s.status !== "SIGNED").length === 1) deliver("envelope.completed", env.code);
        });
      }
    },
    addNote: (id, text) => {
      dispatch({ type: "patch", id, patch: (e) => ({ ...e, notes: [...e.notes, { id: uid("n"), by: YOU, text, at: nowLabel() }] }) });
    },
    extend: (id) => {
      const env = envelopesRef.current.find((e) => e.id === id);
      if (!env) return;
      const next = new Date(Date.now() + 14 * 86_400_000).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
      dispatch({ type: "append", id, item: { id: uid("t"), action: "DEADLINE_CHANGED", actor: YOU, text: `Signing deadline moved to ${next}`, at: nowLabel() },
        patch: (e) => ({ ...e, deadline: next }) });
    },
    voidEnvelope: (id, reason) => {
      const env = envelopesRef.current.find((e) => e.id === id);
      if (!env) return;
      dispatch({ type: "append", id, item: { id: uid("t"), action: "VOIDED", actor: YOU, text: `Voided by ${YOU}: ${reason}. The signers were told by email`, at: nowLabel() },
        patch: (e) => ({ ...e, status: "VOIDED" as const }) });
      deliver("envelope.voided", env.code);
    },
    create: ({ title, pages, signers }) => {
      const envelope: Envelope = {
        id: uid("e"), code: newCode(), title, pages, status: "SENT", unread: false, script: "sign", questions: [], notes: [],
        deadline: new Date(Date.now() + 14 * 86_400_000).toLocaleDateString("en-GB", { day: "numeric", month: "short" }),
        signers: signers.map((s) => ({ ...s, status: "PENDING" })),
        thread: [{
          id: uid("t"), action: "SENT", actor: YOU, at: nowLabel(),
          text: signers.length > 1 ? `Sent in signing order: ${signers.map((s) => s.name).join(", then ")}` : `Sent to ${signers[0]?.name} by email`,
        }],
      };
      dispatch({ type: "create", envelope });
      deliver("envelope.sent", envelope.code);
      return envelope;
    },
    sign: (id, signerIndex) => {
      const env = envelopesRef.current.find((e) => e.id === id);
      dispatch({ type: "sign", id, signerIndex, at: nowLabel() });
      if (!env) return;
      deliver("envelope.signed", env.code);
      if (env.signers.filter((s) => s.status !== "SIGNED").length === 1) deliver("envelope.completed", env.code);
    },
    invite: (member) => dispatch({ type: "invite", member }),
    applyTemplate: (title) => { dispatch({ type: "builderTitle", title }); dispatch({ type: "tab", tab: "builder" }); },
    verify: (code) => { dispatch({ type: "verify", code }); dispatch({ type: "tab", tab: "verify" }); },
    clearVerify: () => dispatch({ type: "verify", code: null }),
  }), [state, later, deliver]);

  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}
