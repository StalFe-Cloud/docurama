import { NextRequest } from "next/server";
import { db } from "@/lib/db";
import { SESSION_COOKIE, getSessionUser, hashPasswordAsync, recordAudit, sessionCookieAttributes } from "@/lib/auth";
import { jsonError, jsonOk } from "@/lib/serializers";
import { requestClientIp } from "@/lib/request-metadata";
import { otpRequestAllowed } from "@/lib/signer-auth";
import { InviteError, acceptInvitation, findInvitation, invitationSummary, unusable } from "@/lib/customer-invite";
import { PromoError } from "@/lib/promo";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ token: string }> };

/**
 * /join/<token>: a customer invited by a platform admin (src/lib/customer-invite.ts).
 *
 * GET   what the invitation gives, and whether the email already has an account
 * POST  { op: "create", firstName, lastName, password, organization, planCode?, consent }
 *         a new account (the email counts as verified) and its workspace
 *       { op: "accept", organization, planCode? }
 *         an existing account, signed in as the invited email, gets the workspace
 */
export async function GET(req: NextRequest, ctx: Ctx) {
  const { token } = await ctx.params;
  const ip = requestClientIp(req);
  if (ip !== "unknown" && !otpRequestAllowed(`join:${ip}`, 60, 10 * 60_000)) return jsonError("Too many requests. Please try again in a few minutes.", 429);
  const inv = await findInvitation(token);
  const why = unusable(inv);
  if (why || !inv) return jsonError(why ?? "This invitation link is not valid.", 410);
  const [summary, account, me] = await Promise.all([
    invitationSummary(inv),
    db.user.findUnique({ where: { email: inv.email }, select: { id: true } }),
    getSessionUser().catch(() => null),
  ]);
  return jsonOk({ ok: true, ...summary, accountExists: !!account, signedInAsInvitee: !!me && me.email.toLowerCase() === inv.email });
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const { token } = await ctx.params;
  const ip = requestClientIp(req);
  if (ip !== "unknown" && !otpRequestAllowed(`join-post:${ip}`, 20, 10 * 60_000)) return jsonError("Too many attempts. Please try again in a few minutes.", 429);
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const inv = await findInvitation(token);
  const why = unusable(inv);
  if (why || !inv) return jsonError(why ?? "This invitation link is not valid.", 410);
  const organization = String(body.organization ?? "").replace(/\s+/g, " ").trim();
  if (organization.length < 2 || organization.length > 80) return jsonError(inv.language === "fr" ? "Indiquez le nom de votre organisation (2 à 80 caractères)." : "Enter your organisation's name (2 to 80 characters).");
  const chosenPlan = typeof body.planCode === "string" ? body.planCode : null;

  try {
    if (body.op === "accept") {
      const me = await getSessionUser().catch(() => null);
      if (!me || me.email.toLowerCase() !== inv.email) return jsonError(`Sign in as ${inv.email} to accept this invitation.`, 401);
      const { tenantId } = await db.$transaction((tx) => acceptInvitation(tx, inv, { userId: me.id, organization, chosenPlan }));
      await recordAudit({ actor: inv.email, actorRole: me.role, actorUserId: me.id, tenantId, action: "customer_invitation.accepted_existing_account",
        resource: `customer-invitation:${inv.id}`, ip, detail: `New workspace "${organization}" for an existing account` });
      return jsonOk({ ok: true, tenantId });
    }

    if (body.op !== "create") return jsonError("Unknown operation");
    const firstName = String(body.firstName ?? "").trim();
    const lastName = String(body.lastName ?? "").trim();
    const password = String(body.password ?? "");
    const fr = inv.language === "fr";
    if (!firstName || !lastName || firstName.length > 40 || lastName.length > 40) return jsonError(fr ? "Indiquez votre prénom et votre nom." : "Enter your first and last name.");
    if (password.length < 10 || !/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
      return jsonError(fr ? "Le mot de passe doit faire au moins 10 caractères, avec au moins une lettre et un chiffre." : "Your password needs at least 10 characters, with at least one letter and one number.");
    }
    if (body.consent !== true) return jsonError(fr ? "Acceptez les conditions d'utilisation et la politique de confidentialité pour continuer." : "Please accept the Terms of Service and Privacy Policy to continue.");
    if (await db.user.findUnique({ where: { email: inv.email } })) return jsonError(fr ? "Un compte existe déjà pour cette adresse : connectez-vous." : "An account already exists for this email: sign in instead.", 409);

    const passwordHash = await hashPasswordAsync(password);
    const created = await db.$transaction(async (tx) => {
      const user = await tx.user.create({ data: {
        email: inv.email, passwordHash, firstName, lastName, role: "MEMBER", status: "ACTIVE", locale: inv.language === "fr" ? "fr" : "en",
        // The invitation reached this mailbox: that verifies it.
        emailVerifiedAt: new Date(),
      } });
      const { tenantId } = await acceptInvitation(tx, inv, { userId: user.id, organization, chosenPlan });
      await tx.consent.create({ data: { subjectEmail: inv.email, purpose: "tos_privacy_signup", source: "customer_invitation", grantedAt: new Date(), status: "GRANTED" } });
      return { user, tenantId };
    });
    const session = await db.session.create({ data: {
      userId: created.user.id, ip, userAgent: req.headers.get("user-agent")?.slice(0, 250) ?? null, expiresAt: new Date(Date.now() + 7 * 24 * 3600_000),
    } });
    await recordAudit({ actor: inv.email, actorRole: "MEMBER", actorUserId: created.user.id, subjectUserId: created.user.id, tenantId: created.tenantId,
      action: "user.signup.customer_invitation", resource: `user:${inv.email}`, ip, detail: `Joined from a customer invitation; workspace "${organization}"` });
    const res = jsonOk({ ok: true, token: session.id, tenantId: created.tenantId });
    res.headers.append("set-cookie", `${SESSION_COOKIE}=${session.id}; ${sessionCookieAttributes(req)}`);
    return res;
  } catch (error) {
    if (error instanceof InviteError || error instanceof PromoError) return jsonError(error.message, error.status);
    console.error("[join]", error);
    return jsonError("Joining failed. Please try again.", 500);
  }
}
