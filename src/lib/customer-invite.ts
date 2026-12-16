/**
 * Customer invitations: a platform admin invites a new customer by email.
 *
 *   With a plan     the workspace starts on the plan the admin chose, with
 *                   its seat count, either free for 1 to 12 months or
 *                   complimentary (no end, never charged). Both run as a
 *                   Subscription under the "complimentary" provider, which
 *                   the renewal engine never charges; a time-limited one
 *                   ends like a trial (billingBlock in src/lib/billing.ts),
 *                   and the customer then chooses a term in Settings > Billing.
 *   Without a plan  they choose a plan as at signup; a coupon the admin
 *                   attached is applied when they join (src/lib/promo.ts).
 *
 * The link (/join/<token>) is valid 14 days; only the token's SHA-256 is
 * stored, so a resend issues a new link and the old one stops working. The
 * customer sets their name and password (the email counts as verified: the
 * link reached that mailbox), or signs in if they already have an account.
 * The email and the join page are in English or French.
 */
import { createHash, randomBytes } from "node:crypto";
import type { CustomerInvitation, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { queueMail } from "@/lib/onboarding";
import { PLAN_ORDER, SELF_SERVE_PLANS, planDef, planHasFreeTrial } from "@/lib/plans";
import { shiftUtcMonth } from "@/lib/monthly-period";
import { findUsablePromo, publicPromo, redeemPromo } from "@/lib/promo";

export const INVITE_DAYS = 14;
export const MAX_INVITE_FREE_MONTHS = 12;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export class InviteError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export const tokenHash = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
const clean = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export type InviteDraft = {
  email: string; name: string | null; company: string | null; language: "en" | "fr";
  access: "PLAN" | "NONE"; planCode: string | null; seats: number | null;
  freeMonths: number; complimentary: boolean; promoCodeId: string | null; message: string | null;
};

/** Check what the admin entered; throws InviteError with a sentence they can act on. */
export async function draftInvitation(data: Record<string, unknown>): Promise<InviteDraft> {
  const email = clean(data.email, 254).toLowerCase();
  if (!EMAIL_RE.test(email)) throw new InviteError("Enter the customer's email address");
  const language = data.language === "fr" ? "fr" : "en";
  const access = data.access === "NONE" ? "NONE" : "PLAN";
  let planCode: string | null = null;
  let seats: number | null = null;
  let freeMonths = 0;
  let complimentary = false;
  let promoCodeId: string | null = null;
  if (access === "PLAN") {
    planCode = clean(data.planCode, 20).toUpperCase();
    if (!PLAN_ORDER.includes(planCode as never)) throw new InviteError("Choose the plan they get");
    complimentary = data.complimentary === true;
    if (!complimentary) {
      freeMonths = Math.round(Number(data.freeMonths ?? 1));
      if (!(freeMonths >= 1 && freeMonths <= MAX_INVITE_FREE_MONTHS)) throw new InviteError(`Free period: 1 to ${MAX_INVITE_FREE_MONTHS} months, or complimentary`);
    }
    if (data.seats !== undefined && data.seats !== null && data.seats !== "") {
      seats = Math.round(Number(data.seats));
      if (!(seats >= 1 && seats <= 10_000)) throw new InviteError("Seats: 1 or more");
    }
  } else if (data.promoCode) {
    const promo = await findUsablePromo(db, data.promoCode).catch((error: Error) => { throw new InviteError(`Coupon: ${error.message}`); });
    promoCodeId = promo.id;
  }
  return {
    email, name: clean(data.name, 120) || null, company: clean(data.company, 80) || null, language, access,
    planCode, seats, freeMonths, complimentary, promoCodeId, message: String(data.message ?? "").trim().slice(0, 2000) || null,
  };
}

/** What the customer gets, in their language, for the email and the join page. */
export function offerLine(inv: Pick<CustomerInvitation, "access" | "planCode" | "seats" | "freeMonths" | "complimentary" | "language">, couponText?: string | null): string {
  const fr = inv.language === "fr";
  if (inv.access === "PLAN" && inv.planCode) {
    const plan = planDef(inv.planCode).name;
    const seats = inv.seats ? (fr ? ` pour ${inv.seats} utilisateur${inv.seats > 1 ? "s" : ""}` : ` for ${inv.seats} user${inv.seats > 1 ? "s" : ""}`) : "";
    if (inv.complimentary) return fr ? `L'offre ${plan}${seats}, offerte (sans carte, sans date de fin).` : `The ${plan} plan${seats}, complimentary (no card, no end date).`;
    const m = inv.freeMonths;
    return fr ? `L'offre ${plan}${seats}, avec ${m} mois offert${m > 1 ? "s" : ""}, sans carte.` : `The ${plan} plan${seats}, with ${m} month${m > 1 ? "s" : ""} on us, no card needed.`;
  }
  if (couponText) return fr ? `Choisissez votre offre ; ${couponText}` : `Choose your plan; ${couponText}`;
  return fr ? "Choisissez l'offre qui vous convient au moment de créer votre espace." : "Choose the plan that suits you when you create your workspace.";
}

function couponTextFor(promo: Awaited<ReturnType<typeof publicPromo>> | null, language: string): string | null {
  if (!promo) return null;
  const m = promo.freeMonths;
  return language === "fr"
    ? `${m} mois offert${m > 1 ? "s" : ""} avec le code ${promo.code}${promo.cardRequired ? " (carte demandée au paiement, rien n'est prélevé avant la fin)" : ", sans carte"}.`
    : `${m} month${m > 1 ? "s" : ""} on us with code ${promo.code}${promo.cardRequired ? " (card at checkout, nothing charged until it ends)" : ", no card needed"}.`;
}

async function sendInvitationMail(inv: CustomerInvitation, token: string, origin: string, inviter: string) {
  const link = `${origin}/join/${token}`;
  const promo = inv.promoCodeId ? await db.promoCode.findUnique({ where: { id: inv.promoCodeId } }) : null;
  const offer = offerLine(inv, couponTextFor(promo ? publicPromo(promo) : null, inv.language));
  const fr = inv.language === "fr";
  const greet = inv.name ? (fr ? `Bonjour ${inv.name},` : `Hello ${inv.name},`) : (fr ? "Bonjour," : "Hello,");
  const until = new Intl.DateTimeFormat(fr ? "fr-FR" : "en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" }).format(inv.expiresAt);
  const body = (fr ? [
    greet, "",
    `${inviter} vous invite à rejoindre Docurama${inv.company ? ` pour ${inv.company}` : ""} : signature électronique scellée et vérifiable, conforme eIDAS.`, "",
    `Ce qui vous attend : ${offer}`, "",
    ...(inv.message ? [inv.message, ""] : []),
    "Créez votre accès (nom et mot de passe, rien d'autre) :", link, "",
    `Ce lien est personnel et valable jusqu'au ${until}. Si vous n'attendiez pas ce message, ignorez-le.`, "",
    "VOIRIA SAS - 1 Rue Marguerin, 75014 Paris, France",
  ] : [
    greet, "",
    `${inviter} invites you to Docurama${inv.company ? ` for ${inv.company}` : ""}: sealed, verifiable electronic signatures, eIDAS-compliant.`, "",
    `What you get: ${offer}`, "",
    ...(inv.message ? [inv.message, ""] : []),
    "Set up your access (a name and a password, nothing else):", link, "",
    `This link is personal and valid until ${until}. If you weren't expecting this email, you can ignore it.`, "",
    "VOIRIA SAS - 1 Rue Marguerin, 75014 Paris, France",
  ]).join("\n");
  await queueMail({
    to: inv.email, template: "CUSTOMER_INVITE", linkUrl: link, body,
    subject: fr ? `${inviter} vous invite sur Docurama` : `${inviter} invites you to Docurama`,
  });
}

/** Create and email an invitation; returns the link (shown once to the admin). */
export async function createCustomerInvitation(draft: InviteDraft, admin: { id: string; name: string }, origin: string): Promise<{ invitation: CustomerInvitation; link: string }> {
  const pending = await db.customerInvitation.findFirst({ where: { email: draft.email, status: "PENDING", expiresAt: { gt: new Date() } } });
  if (pending) throw new InviteError(`${draft.email} already has a pending invitation: resend or revoke it`, 409);
  const token = newToken();
  const invitation = await db.customerInvitation.create({ data: {
    ...draft, tokenHash: tokenHash(token), expiresAt: new Date(Date.now() + INVITE_DAYS * 86_400_000), lastSentAt: new Date(), createdById: admin.id,
  } });
  await sendInvitationMail(invitation, token, origin, admin.name);
  return { invitation, link: `${origin}/join/${token}` };
}

/** A new link (the previous one stops working), valid 14 more days, emailed again. */
export async function resendCustomerInvitation(id: string, admin: { name: string }, origin: string): Promise<{ invitation: CustomerInvitation; link: string }> {
  const inv = await db.customerInvitation.findUnique({ where: { id } });
  if (!inv) throw new InviteError("Invitation not found", 404);
  if (inv.status !== "PENDING") throw new InviteError(`This invitation is ${inv.status.toLowerCase()}`, 409);
  const token = newToken();
  const invitation = await db.customerInvitation.update({ where: { id }, data: {
    tokenHash: tokenHash(token), expiresAt: new Date(Date.now() + INVITE_DAYS * 86_400_000), resendCount: { increment: 1 }, lastSentAt: new Date(),
  } });
  await sendInvitationMail(invitation, token, origin, admin.name);
  return { invitation, link: `${origin}/join/${token}` };
}

export async function findInvitation(token: string): Promise<CustomerInvitation | null> {
  if (!token || token.length > 128) return null;
  return db.customerInvitation.findUnique({ where: { tokenHash: tokenHash(token) } });
}

/** Why a link cannot be used, or null when it can. */
export function unusable(inv: CustomerInvitation | null, now = new Date()): string | null {
  if (!inv || inv.status === "REVOKED") return "This invitation link is not valid. Ask the person who invited you for a new one.";
  if (inv.status === "ACCEPTED") return "This invitation has already been used. Sign in to your workspace.";
  if (inv.expiresAt <= now) return "This invitation has expired. Ask the person who invited you for a new one.";
  return null;
}

/** What the join page shows (no internal ids). */
export async function invitationSummary(inv: CustomerInvitation) {
  const promo = inv.promoCodeId ? await db.promoCode.findUnique({ where: { id: inv.promoCodeId } }) : null;
  const coupon = promo && promo.active ? publicPromo(promo) : null;
  return {
    email: inv.email, name: inv.name, company: inv.company, language: inv.language, access: inv.access,
    plan: inv.planCode ? { code: inv.planCode, name: planDef(inv.planCode).name } : null,
    seats: inv.seats, freeMonths: inv.freeMonths, complimentary: inv.complimentary,
    coupon, offer: offerLine(inv, couponTextFor(coupon, inv.language)), message: inv.message, expiresAt: inv.expiresAt.toISOString(),
    choosablePlans: inv.access === "NONE" ? SELF_SERVE_PLANS.filter((p) => !coupon || coupon.plans === "ALL" || coupon.plans.includes(p)) : [],
  };
}

/**
 * Create the customer's workspace on the invitation's terms (in the caller's
 * transaction): the plan given (free months or complimentary) or the plan
 * they chose (with the coupon, if any). Marks the invitation accepted.
 */
export async function acceptInvitation(tx: Prisma.TransactionClient, inv: CustomerInvitation, input: {
  userId: string; organization: string; chosenPlan?: string | null; now?: Date;
}): Promise<{ tenantId: string }> {
  const now = input.now ?? new Date();
  const claimed = await tx.customerInvitation.updateMany({ where: { id: inv.id, status: "PENDING", expiresAt: { gt: now } }, data: { status: "ACCEPTED", acceptedAt: now } });
  if (claimed.count !== 1) throw new InviteError("This invitation can no longer be used", 410);
  const name = input.organization.trim().slice(0, 80) || inv.company || "My workspace";
  const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "org"}-${randomBytes(3).toString("hex")}`;

  let tenantId: string;
  if (inv.access === "PLAN" && inv.planCode) {
    const plan = planDef(inv.planCode);
    const tenant = await tx.tenant.create({ data: { name, slug, planCode: inv.planCode, status: "ACTIVE", locale: inv.language === "fr" ? "fr" : "en", createdAt: now } });
    tenantId = tenant.id;
    // Never charged: the renewal engine only renews manual subscriptions.
    await tx.subscription.create({ data: {
      tenantId, planCode: inv.planCode, provider: "complimentary", paymentMethod: "Complimentary",
      status: inv.complimentary ? "ACTIVE" : "TRIALING",
      renewalAt: inv.complimentary ? shiftUtcMonth(now, 1200) : shiftUtcMonth(now, inv.freeMonths),
      termMonths: 1, mrrEur: 0, monthlyEurOverride: 0,
      seats: inv.seats ?? Math.min(plan.seatLimit, 10), seatLimitOverride: inv.seats ?? null,
      usageAnchorAt: now, paymentAnchorAt: now,
    } });
  } else {
    const chosen = String(input.chosenPlan ?? "").toUpperCase();
    const planCode = SELF_SERVE_PLANS.includes(chosen as never) ? chosen : "SOLO";
    const trialDays = (await tx.platformSetting.findUnique({ where: { id: "singleton" } }))?.trialLengthDays ?? 14;
    const tenant = await tx.tenant.create({ data: {
      name, slug, planCode, status: "TRIAL", locale: inv.language === "fr" ? "fr" : "en", createdAt: now,
      trialEndsAt: new Date(now.getTime() + (planHasFreeTrial(planCode) ? trialDays * 86_400_000 : 0)),
    } });
    tenantId = tenant.id;
    if (inv.promoCodeId) {
      const promo = await tx.promoCode.findUnique({ where: { id: inv.promoCodeId } });
      if (promo) await redeemPromo(tx, { tenantId, userId: input.userId, code: promo.code, planCode, source: "invitation", now });
    }
  }
  await tx.member.create({ data: { userId: input.userId, tenantId, role: "OWNER", status: "ACTIVE" } });
  await tx.user.update({ where: { id: input.userId }, data: { activeTenantId: tenantId } });
  await tx.customerInvitation.update({ where: { id: inv.id }, data: { tenantId } });
  await tx.auditEvent.create({ data: {
    actor: inv.email, actorRole: "MEMBER", actorUserId: input.userId, action: "customer_invitation.accepted",
    resource: `customer-invitation:${inv.id}`, tenantId, tenantName: name, ip: "system", severity: "INFO",
    detail: `${inv.email} joined: ${offerLine({ ...inv, language: "en" })}`,
  } });
  return { tenantId };
}
