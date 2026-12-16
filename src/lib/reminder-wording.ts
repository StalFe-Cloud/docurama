/**
 * Suggested wording for a manual reminder: a draft the sender can edit,
 * built only from facts the envelope already holds (who is waiting, whether
 * they opened it, the deadline, the page count) in the signer's language.
 * No AI and no external service: the same input always gives the same text.
 */
import { longDate, type Locale } from "@/lib/locale";

const DAY_MS = 86_400_000;

export type ReminderFacts = {
  signerName: string;
  senderName: string;
  title: string;
  pages?: number | null;
  /** When the signer first opened the document, if they did. */
  openedAt?: Date | null;
  signingDeadline?: Date | null;
  locale: Locale;
  now?: Date;
};

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? "";

function daysBetween(from: Date, to: Date): number {
  return Math.max(0, Math.round((to.getTime() - from.getTime()) / DAY_MS));
}

export function suggestReminder(f: ReminderFacts): string {
  const now = f.now ?? new Date();
  const signer = firstName(f.signerName);
  const sender = firstName(f.senderName);
  const opened = f.openedAt ? daysBetween(f.openedAt, now) : null;
  const left = f.signingDeadline ? Math.ceil((f.signingDeadline.getTime() - now.getTime()) / DAY_MS) : null;
  const pages = f.pages && f.pages > 0 ? f.pages : null;

  if (f.locale === "fr") {
    const hello = signer ? `Bonjour ${signer},` : "Bonjour,";
    const what = `je reviens vers vous au sujet de « ${f.title} »${pages ? ` (${pages} page${pages > 1 ? "s" : ""})` : ""}.`;
    const seen = opened === null ? "" : opened === 0 ? " Vous l'avez ouvert aujourd'hui." : ` Vous l'avez ouvert il y a ${opened} jour${opened > 1 ? "s" : ""}.`;
    const when = left === null
      ? " Il attend encore votre signature."
      : left <= 0 ? " La date limite de signature est aujourd'hui."
      : ` Il reste ${left} jour${left > 1 ? "s" : ""} pour signer (avant le ${longDate("fr", f.signingDeadline!)}).`;
    const ask = " Si un point n'est pas clair, vous pouvez me poser une question depuis la page de signature.";
    return `${hello} ${what}${seen}${when}${ask}\n\nMerci${sender ? `, ${sender}` : ""}`;
  }

  const hello = signer ? `Hello ${signer},` : "Hello,";
  const what = `a quick note about "${f.title}"${pages ? ` (${pages} page${pages > 1 ? "s" : ""})` : ""}.`;
  const seen = opened === null ? "" : opened === 0 ? " You opened it today." : ` You opened it ${opened} day${opened > 1 ? "s" : ""} ago.`;
  const when = left === null
    ? " It is still waiting for your signature."
    : left <= 0 ? " The signing deadline is today."
    : ` There ${left > 1 ? "are" : "is"} ${left} day${left > 1 ? "s" : ""} left to sign (by ${longDate("en", f.signingDeadline!)}).`;
  const ask = " If anything is unclear, you can ask me a question from the signing page.";
  return `${hello} ${what}${seen}${when}${ask}\n\nThank you${sender ? `, ${sender}` : ""}`;
}
