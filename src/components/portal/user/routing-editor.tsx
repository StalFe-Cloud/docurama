"use client";

/**
 * Signing order editor, shared by the send dialog and the Document Builder.
 *
 * Three ways to route an envelope (rules in src/lib/routing.ts):
 *   Everyone at once   everybody is emailed now and acts in any order
 *   One after another  each person is emailed when the one before is done
 *   Custom steps       people grouped into steps; a step's people act at the
 *                      same time, steps run in order, and a step can need
 *                      "everyone" or "any one of them"
 *
 * Steps are moved by dragging a person to another lane, or with the step
 * menu on each person (keyboard and touch). A live line under the lanes
 * says exactly who is emailed when. Presets apply a saved route to the
 * people listed, in order.
 *
 * A copy recipient gets the files at the end, and can also be given a
 * view-only link from a chosen step (viewStep, numbered like the actors'
 * steps in the current mode). With two or more steps the sender can ask to
 * be emailed as each step completes (notifyEachStep; unset = workspace default).
 */

import { useState } from "react";
import { ArrowRight, GripVertical, ListOrdered, Save, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  RouteError, describeRoute, planRoute, ruleOf,
  type RecipientRole, type RoutingMode, type StepRule, type StepRules,
} from "@/lib/routing";

import { useI18n, T } from "@/lib/i18n";
export type RoutedRecipient = { name: string; email: string; role?: string; step?: number; verification?: string;
  /** Optional mobile for SMS reminders (Settings, Notifications: escalate to SMS). */
  phone?: string;
  /** Copy recipients: the step from which they may also view the document (null/absent: a copy at the end only). */
  viewStep?: number | null };
export type RoutingChoice = { mode: RoutingMode; rules: StepRules;
  /** "Notify me when each step completes"; undefined until the sender changes it (the workspace default applies). */
  notifyEachStep?: boolean };
export type RoutingPresetView = {
  id: string; name: string; routing: string;
  slots: { role: string; step: number; label?: string; viewStep?: number }[]; rules: Record<string, string>; mine?: boolean;
};

export const MODE_LABELS: Record<RoutingMode, { title: string; hint: string }> = {
  PARALLEL: { get title() { return T("Everyone at once"); }, get hint() { return T("Everyone is emailed now and acts in any order."); } },
  SEQUENTIAL: { get title() { return T("One after another"); }, get hint() { return T("Each person is emailed when the one before them has finished, in the order listed."); } },
  STEPS: { get title() { return T("Custom steps"); }, get hint() { return T("Group people into steps: people in a step act at the same time, and the steps run in order."); } },
};

export const ROLE_LABELS: Record<RecipientRole, string> = { get SIGNER() { return T("Signs"); }, get APPROVER() { return T("Approves"); }, get CC() { return T("Gets a copy"); } };

const roleOf = (r: RoutedRecipient): RecipientRole => (r.role === "CC" ? "CC" : r.role === "APPROVER" ? "APPROVER" : "SIGNER");
const label = (r: RoutedRecipient, i: number) => r.name.trim() || r.email.trim() || `Recipient ${i + 1}`;

/** Each actor's step for the chosen mode (STEPS keeps the steps given; new people go last). */
export function effectiveSteps(mode: RoutingMode, recipients: RoutedRecipient[]): number[] {
  let n = 0;
  const lastGiven = Math.max(0, ...recipients.map((r) => (roleOf(r) !== "CC" && r.step && r.step > 0 ? r.step : 0)));
  let extra = lastGiven;
  return recipients.map((r) => {
    if (roleOf(r) === "CC") return 0;
    if (mode === "PARALLEL") return 1;
    if (mode === "SEQUENTIAL") return ++n;
    return r.step && r.step > 0 ? r.step : ++extra;
  });
}

/** Steps renumbered 1..n (order kept), with the rules following their step. */
function normalise(steps: number[], rules: StepRules): { steps: number[]; rules: StepRules; map: Map<number, number> } {
  const distinct = [...new Set(steps.filter((s) => s > 0))].sort((a, b) => a - b);
  const map = new Map(distinct.map((s, i) => [s, i + 1]));
  const out: StepRules = {};
  for (const [k, v] of Object.entries(rules)) if (map.has(Number(k)) && v === "ANY") out[String(map.get(Number(k)))] = "ANY";
  return { steps: steps.map((s) => (s > 0 ? map.get(s)! : 0)), rules: out, map };
}

/**
 * Each copy recipient's view step, kept only while it names one of the
 * actors' steps in this mode (PARALLEL: any choice is step 1); null otherwise
 * and for everyone who is not a copy recipient.
 */
export function viewSteps(mode: RoutingMode, recipients: RoutedRecipient[]): (number | null)[] {
  const steps = effectiveSteps(mode, recipients);
  const lanes = new Set(recipients.flatMap((r, i) => (roleOf(r) !== "CC" ? [steps[i]] : [])));
  return recipients.map((r) => {
    if (roleOf(r) !== "CC" || r.viewStep === undefined || r.viewStep === null) return null;
    if (mode === "PARALLEL") return lanes.size ? 1 : null;
    return lanes.has(r.viewStep) ? r.viewStep : null;
  });
}

/**
 * Remove one recipient and keep copy recipients' view steps pointing at the
 * same person or step: in SEQUENTIAL a later position shifts down by one and
 * a CC waiting for the removed person waits for whoever now takes that place;
 * in STEPS a view step whose step has no actor left is cleared.
 */
export function removeRecipient(mode: RoutingMode, recipients: RoutedRecipient[], index: number): RoutedRecipient[] {
  const steps = effectiveSteps(mode, recipients);
  const removed = recipients[index];
  const rest = recipients.filter((_, j) => j !== index);
  if (!removed || roleOf(removed) === "CC") return rest;
  const gone = steps[index];
  const actors = rest.filter((r) => roleOf(r) !== "CC").length;
  const lanes = new Set(rest.flatMap((r, j) => (roleOf(r) !== "CC" ? [effectiveSteps(mode, rest)[j]] : [])));
  return rest.map((r) => {
    if (roleOf(r) !== "CC" || r.viewStep === undefined || r.viewStep === null) return r;
    if (mode === "SEQUENTIAL") {
      const v = r.viewStep > gone ? r.viewStep - 1 : r.viewStep;
      return { ...r, viewStep: actors === 0 ? null : Math.min(v, actors) };
    }
    if (mode === "STEPS") return lanes.has(r.viewStep) ? r : { ...r, viewStep: null };
    return actors === 0 ? { ...r, viewStep: null } : r;
  });
}

/** How many steps the route has (people with an email address only, as sent). */
export function actorStepCount(mode: RoutingMode, recipients: RoutedRecipient[]): number {
  const people = recipients.filter((r) => r.email.trim());
  const steps = effectiveSteps(mode, people);
  return new Set(people.flatMap((r, i) => (roleOf(r) !== "CC" ? [steps[i]] : []))).size;
}

/**
 * The routing part of each recipient in the send payload, for the people
 * with an email address (in order): STEPS sends every actor's step as shown
 * in the editor; a copy recipient's viewStep is sent in every mode when set.
 */
export function routePayload(mode: RoutingMode, recipients: RoutedRecipient[]): { step?: number; viewStep?: number }[] {
  const people = recipients.filter((r) => r.email.trim());
  const steps = effectiveSteps(mode, people);
  const views = viewSteps(mode, people);
  return people.map((r, i) => ({
    ...(mode === "STEPS" && roleOf(r) !== "CC" ? { step: steps[i] } : {}),
    ...(views[i] !== null ? { viewStep: views[i]! } : {}),
  }));
}

/** What the send route will do, in one line, or why it cannot. */
export function routeSummary(mode: RoutingMode, recipients: RoutedRecipient[], rules: StepRules): { ok: boolean; text: string } {
  const people = recipients.map((r, i) => ({ r, i })).filter(({ r }) => r.email.trim());
  if (people.length === 0) return { ok: false, text: "Add the people who sign." };
  try {
    const steps = effectiveSteps(mode, people.map(({ r }) => r));
    const plan = planRoute(mode, people.map(({ r }, k) => ({ role: roleOf(r), step: steps[k] })), rules);
    const route = people.map(({ r, i }, k) => ({ id: String(i), role: roleOf(r), step: plan.steps[k], status: "WAITING", order: k + 1, name: label(r, i) }));
    const copies = people.filter(({ r }) => roleOf(r) === "CC").length;
    return { ok: true, text: describeRoute(mode, route, plan.rules) + (copies ? ` · then ${copies} cop${copies > 1 ? "ies" : "y"}` : "") };
  } catch (error) {
    return { ok: false, text: error instanceof RouteError ? error.message : "This signing order is not valid." };
  }
}

/** A saved preset applied to the people listed, in order; extra people go after its last step. */
export function applyPreset(preset: RoutingPresetView, recipients: RoutedRecipient[]): { recipients: RoutedRecipient[]; routing: RoutingChoice } {
  const last = Math.max(0, ...preset.slots.map((s) => s.step));
  let extra = last;
  const next = recipients.map((r, i) => {
    const slot = preset.slots[i];
    if (slot) {
      return { ...r, role: slot.role, step: slot.role === "CC" ? 0 : slot.step, name: r.name || slot.label || r.name,
        viewStep: slot.role === "CC" ? slot.viewStep ?? null : null };
    }
    return { ...r, role: r.role ?? "SIGNER", step: ++extra, viewStep: null };
  });
  const rules: StepRules = {};
  for (const [k, v] of Object.entries(preset.rules)) if (v === "ANY") rules[k] = "ANY";
  const mode: RoutingMode = preset.routing === "PARALLEL" || preset.routing === "SEQUENTIAL" ? preset.routing : "STEPS";
  return { recipients: next, routing: { mode, rules } };
}

export function RoutingEditor({
  recipients, onRecipients, routing, onRouting, presets = [], onSavePreset, defaultNotifyEachStep = false, tone = "light",
}: {
  recipients: RoutedRecipient[];
  onRecipients: (next: RoutedRecipient[]) => void;
  routing: RoutingChoice;
  onRouting: (next: RoutingChoice) => void;
  presets?: RoutingPresetView[];
  /** Save the current route as a named preset (omit to hide the button). */
  onSavePreset?: (name: string) => Promise<void> | void;
  /** The workspace default for "Notify me when each step completes" (Settings → E-signature). */
  defaultNotifyEachStep?: boolean;
  /** The Document Builder is dark. */
  tone?: "light" | "dark";
}) {
  const { tr } = useI18n();
  const dark = tone === "dark";
  const [dragging, setDragging] = useState<number | null>(null);
  const [presetName, setPresetName] = useState<string | null>(null);
  const steps = effectiveSteps(routing.mode, recipients);
  const actors = recipients.map((r, i) => ({ r, i, step: steps[i] })).filter(({ r }) => roleOf(r) !== "CC");
  const copies = recipients.map((r, i) => ({ r, i })).filter(({ r }) => roleOf(r) === "CC" && r.email.trim());
  const lanes = [...new Set(actors.map((a) => a.step))].sort((a, b) => a - b);
  const summary = routeSummary(routing.mode, recipients, routing.rules);
  const views = viewSteps(routing.mode, recipients);
  const notify = routing.notifyEachStep ?? defaultNotifyEachStep;

  const setMode = (mode: RoutingMode) => {
    const from = effectiveSteps(routing.mode, recipients);
    const withSteps = mode === "STEPS" ? recipients.map((r, i) => ({ ...r, step: from[i] })) : recipients;
    const to = effectiveSteps(mode, withSteps);
    // A copy recipient keeps viewing from the same point: the step, in the new
    // numbering, of the first person who acted in the step chosen.
    const remapView = (v: number | null) => {
      if (v === null) return null;
      const first = recipients.findIndex((r, i) => roleOf(r) !== "CC" && from[i] === v);
      return first >= 0 ? to[first] : null;
    };
    const next = withSteps.map((r, i) => (roleOf(r) === "CC" && views[i] !== null ? { ...r, viewStep: remapView(views[i]) } : r));
    if (mode === "STEPS" || next.some((r, i) => r !== recipients[i])) onRecipients(next);
    // Start custom steps from what the sender sees now.
    onRouting({ ...routing, mode, rules: mode === "STEPS" && routing.mode === "STEPS" ? routing.rules : {} });
  };

  const moveTo = (index: number, step: number) => {
    const raw = recipients.map((r, i) => (i === index ? step : steps[i]));
    const tidy = normalise(raw, routing.rules);
    // A copy recipient's view step follows its step; if that step emptied, the next one (else the last).
    const kept = [...tidy.map.keys()];
    const remapView = (v: number) => {
      const at = kept.find((s) => s >= v) ?? kept[kept.length - 1];
      return at === undefined ? null : tidy.map.get(at)!;
    };
    onRecipients(recipients.map((r, i) => ({
      ...r, step: tidy.steps[i], ...(roleOf(r) === "CC" && views[i] !== null ? { viewStep: remapView(views[i]!) } : {}),
    })));
    onRouting({ ...routing, mode: "STEPS", rules: tidy.rules });
  };

  const setView = (index: number, step: number | null) => {
    onRecipients(recipients.map((r, i) => (i === index ? { ...r, viewStep: step } : r)));
  };

  const setRule = (step: number, rule: StepRule) => {
    const rules = { ...routing.rules };
    if (rule === "ANY") rules[String(step)] = "ANY"; else delete rules[String(step)];
    onRouting({ ...routing, rules });
  };

  const muted = dark ? "text-slate-400" : "text-muted-foreground";
  const box = dark ? "border-slate-700 bg-slate-950/60" : "border bg-card";

  return (
    <div className="space-y-3" data-testid="routing-editor">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className={cn("flex items-center gap-1.5 text-sm font-medium", dark && "text-white")}>
          <ListOrdered className="h-4 w-4" aria-hidden />{" "}{tr("Signing order")}</p>
        {presets.length > 0 && (
          <select
            aria-label={tr("Apply a routing preset")} data-testid="routing-preset" defaultValue=""
            className={cn("h-8 rounded-md border px-2 text-xs", dark ? "border-slate-700 bg-slate-900 text-white" : "bg-background")}
            onChange={(e) => {
              const preset = presets.find((p) => p.id === e.target.value);
              e.target.value = "";
              if (!preset) return;
              const applied = applyPreset(preset, recipients);
              onRecipients(applied.recipients);
              onRouting({ ...applied.routing, notifyEachStep: routing.notifyEachStep });
            }}
          >
            <option value="">{tr("Apply a preset…")}</option>
            {presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
      </div>

      <div role="radiogroup" aria-label={tr("Signing order")} className={cn("grid grid-cols-3 gap-1 rounded-lg border p-1", dark ? "border-slate-700 bg-slate-950" : "bg-muted/40")}>
        {(Object.keys(MODE_LABELS) as RoutingMode[]).map((mode) => (
          <button
            key={mode} type="button" role="radio" aria-checked={routing.mode === mode} data-testid={`routing-mode-${mode}`}
            onClick={() => setMode(mode)}
            className={cn("rounded-md px-2 py-1.5 text-xs font-medium transition-colors",
              routing.mode === mode
                ? dark ? "bg-primary text-primary-foreground" : "bg-background text-foreground shadow-sm ring-1 ring-primary/50"
                : dark ? "text-slate-300 hover:text-white" : "text-muted-foreground hover:text-foreground")}
          >
            {MODE_LABELS[mode].title}
          </button>
        ))}
      </div>
      <p className={cn("text-xs", muted)}>{MODE_LABELS[routing.mode].hint}</p>

      {routing.mode === "STEPS" && (
        <ol className="space-y-2" data-testid="routing-lanes">
          {[...lanes, lanes.length ? Math.max(...lanes) + 1 : 1].map((step, laneIndex) => {
            const inLane = actors.filter((a) => a.step === step);
            const isNew = laneIndex === lanes.length;
            if (isNew && dragging === null) return null;
            return (
              <li
                key={`lane-${step}`}
                data-testid={isNew ? "routing-lane-new" : `routing-lane-${laneIndex + 1}`}
                onDragOver={(e) => { if (dragging !== null) e.preventDefault(); }}
                onDrop={(e) => { e.preventDefault(); if (dragging !== null) moveTo(dragging, step); setDragging(null); }}
                className={cn("rounded-lg border p-2", box, isNew && "border-dashed", dragging !== null && "ring-1 ring-primary/30")}
              >
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <span className={cn("text-xs font-semibold", dark ? "text-slate-200" : "text-foreground")}>
                    {isNew ? "Drop here for a new step" : `Step ${laneIndex + 1}`}
                  </span>
                  {!isNew && inLane.length > 1 && (
                    <span className="flex gap-1" role="radiogroup" aria-label={`Who must act in step ${laneIndex + 1}`}>
                      {(["ALL", "ANY"] as const).map((rule) => (
                        <button
                          key={rule} type="button" role="radio" aria-checked={ruleOf(routing.rules, step) === rule}
                          data-testid={`step-rule-${laneIndex + 1}-${rule}`}
                          onClick={() => setRule(step, rule)}
                          className={cn("rounded-full border px-2 py-0.5 text-[11px]",
                            ruleOf(routing.rules, step) === rule ? "border-primary bg-primary/10 text-primary" : cn("border-transparent", muted))}
                        >
                          {rule === "ALL" ? "Everyone" : "Any one of them"}
                        </button>
                      ))}
                    </span>
                  )}
                </div>
                <ul className="space-y-1">
                  {inLane.map(({ r, i }) => (
                    <li
                      key={i} draggable
                      onDragStart={(e) => { setDragging(i); e.dataTransfer.effectAllowed = "move"; }}
                      onDragEnd={() => setDragging(null)}
                      className={cn("flex items-center gap-2 rounded-md px-1.5 py-1 text-sm", dark ? "bg-slate-900" : "bg-muted/40")}
                    >
                      <GripVertical className={cn("h-3.5 w-3.5 shrink-0 cursor-grab", muted)} aria-hidden />
                      <span className={cn("min-w-0 flex-1 truncate", dark && "text-white")}>
                        {label(r, i)}
                        {roleOf(r) === "APPROVER" && <span className={cn("ml-1.5 text-xs", muted)}>{tr("approves")}</span>}
                      </span>
                      <select
                        aria-label={tr("Step for {r}", { r: label(r, i) })} data-testid={`routing-step-${i + 1}`}
                        value={String(lanes.indexOf(step) + 1)}
                        onChange={(e) => {
                          const target = Number(e.target.value);
                          moveTo(i, target <= lanes.length ? lanes[target - 1] : Math.max(...lanes) + 1);
                        }}
                        className={cn("h-7 rounded border px-1 text-xs", dark ? "border-slate-700 bg-slate-950 text-white" : "bg-background")}
                      >
                        {[...lanes.map((_, k) => k + 1), lanes.length + 1].map((k) => (
                          <option key={k} value={k}>{k > lanes.length ? "New step" : `Step ${k}`}</option>
                        ))}
                      </select>
                    </li>
                  ))}
                </ul>
              </li>
            );
          })}
        </ol>
      )}

      {copies.length > 0 && (lanes.length === 0 ? (
        <p className={cn("flex items-center gap-1.5 text-xs", muted)}>
          <Users className="h-3.5 w-3.5" aria-hidden />{" "}{tr("Gets a copy at the end:")}{" "}{copies.map(({ r, i }) => label(r, i)).join(", ")}
        </p>
      ) : (
        <div className="space-y-1" data-testid="routing-copies">
          <p className={cn("flex items-center gap-1.5 text-xs", muted)}>
            <Users className="h-3.5 w-3.5" aria-hidden />{" "}{tr("Gets a copy:")}</p>
          <ul className="space-y-1">
            {copies.map(({ r, i }) => (
              <li key={i} className={cn("flex items-center gap-2 rounded-md px-1.5 py-1 text-sm", dark ? "bg-slate-900" : "bg-muted/40")}>
                <span className={cn("min-w-0 flex-1 truncate", dark && "text-white")}>{label(r, i)}</span>
                <select
                  aria-label={tr("When {r} can see the document", { r: label(r, i) })} data-testid={`routing-view-${i + 1}`}
                  value={views[i] === null ? "" : String(views[i])}
                  onChange={(e) => setView(i, e.target.value ? Number(e.target.value) : null)}
                  className={cn("h-7 max-w-[60%] rounded border px-1 text-xs", dark ? "border-slate-700 bg-slate-950 text-white" : "bg-background")}
                >
                  <option value="">{tr("Copy at the end")}</option>
                  {lanes.map((step, k) => (
                    <option key={step} value={String(step)}>{tr("Can also view from step {n}", { n: String(k + 1) })}</option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
        </div>
      ))}

      {lanes.length >= 2 && (
        <label className={cn("flex items-start gap-2 text-xs", dark ? "text-slate-200" : "text-foreground")}>
          <input
            type="checkbox" data-testid="routing-notify-each-step" className="mt-0.5 h-3.5 w-3.5 accent-primary"
            checked={notify}
            onChange={(e) => onRouting({ ...routing, notifyEachStep: e.target.checked })}
          />
          <span>
            {tr("Notify me when each step completes")}
            <span className={cn("block", muted)}>{tr("One email as each step is done, saying who is now due. The final step is covered by the completion email.")}</span>
          </span>
        </label>
      )}

      <p
        data-testid="routing-flow"
        className={cn("flex items-start gap-1.5 rounded-md px-2.5 py-2 text-xs",
          summary.ok ? (dark ? "bg-slate-950 text-slate-200" : "bg-primary/5 text-foreground") : "bg-destructive/10 text-destructive")}
      >
        <ArrowRight className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> {summary.text}
      </p>

      {onSavePreset && summary.ok && (
        presetName === null ? (
          <Button type="button" variant="ghost" size="sm" className={cn("h-7 px-2 text-xs", dark && "text-slate-300 hover:text-white")} onClick={() => setPresetName("")}>
            <Save className="h-3.5 w-3.5" aria-hidden />{" "}{tr("Save as preset")}</Button>
        ) : (
          <div className="flex items-center gap-2">
            <Input
              autoFocus value={presetName} maxLength={80} placeholder={tr("e.g. Client, then countersign")}
              aria-label={tr("Preset name")} data-testid="routing-preset-name"
              onChange={(e) => setPresetName(e.target.value)}
              className={cn("h-8 text-xs", dark && "border-slate-700 bg-slate-900 text-white")}
            />
            <Button
              type="button" size="sm" className="h-8 text-xs" disabled={presetName.trim().length < 2}
              onClick={async () => { await onSavePreset(presetName.trim()); setPresetName(null); }}
            >{tr("Save")}</Button>
            <Button type="button" variant="ghost" size="sm" className="h-8 text-xs" onClick={() => setPresetName(null)}>{tr("Cancel")}</Button>
          </div>
        )
      )}
    </div>
  );
}

/** The route as a preset definition: one slot per person, in order (roles, steps and copy view steps, never names). */
export function presetSlots(mode: RoutingMode, recipients: RoutedRecipient[]): { role: RecipientRole; step: number; viewStep?: number }[] {
  const steps = effectiveSteps(mode, recipients);
  const views = viewSteps(mode, recipients);
  return recipients.flatMap((r, i) => (r.email.trim() ? [{ role: roleOf(r), step: steps[i], ...(views[i] !== null ? { viewStep: views[i]! } : {}) }] : []));
}
