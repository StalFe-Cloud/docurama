/**
 * Data lifecycle rules: how long each kind of envelope data is kept.
 *
 * Pure (no server imports), so the settings page draws exactly what the
 * worker enforces (src/lib/lifecycle.ts).
 *
 * An envelope holds two kinds of data with different lifetimes:
 *   - files: the uploaded document, the signed document, the signature
 *     certificate and drawn signature images. Heavy and sensitive, and every
 *     party already received them by email at completion;
 *   - the evidence record: parties, audit trail, field values, seal manifest,
 *     hashes, timestamp and ledger entry. Light, and it proves what happened.
 *     It is anonymised at the end: the code, dates, hashes, seal digest,
 *     timestamp and ledger entry stay, so verification keeps answering.
 */

export const DAY_MS = 86_400_000;
/** signedFilesDays value meaning "keep until deleted by hand" (Enterprise). */
export const UNTIL_DELETED = -1;

export type RetentionPrefs = {
  draftDays: number;
  deadlineDays: number;
  endedFilesDays: number;
  signedFilesDays: number;
  evidenceYears: number;
  endedEvidenceYears: number;
  attachFilesToEmail: boolean;
};

export const RETENTION_DEFAULTS: RetentionPrefs = {
  draftDays: 30,
  deadlineDays: 30,
  endedFilesDays: 7,
  signedFilesDays: 7,
  evidenceYears: 10,
  endedEvidenceYears: 1,
  attachFilesToEmail: true,
};

export const RANGES = {
  draftDays: { min: 7, max: 90 },
  deadlineDays: { min: 1, max: 120 },
  endedFilesDays: { min: 1, max: 30 },
  endedEvidenceYears: { min: 1, max: 5 },
} as const;

export const EVIDENCE_YEAR_CHOICES = [5, 10] as const;

/** Signed files: what each plan may choose. */
export function signedFilesChoices(planCode: string | null | undefined): number[] {
  const base = [1, 7, 30, 90];
  if (planCode === "BUSINESS") return [...base, 365];
  if (planCode === "ENTERPRISE") return [...base, 365, 3650, UNTIL_DELETED];
  return base;
}

/** The longest signed-file period a plan allows, for marketing and plan cards. */
export function signedFilesLimitLabel(planCode: string): string {
  const choices = signedFilesChoices(planCode);
  if (choices.includes(UNTIL_DELETED)) return "10 years, or until you delete them";
  return describeDays(Math.max(...choices));
}

export function describeDays(days: number): string {
  if (days === UNTIL_DELETED) return "until deleted";
  if (days % 365 === 0) { const y = days / 365; return `${y} year${y === 1 ? "" : "s"}`; }
  return `${days} day${days === 1 ? "" : "s"}`;
}

const clampInt = (v: unknown, min: number, max: number, fallback: number) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/**
 * Stored or submitted values, made valid for the plan. A plan downgrade can
 * leave a stored signed-files period the plan no longer offers: the longest
 * period it does offer applies instead.
 */
export function normalisePrefs(raw: Partial<Record<keyof RetentionPrefs, unknown>> | null | undefined, planCode: string | null | undefined): RetentionPrefs {
  const r = raw ?? {};
  const d = RETENTION_DEFAULTS;
  const choices = signedFilesChoices(planCode);
  const wanted = typeof r.signedFilesDays === "number" ? r.signedFilesDays : Number(r.signedFilesDays ?? d.signedFilesDays);
  const signedFilesDays = choices.includes(wanted) ? wanted
    : wanted === UNTIL_DELETED || wanted > Math.max(...choices) ? Math.max(...choices.filter((c) => c !== UNTIL_DELETED))
    : d.signedFilesDays;
  const evidence = Number(r.evidenceYears ?? d.evidenceYears);
  return {
    draftDays: clampInt(r.draftDays, RANGES.draftDays.min, RANGES.draftDays.max, d.draftDays),
    deadlineDays: clampInt(r.deadlineDays, RANGES.deadlineDays.min, RANGES.deadlineDays.max, d.deadlineDays),
    endedFilesDays: clampInt(r.endedFilesDays, RANGES.endedFilesDays.min, RANGES.endedFilesDays.max, d.endedFilesDays),
    signedFilesDays,
    evidenceYears: (EVIDENCE_YEAR_CHOICES as readonly number[]).includes(evidence) ? evidence : d.evidenceYears,
    endedEvidenceYears: clampInt(r.endedEvidenceYears, RANGES.endedEvidenceYears.min, RANGES.endedEvidenceYears.max, d.endedEvidenceYears),
    attachFilesToEmail: typeof r.attachFilesToEmail === "boolean" ? r.attachFilesToEmail : d.attachFilesToEmail,
  };
}

const addDays = (at: Date, days: number) => new Date(at.getTime() + days * DAY_MS);
const addYears = (at: Date, years: number) => {
  const d = new Date(at.getTime());
  d.setUTCFullYear(d.getUTCFullYear() + years);
  return d;
};

/** Milliseconds Paris wall-clock time is ahead of UTC at `at` (1 h in winter, 2 h in summer). */
function parisOffsetMs(at: Date): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(at);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")) - Math.floor(at.getTime() / 1000) * 1000;
}

/**
 * "Sign by 31 December" means until the end of that day where Docurama's
 * dates are shown (Europe/Paris, as in every email): a date-only value
 * (midnight UTC, from a date input) becomes 23:59 Paris time. A value with
 * a time of day is kept as it is.
 */
export function endOfChosenDay(chosen: Date): Date {
  if (chosen.getUTCHours() !== 0 || chosen.getUTCMinutes() !== 0 || chosen.getUTCSeconds() !== 0) return new Date(chosen.getTime());
  const wall = Date.UTC(chosen.getUTCFullYear(), chosen.getUTCMonth(), chosen.getUTCDate(), 23, 59);
  return new Date(wall - parisOffsetMs(new Date(wall)));
}

/** Signing deadline for an envelope sent at `sentAt`; a sender-chosen date wins when it is in range. */
export function signingDeadlineFor(sentAt: Date, prefs: Pick<RetentionPrefs, "deadlineDays">, chosen?: Date | null): Date {
  if (chosen && !Number.isNaN(chosen.getTime())) {
    const min = addDays(sentAt, 1), max = addDays(sentAt, RANGES.deadlineDays.max);
    const end = endOfChosenDay(chosen);
    return new Date(Math.min(max.getTime(), Math.max(min.getTime(), end.getTime())));
  }
  return addDays(sentAt, prefs.deadlineDays);
}

export type LifecycleDates = { filesDeleteAt: Date | null; anonymiseAt: Date };

/** Completed: files after the signed-files period, the record after the evidence period. */
export function completedDates(completedAt: Date, prefs: Pick<RetentionPrefs, "signedFilesDays" | "evidenceYears">): LifecycleDates {
  return {
    filesDeleteAt: prefs.signedFilesDays === UNTIL_DELETED ? null : addDays(completedAt, prefs.signedFilesDays),
    anonymiseAt: addYears(completedAt, prefs.evidenceYears),
  };
}

/** Expired, declined or voided. */
export function endedDates(endedAt: Date, prefs: Pick<RetentionPrefs, "endedFilesDays" | "endedEvidenceYears">): LifecycleDates {
  return { filesDeleteAt: addDays(endedAt, prefs.endedFilesDays), anonymiseAt: addYears(endedAt, prefs.endedEvidenceYears) };
}

/** A shortened period never deletes sooner than this after the change, so nobody loses files without notice. */
export const SHORTENING_GRACE_DAYS = 2;
/** Older envelopes brought under the rules ("Apply to earlier envelopes") keep their files at least this long. */
export const ADOPTION_GRACE_DAYS = 7;
/** The sender is warned this long before files go, when the period was 30 days or more. */
export const FILES_WARNING_DAYS = 2;
/** File deletion waits this long at most for completion emails still queued with attachments. */
export const MAIL_WAIT_MAX_DAYS = 3;
/** Drafts: the owner is warned this long before deletion. */
export const DRAFT_WARNING_DAYS = 3;
/** Signing codes and sessions of ended envelopes. */
export const CODES_DAYS = 30;
/** Email bodies in the outbox; the delivery log (recipient, subject, status, dates) stays. */
export const MAIL_BODY_DAYS = 90;

export const notBefore = (date: Date, floor: Date) => (date.getTime() < floor.getTime() ? floor : date);

/** The single next thing that happens to an envelope's data, for lists and the detail view. */
export type NextLifecycleStep =
  | { kind: "deadline"; at: Date }
  | { kind: "files"; at: Date }
  | { kind: "anonymise"; at: Date }
  | { kind: "kept" }
  | { kind: "anonymised"; at: Date }
  | null;

export function nextLifecycleStep(e: {
  status: string; signingDeadline?: Date | null; filesDeleteAt?: Date | null; filesDeletedAt?: Date | null;
  anonymiseAt?: Date | null; anonymisedAt?: Date | null; completedAt?: Date | null;
}): NextLifecycleStep {
  if (e.anonymisedAt) return { kind: "anonymised", at: e.anonymisedAt };
  if (["SENT", "PARTIALLY_SIGNED"].includes(e.status)) return e.signingDeadline ? { kind: "deadline", at: e.signingDeadline } : null;
  if (!e.filesDeletedAt && e.filesDeleteAt) return { kind: "files", at: e.filesDeleteAt };
  if (!e.filesDeletedAt && e.status === "COMPLETED" && e.completedAt && e.anonymiseAt && !e.filesDeleteAt) return { kind: "kept" };
  if (e.anonymiseAt) return { kind: "anonymise", at: e.anonymiseAt };
  return null;
}
