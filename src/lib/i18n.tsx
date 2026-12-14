"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import enMessages from "../../messages/en.json";
import frMessages from "../../messages/fr.json";
import { LOCALE_COOKIE, translate, trPlural as pluralFor, type Locale, type Vars } from "@/lib/locale";

export type { Locale } from "@/lib/locale";

/**
 * The browser's current language, for text built outside a component's
 * render (event handlers, helpers): T("Saved"). Inside components prefer
 * useI18n().tr, which also re-renders on a language switch. The server
 * never relies on this (portal screens render in the browser only).
 */
// The server writes the visitor's language into <html lang> (src/app/layout.tsx).
let activeLocale: Locale = typeof document !== "undefined" && document.documentElement.lang === "fr" ? "fr" : "en";
export const T = (text: string, vars?: Vars) => translate(activeLocale, text, vars);

const dictionaries: Record<Locale, any> = {
  en: enMessages,
  fr: frMessages,
};

interface I18nContextType {
  locale: Locale;
  setLocale: (l: Locale) => void;
  t: (path: string, fallback?: string) => string;
  /** English source text, translated (src/lib/locale.ts). */
  tr: (text: string, vars?: Vars) => string;
  trPlural: (count: number, one: string, other: string, vars?: Vars) => string;
  formatDate: (d: Date | string | number, options?: Intl.DateTimeFormatOptions) => string;
}

const I18nContext = createContext<I18nContextType>({
  locale: "en",
  setLocale: () => {},
  t: (_path, fallback) => fallback || "",
  tr: (text, vars) => translate("en", text, vars),
  trPlural: (count, one, other, vars) => pluralFor("en", count, one, other, vars),
  formatDate: (d) => String(d),
});

function getInitialLocale(): Locale {
  if (typeof document === "undefined") return "en";
  try {
    const cookies = document.cookie.split(";");
    const locCookie = cookies.find((c) => c.trim().startsWith("NEXT_LOCALE="));
    if (locCookie) {
      const val = locCookie.split("=")[1]?.trim().toLowerCase();
      if (val === "fr" || val === "en") return val as Locale;
    }

    const params = new URLSearchParams(window.location.search);
    const langParam = params.get("lang")?.toLowerCase();
    if (langParam === "fr" || langParam === "en") return langParam as Locale;

    if (navigator.language.startsWith("fr")) return "fr";
  } catch {
    // ignore server or restricted environment errors
  }
  return "en";
}

/**
 * initialLocale comes from the server (src/lib/locale-server.ts), so the
 * first paint is already in the right language. A nested provider can fix
 * the language for one page (the signing page follows the document's).
 * persist: false keeps a page's switch from changing the visitor's account
 * language (a signer is not the account holder).
 */
export function I18nProvider({ children, initialLocale, persist = true }: { children: React.ReactNode; initialLocale?: Locale; persist?: boolean }) {
  const [locale, setLocaleState] = useState<Locale>(() => initialLocale ?? getInitialLocale());

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const setLocale = (newLocale: Locale) => {
    setLocaleState(newLocale);
    document.documentElement.lang = newLocale;
    if (!persist) return;
    activeLocale = newLocale;
    document.cookie = `${LOCALE_COOKIE}=${newLocale};path=/;max-age=31536000;SameSite=Lax`;
    // Signed in: the account remembers it (emails to this person follow it too).
    void fetch("/api/auth/locale", { method: "POST", headers: { "content-type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ locale: newLocale }) }).catch(() => undefined);
  };
  const tr = (text: string, vars?: Vars) => translate(locale, text, vars);
  const trPlural = (count: number, one: string, other: string, vars?: Vars) => pluralFor(locale, count, one, other, vars);

  const t = (path: string, fallback?: string): string => {
    const dict = dictionaries[locale] || dictionaries.en;
    const parts = path.split(".");
    let current: any = dict;

    for (const part of parts) {
      if (current && typeof current === "object" && part in current) {
        current = current[part];
      } else {
        // Fallback to English dict if available
        let fb: any = dictionaries.en;
        for (const p of parts) {
          if (fb && typeof fb === "object" && p in fb) {
            fb = fb[p];
          } else {
            return fallback || path;
          }
        }
        return typeof fb === "string" ? fb : fallback || path;
      }
    }

    return typeof current === "string" ? current : fallback || path;
  };

  const formatDate = (d: Date | string | number, options?: Intl.DateTimeFormatOptions) => {
    const dateObj = d instanceof Date ? d : new Date(d);
    if (isNaN(dateObj.getTime())) return "";
    const locTag = locale === "fr" ? "fr-FR" : "en-GB";
    return new Intl.DateTimeFormat(
      locTag,
      options || { day: "numeric", month: "short", year: "numeric" }
    ).format(dateObj);
  };

  return (
    <I18nContext.Provider value={{ locale, setLocale, t, tr, trPlural, formatDate }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  return useContext(I18nContext);
}
