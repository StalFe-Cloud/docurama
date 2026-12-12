/**
 * Signing order: who acts when.
 *
 * An envelope's actors are its signers and approvers (copy recipients are
 * outside the route: they are told at sending and get the files at the
 * end). Each actor has a step. Steps run in ascending order; the people in
 * one step act in parallel. A step's rule says when it is done:
 *
 *   ALL  everyone in the step signed or approved (the default)
 *   ANY  one of them did; the others are then SKIPPED ("not needed")
 *
 * The three modes are shapes of the same thing:
 *
 *   PARALLEL    every actor in step 1
 *   SEQUENTIAL  one actor per step, in recipient order
 *   STEPS       steps chosen by the sender, each with its rule
 *
 * Envelopes sent before signing order existed carry step = order and
 * SEQUENTIAL, which is exactly how they behaved. Steps need not be
 * consecutive numbers: only their order matters.
 *
 * Statuses: WAITING (not their turn, not invited), PENDING (invited),
 * DELIVERED (opened), SIGNED / APPROVED (acted), DECLINED, SKIPPED.
 *
 * Pure: no database access, so the send route, the signing route, the
 * signing page, reminders, the worker and tests all share one answer.
 */

export const ROUTING_MODES = ["PARALLEL", "SEQUENTIAL", "STEPS"] as const;
export type RoutingMode = (typeof ROUTING_MODES)[number];
export type StepRule = "ALL" | "ANY";
export type StepRules = Record<string, StepRule>;

export const ACTOR_ROLES = ["SIGNER", "APPROVER"] as const;
export const RECIPIENT_ROLES = ["SIGNER", "APPROVER", "CC"] as const;
export type RecipientRole = (typeof RECIPIENT_ROLES)[number];

/** Most steps an envelope can have (one per actor at most). */
export const MAX_STEPS = 50;

export type RouteRecipient = { id: string; role: string; step: number; status: string; order: number; name: string };

export const isActor = (r: { role: string }) => r.role === "SIGNER" || r.role === "APPROVER";
export const hasActed = (r: { status: string }) => r.status === "SIGNED" || r.status === "APPROVED";
/** Still expected to act: invited or not yet. */
export const isOpen = (r: { status: string }) => r.status === "WAITING" || r.status === "PENDING" || r.status === "DELIVERED";

export function isRoutingMode(v: unknown): v is RoutingMode {
  return typeof v === "string" && (ROUTING_MODES as readonly string[]).includes(v);
}

export function parseStepRules(raw: string | null | undefined): StepRules {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: StepRules = {};
    for (const [k, rule] of Object.entries(v as Record<string, unknown>)) if (rule === "ANY" || rule === "ALL") out[k] = rule;
    return out;
  } catch {
    return {};
  }
}

export const ruleOf = (rules: StepRules, step: number): StepRule => rules[String(step)] ?? "ALL";

function actorsByStep<T extends RouteRecipient>(recipients: T[]): Map<number, T[]> {
  const steps = new Map<number, T[]>();
  for (const r of recipients.filter(isActor).sort((a, b) => a.step - b.step || a.order - b.order)) {
    steps.set(r.step, [...(steps.get(r.step) ?? []), r]);
  }
  return steps;
}

export function stepDone(actors: RouteRecipient[], rule: StepRule): boolean {
  if (actors.length === 0) return true;
  return rule === "ANY" ? actors.some(hasActed) : actors.every((a) => hasActed(a) || a.status === "SKIPPED");
}

/** The step whose turn it is, or null when every step is done. */
export function currentStep(recipients: RouteRecipient[], rules: StepRules): number | null {
  for (const [step, actors] of actorsByStep(recipients)) {
    if (!stepDone(actors, ruleOf(rules, step))) return step;
  }
  return null;
}

/** Steps in order, for progress displays ("Step 2 of 3"). */
export function stepNumbers(recipients: RouteRecipient[]): number[] {
  return [...actorsByStep(recipients).keys()];
}

/** May this recipient sign or approve now? */
export function canAct(recipient: RouteRecipient, recipients: RouteRecipient[], rules: StepRules): boolean {
  if (!isActor(recipient) || !(recipient.status === "PENDING" || recipient.status === "DELIVERED" || recipient.status === "WAITING")) return false;
  return currentStep(recipients, rules) === recipient.step;
}

/** The people whose turn it is and who have not acted yet (reminders go to them). */
export function awaiting<T extends RouteRecipient>(recipients: T[], rules: StepRules): T[] {
  const step = currentStep(recipients, rules);
  if (step === null) return [];
  return recipients.filter((r) => isActor(r) && r.step === step && isOpen(r));
}

/** Invited and still to act on the current step: who reminders go to. */
export function dueNow<T extends RouteRecipient>(recipients: T[], rules: StepRules): T[] {
  return awaiting(recipients, rules).filter((r) => r.status === "PENDING" || r.status === "DELIVERED");
}

export type RouteAdvance = {
  /** Every step is done: seal the envelope. */
  complete: boolean;
  /** The step whose turn it is now (null when complete). */
  step: number | null;
  /** Recipients whose turn just started: invite them (they were WAITING). */
  invite: string[];
  /** Open recipients of an "any one of" step that is now done: mark SKIPPED. */
  skip: string[];
};

/**
 * What follows an action, given the recipients as they are after it
 * (the actor already SIGNED or APPROVED). Only open people of steps that are
 * done are skipped, and only WAITING people of the new current step are
 * invited: someone already PENDING (an envelope sent before signing order
 * existed invited everyone) is never invited twice.
 */
export function advance(recipients: RouteRecipient[], rules: StepRules): RouteAdvance {
  const skip: string[] = [];
  for (const [step, actors] of actorsByStep(recipients)) {
    if (ruleOf(rules, step) === "ANY" && actors.some(hasActed)) {
      for (const a of actors) if (isOpen(a)) skip.push(a.id);
    }
  }
  const after = recipients.map((r) => (skip.includes(r.id) ? { ...r, status: "SKIPPED" } : r));
  const step = currentStep(after, rules);
  const invite = step === null ? [] : after.filter((r) => isActor(r) && r.step === step && r.status === "WAITING").map((r) => r.id);
  return { complete: step === null, step, invite, skip };
}

/** Who is invited when the envelope is sent: the first step's actors, and every copy recipient's notice. */
export function firstStep(recipients: RouteRecipient[], rules: StepRules): string[] {
  const step = currentStep(recipients, rules);
  return step === null ? [] : recipients.filter((r) => isActor(r) && r.step === step).map((r) => r.id);
}

export type RouteInput = { role: RecipientRole; step?: number };
export type PlannedRoute = { steps: number[]; rules: StepRules };

export class RouteError extends Error {}

/**
 * Steps for new recipients, from the sender's choice. SEQUENTIAL numbers the
 * actors 1, 2, 3 in the order given; PARALLEL puts them all in step 1; STEPS
 * keeps the steps given (renumbered 1..n in order) and their rules. Copy
 * recipients get step 0 (outside the route).
 */
export function planRoute(mode: RoutingMode, recipients: RouteInput[], rules: StepRules = {}): PlannedRoute {
  if (!recipients.some((r) => r.role === "SIGNER" || r.role === "APPROVER")) throw new RouteError("At least one signer or approver is required");
  if (!recipients.some((r) => r.role === "SIGNER")) throw new RouteError("At least one signer is required");
  let n = 0;
  if (mode === "PARALLEL") return { steps: recipients.map((r) => (r.role === "CC" ? 0 : 1)), rules: {} };
  if (mode === "SEQUENTIAL") return { steps: recipients.map((r) => (r.role === "CC" ? 0 : ++n)), rules: {} };
  const given = recipients.map((r) => r.role === "CC" ? 0 : r.step);
  if (given.some((s, i) => recipients[i].role !== "CC" && (typeof s !== "number" || !Number.isInteger(s) || s < 1 || s > MAX_STEPS))) {
    throw new RouteError(`Give every signer and approver a step from 1 to ${MAX_STEPS}`);
  }
  // Renumber to 1..n, keeping the order of the steps given.
  const distinct = [...new Set(given.filter((s): s is number => !!s && s > 0))].sort((a, b) => a - b);
  const renumber = new Map(distinct.map((s, i) => [s, i + 1]));
  const out: StepRules = {};
  for (const [k, rule] of Object.entries(rules)) {
    const to = renumber.get(Number(k));
    if (to && rule === "ANY") out[String(to)] = "ANY";
  }
  return { steps: given.map((s) => (s ? renumber.get(s)! : 0)), rules: out };
}

/** "Step 2 of 3" and who is next, for the signing page and the sender's alerts. */
export function routeProgress(recipients: RouteRecipient[], rules: StepRules): { step: number | null; index: number; total: number; waitingOn: string[] } {
  const steps = stepNumbers(recipients);
  const step = currentStep(recipients, rules);
  return {
    step, index: step === null ? steps.length : steps.indexOf(step) + 1, total: steps.length,
    waitingOn: awaiting(recipients, rules).map((r) => r.name),
  };
}

export type RouteWords = { everyone: string; oneAfter: (steps: number) => string; allOf: string; anyOf: string };
const EN_WORDS: RouteWords = { everyone: "Everyone at once", oneAfter: (n) => `One after another (${n} steps)`, allOf: "all of ", anyOf: "any one of " };

/** One line describing the route, for the certificate and the audit trail (words: another language's). */
export function describeRoute(mode: string, recipients: RouteRecipient[], rules: StepRules, words: RouteWords = EN_WORDS): string {
  const steps = actorsByStep(recipients);
  if (mode === "PARALLEL" || steps.size === 1) return words.everyone;
  if (mode === "SEQUENTIAL" && [...steps.values()].every((a) => a.length === 1)) return words.oneAfter(steps.size);
  return [...steps.entries()].map(([step, actors], i) =>
    `${i + 1}. ${actors.length > 1 ? (ruleOf(rules, step) === "ANY" ? words.anyOf : words.allOf) : ""}${actors.map((a) => a.name).join(", ")}`).join(" → ");
}
