/**
 * Placed fields a signer fills in: one set of rules shared by the builder, the
 * signing page, the signing API and the sealed PDF, so they cannot disagree.
 *
 * Pure: no server imports (the signing page validates with it too; the server
 * validates again).
 *
 *   text      free text, up to 200 characters
 *   number    a number, like 1250 or 12,5
 *   select    one option from a dropdown
 *   radio     one option from a short list
 *   checkbox  ticked or not; required only when the sender says "must tick"
 *
 * signature, initials and date are stamped from the signing act itself.
 */

export const ENTERED_FIELD_TYPES = ["text", "number", "select", "radio", "checkbox"] as const;
export type EnteredFieldType = (typeof ENTERED_FIELD_TYPES)[number];

export type FieldRules = {
  type: string;
  label?: string;
  required?: boolean;
  options?: unknown;
  mustTick?: boolean;
};

export const isEnteredField = (f: { type: string }): f is { type: EnteredFieldType } =>
  (ENTERED_FIELD_TYPES as readonly string[]).includes(f.type);

/** Labels the builder puts on a new field: not meaningful to a signer. */
const GENERIC_LABELS = new Set(["Text Field", "Number", "Dropdown", "Radio", "Checkbox"]);
/** Marks English text for the French catalogue check (e2e/i18n.test.ts); local, so this file stays import-free. */
const msg = (text: string) => text;
const TYPE_LABEL: Record<string, string> = { text: msg("Text"), number: msg("Number"), select: msg("Choice"), radio: msg("Choice"), checkbox: msg("Checkbox") };
const ANY_FIELD = msg("Field");
type Translate = (text: string) => string;
const asIs: Translate = (text) => text;

/**
 * What to call a field when talking to the signer. The sender's own label is
 * shown as typed; the default name of an unlabelled field goes through `tr`
 * (the document's language on the signing page and in the sealed PDF).
 */
export function fieldLabel(f: FieldRules, tr: Translate = asIs): string {
  return f.label && !GENERIC_LABELS.has(f.label) ? f.label : tr(TYPE_LABEL[f.type] ?? ANY_FIELD);
}

/** A recorded value as a reader sees it: a checkbox's "Yes" or "No" in the document's language. */
export function fieldValueText(f: { type: string; value?: string | null }, tr: Translate = asIs): string {
  const value = f.value ?? "";
  if (f.type !== "checkbox") return value;
  return value === "Yes" ? tr(msg("Yes")) : value === "No" ? tr(msg("No")) : value;
}

export const MAX_OPTIONS = 30;
export const MAX_OPTION_LENGTH = 80;

/** A dropdown or radio field's options: strings, trimmed, de-duplicated, bounded. */
export function fieldOptions(f: FieldRules): string[] {
  if (!Array.isArray(f.options)) return [];
  const seen = new Set<string>();
  for (const raw of f.options) {
    if (typeof raw !== "string") continue;
    const option = raw.trim().slice(0, MAX_OPTION_LENGTH);
    if (option) seen.add(option);
    if (seen.size >= MAX_OPTIONS) break;
  }
  return [...seen];
}

const NUMBER_RE = /^[-+]?\d{1,15}(?:[.,]\d{1,6})?$/;

export type EntryCheck = { ok: true; value: string } | { ok: false; error: string; template?: string; label?: string };

/**
 * Check what a signer entered for one field and return the value to record.
 * Text, number and choices are required unless the sender made them optional;
 * a checkbox records "Yes" or "No".
 */
/** The checks' messages, with {label} for the field (translated with tr on the signing page). */
export const FIELD_ERRORS = {
  tick: 'Please tick "{label}" before signing.',
  choose: 'Please choose "{label}" before signing.',
  fill: 'Please fill in "{label}" before signing.',
  number: '"{label}" must be a number, like 1250 or 12,5.',
  option: 'Choose one of the options for "{label}".',
} as const;

export function checkFieldEntry(f: FieldRules, raw: unknown): EntryCheck {
  const label = fieldLabel(f);
  const fail = (key: keyof typeof FIELD_ERRORS): EntryCheck => ({ ok: false, error: FIELD_ERRORS[key].replace("{label}", label), template: FIELD_ERRORS[key], label });
  if (f.type === "checkbox") {
    const ticked = raw === true || raw === "true" || raw === "Yes";
    if (f.mustTick === true && !ticked) return fail("tick");
    return { ok: true, value: ticked ? "Yes" : "No" };
  }
  const value = String(raw ?? "").trim().slice(0, f.type === "text" ? 200 : 120);
  const optional = f.required === false;
  if (!value) {
    if (optional) return { ok: true, value: "" };
    return fail(f.type === "select" || f.type === "radio" ? "choose" : "fill");
  }
  if (f.type === "number" && !NUMBER_RE.test(value)) return fail("number");
  if ((f.type === "select" || f.type === "radio") && !fieldOptions(f).includes(value)) return fail("option");
  return { ok: true, value };
}

/** What the sealed PDF prints in the field's box (null: nothing). */
export function stampText(f: { type: string; value?: string }): string | null {
  if (!f.value) return null;
  if (f.type === "checkbox") return f.value === "Yes" ? "X" : null;
  return f.value;
}
