import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { requestOrigin } from "@/lib/onboarding";
import { referralOverview, referrerForCode } from "@/lib/referrals";

export const dynamic = "force-dynamic";

/**
 * GET /api/billing/referrals            - the signed-in workspace's referral link and wallet.
 * GET /api/billing/referrals?code=CODE  - public: the inviting workspace's name, for the signup page.
 */
export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get("code");
  if (code !== null) {
    const referrer = await referrerForCode(code);
    return referrer
      ? NextResponse.json({ ok: true, referrer: { name: referrer.name } })
      : NextResponse.json({ error: "This referral link is not valid" }, { status: 404 });
  }
  try {
    const me = await requireUser();
    if (!me.tenantId) return NextResponse.json({ error: "No workspace on this account" }, { status: 400 });
    return NextResponse.json(await referralOverview(me.tenantId, requestOrigin(req)));
  } catch (error) {
    if (error instanceof Response) return error;
    throw error;
  }
}
