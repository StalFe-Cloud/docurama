/**
 * The visitor's language on the server: the language cookie (set by the
 * switcher, by ?lang= in middleware, and at sign-in from the account), else
 * the browser's Accept-Language, else English.
 */
import { cookies, headers } from "next/headers";
import { LOCALE_COOKIE, fromAcceptLanguage, isLocale, type Locale } from "@/lib/locale";

export async function requestLocale(): Promise<Locale> {
  try {
    const fromCookie = (await cookies()).get(LOCALE_COOKIE)?.value?.toLowerCase();
    if (isLocale(fromCookie)) return fromCookie;
    return fromAcceptLanguage((await headers()).get("accept-language")) ?? "en";
  } catch {
    return "en";
  }
}
