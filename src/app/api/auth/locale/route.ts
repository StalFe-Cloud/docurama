import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { jsonError, jsonOk } from "@/lib/serializers";
import { isLocale, localeCookieHeader } from "@/lib/locale";

/**
 * POST { locale: "en" | "fr" }: the language switcher. Sets the language
 * cookie, and for a signed-in person remembers it on the account, which the
 * portal and the emails sent to them follow.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { locale?: unknown };
  if (!isLocale(body.locale)) return jsonError("Unknown language");
  const me = await getSessionUser().catch(() => null);
  if (me) await db.user.update({ where: { id: me.id }, data: { locale: body.locale } }).catch(() => undefined);
  const res = jsonOk({ ok: true, locale: body.locale });
  res.headers.append("set-cookie", localeCookieHeader(body.locale));
  return res;
}
