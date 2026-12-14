/**
 * Languages: English and French (src/lib/locale.ts).
 *
 * English text in the source is the message itself: tr("Send for signature")
 * looks it up in the French catalogue (messages/fr/<area>.json, a flat map
 * from the English text to its French) and falls back to the English when a
 * line is missing. {name} placeholders are filled from vars. The catalogue
 * is checked by e2e/i18n.test.ts: every tr("…") literal in src has a French
 * entry, and every French entry keeps the English placeholders.
 *
 * Pure: used by server code (emails, the certificate PDF, API errors) and by
 * components (useI18n().tr in src/lib/i18n.tsx).
 */
import common from "../../messages/fr/common.json";
import sign from "../../messages/fr/sign.json";
import email from "../../messages/fr/email.json";
import certificate from "../../messages/fr/certificate.json";
import verify from "../../messages/fr/verify.json";
import marketing from "../../messages/fr/marketing.json";
import auth from "../../messages/fr/auth.json";
import portal from "../../messages/fr/portal.json";
import admin from "../../messages/fr/admin.json";

export const LOCALES = ["en", "fr"] as const;
export type Locale = (typeof LOCALES)[number];
export const LOCALE_COOKIE = "NEXT_LOCALE";
export const LOCALE_NAMES: Record<Locale, string> = { en: "English", fr: "Français" };

/** Set-Cookie value for the language cookie (a year, the whole site). */
export const localeCookieHeader = (locale: Locale) => `${LOCALE_COOKIE}=${locale}; Path=/; Max-Age=31536000; SameSite=Lax`;

export const isLocale = (v: unknown): v is Locale => v === "en" || v === "fr";
export const asLocale = (v: unknown, fallback: Locale = "en"): Locale => (isLocale(v) ? v : fallback);

/** The French catalogue, all areas merged. */
export const FR: Readonly<Record<string, string>> = Object.freeze({
  ...common, ...sign, ...email, ...certificate, ...verify, ...marketing, ...auth, ...portal, ...admin,
});

export type Vars = Record<string, string | number | null | undefined>;

const fill = (text: string, vars?: Vars) =>
  vars ? text.replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] === undefined || vars[k] === null ? m : String(vars[k]))) : text;

/** The text in this language, placeholders filled. */
export function translate(locale: Locale, text: string, vars?: Vars): string {
  return fill(locale === "fr" ? FR[text] ?? text : text, vars);
}

/**
 * Marks text kept in data (feature lists, FAQ, plan catalogue) for
 * translation: it is translated where it is shown, with tr(item.title).
 * The catalogue check (e2e/i18n.test.ts) sees msg("…") like tr("…").
 */
export const msg = (text: string) => text;

/** A translator bound to a language: trFor("fr")("Signed"). */
export const trFor = (locale: Locale) => (text: string, vars?: Vars) => translate(locale, text, vars);

/**
 * Singular or plural by the language's rule (French: 0 and 1 are singular),
 * then translated: trPlural(locale, n, "{count} file", "{count} files").
 */
export function trPlural(locale: Locale, count: number, one: string, other: string, vars?: Vars): string {
  const singular = locale === "fr" ? Math.abs(count) < 2 : count === 1;
  return translate(locale, singular ? one : other, { count, ...vars });
}

export const intlTag = (locale: Locale) => (locale === "fr" ? "fr-FR" : "en-GB");

/** "18 December 2026" / "18 décembre 2026", in Paris time like every date we send. */
export function longDate(locale: Locale, d: Date | string | number): string {
  const date = d instanceof Date ? d : new Date(d);
  if (!Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat(intlTag(locale), { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" }).format(date);
}

/** Picks the language a browser prefers among ours, from an Accept-Language header. */
export function fromAcceptLanguage(header: string | null | undefined): Locale | null {
  if (!header) return null;
  const ranked = header.split(",").map((part) => {
    const [tag, q] = part.trim().split(";q=");
    return { tag: tag.toLowerCase(), q: q ? Number(q) : 1 };
  }).sort((a, b) => b.q - a.q);
  for (const { tag } of ranked) {
    if (tag.startsWith("fr")) return "fr";
    if (tag.startsWith("en")) return "en";
  }
  return null;
}
