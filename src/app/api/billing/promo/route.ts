import { NextRequest } from "next/server";
import { requireUser, recordAudit } from "@/lib/auth";
import { db } from "@/lib/db";
import { jsonError, jsonOk } from "@/lib/serializers";
import { requestClientIp } from "@/lib/request-metadata";
import { otpRequestAllowed } from "@/lib/signer-auth";
import { PromoError, findUsablePromo, publicPromo, redeemPromo } from "@/lib/promo";
import { PLAN_ORDER } from "@/lib/plans";

export const dynamic = "force-dynamic";

/**
 * Free-month coupons (src/lib/promo.ts).
 *
 * GET  ?code=…&plan=…  what a code gives, for the pricing banner and signup
 *                      (public; rate-limited per address so codes are not guessed)
 * POST { code, planCode }  a workspace admin applies a code (Settings → Billing)
 */
export async function GET(req: NextRequest) {
  const ip = requestClientIp(req);
  if (ip !== "unknown" && !otpRequestAllowed(`promo:${ip}`, 30, 10 * 60_000)) return jsonError("Too many code checks. Please try again in a few minutes.", 429);
  const code = req.nextUrl.searchParams.get("code");
  const plan = req.nextUrl.searchParams.get("plan")?.toUpperCase() || undefined;
  try {
    const promo = await findUsablePromo(db, code, plan && PLAN_ORDER.includes(plan as never) ? plan : undefined);
    return jsonOk({ ok: true, promo: publicPromo(promo) });
  } catch (error) {
    if (error instanceof PromoError) return jsonError(error.message, error.status);
    throw error;
  }
}

export async function POST(req: NextRequest) {
  try {
    const me = await requireUser();
    if (!me.tenantId) return jsonError("No workspace on this account", 400);
    if (!["OWNER", "ADMIN"].includes(me.workspaceRole ?? "") && me.role !== "PLATFORM_ADMIN") return jsonError("Only workspace admins can apply a code", 403);
    if (!otpRequestAllowed(`promo-redeem:${me.tenantId}`, 10, 10 * 60_000)) return jsonError("Too many attempts. Please try again in a few minutes.", 429);
    const body = (await req.json().catch(() => ({}))) as { code?: unknown; planCode?: unknown };
    const tenant = await db.tenant.findUnique({ where: { id: me.tenantId }, select: { planCode: true } });
    const planCode = String(body.planCode ?? tenant?.planCode ?? "").toUpperCase();
    const result = await db.$transaction((tx) => redeemPromo(tx, { tenantId: me.tenantId!, userId: me.id, code: body.code, planCode, source: "billing" }));
    await recordAudit({
      actor: `${me.firstName} ${me.lastName}`.trim() || me.email, actorRole: me.role, actorUserId: me.id, tenantId: me.tenantId,
      action: "billing.promo_applied", resource: `tenant:${me.tenantSlug}`, ip: requestClientIp(req),
      detail: `${result.label}: ${result.freeMonths} free month(s), ${result.mode === "CARD" ? "card at checkout" : "no card"}`,
    });
    const months = `${result.freeMonths} free month${result.freeMonths > 1 ? "s" : ""}`;
    return jsonOk({
      ok: true, ...result, endsAt: result.endsAt?.toISOString() ?? null,
      message: result.mode === "CARD"
        ? `Code applied: ${months}. Choose a term and add your card; nothing is charged until the free period ends.`
        : `Code applied: ${months} of the plan, active now. No card needed.`,
    });
  } catch (error) {
    if (error instanceof Response) return error;
    if (error instanceof PromoError) return jsonError(error.message, error.status);
    console.error("[billing/promo]", error);
    return jsonError("The code could not be applied. Please try again.", 500);
  }
}
