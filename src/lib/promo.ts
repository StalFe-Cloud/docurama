/**
 * Free-month coupon codes.
 *
 * An admin creates a code (Admin > Billing > Coupons) for one to three free
 * months on every plan or on chosen ones. Each code is one of two kinds:
 *
 *   No card   the plan is active at once, as a trial ending after the free
 *             months (Tenant.status TRIAL + trialEndsAt: billingBlock()
 *             in src/lib/billing.ts stops sending at the end until a term is
 *             paid). Reminders go 7 days and 1 day before.
 *   Card      the customer goes through checkout with their card; Stripe
 *             charges nothing until the free months end (a subscription
 *             trial), then renews as usual. In manual-payment mode (bank
 *             transfer, no card to take) it behaves like a no-card code.
 *
 * A workspace uses one code, ever: coupons never stack, and a workspace that
 * already pays for a plan cannot start one (it is for new subscriptions).
 * Codes come from signup (?code=), Settings > Billing, the pricing page and
 * customer invitations.
 */
import type { Prisma, PromoCode } from "@prisma/client";
import { db } from "@/lib/db";
import { paymentMode } from "@/lib/payments";
import { PLAN_ORDER, planDef, termCents } from "@/lib/plans";
import { shiftUtcMonth } from "@/lib/monthly-period";
import { randomBytes } from "node:crypto";

type Client = Prisma.TransactionClient | typeof db;

export const MAX_FREE_MONTHS = 3;
export const CODE_RE = /^[A-Z0-9][A-Z0-9-]{3,31}$/;

export class PromoError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export const normaliseCode = (v: unknown) => String(v ?? "").trim().toUpperCase().replace(/\s+/g, "");

/** A readable random code: DOC-XXXX-XXXX without look-alike characters. */
export function generateCode(prefix = "DOC"): string {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(8);
  const part = (from: number) => Array.from(bytes.subarray(from, from + 4), (b) => alphabet[b % alphabet.length]).join("");
  return `${prefix}-${part(0)}-${part(4)}`;
}

export const planList = (plans: string): string[] | "ALL" => (plans === "ALL" ? "ALL" : plans.split("|").filter(Boolean));
export const allowsPlan = (promo: Pick<PromoCode, "plans">, planCode: string) => promo.plans === "ALL" || planList(promo.plans).includes(planCode);

/** What a customer may see about a code (pricing banner, signup, billing). */
export function publicPromo(promo: PromoCode) {
  const plans = planList(promo.plans);
  return {
    code: promo.code, label: promo.label, freeMonths: promo.freeMonths,
    // In manual-payment mode a card code needs no card.
    cardRequired: promo.cardRequired && paymentMode() === "stripe",
    plans, planNames: plans === "ALL" ? "all plans" : plans.map((p) => planDef(p).name).join(", "),
    expiresAt: promo.expiresAt?.toISOString() ?? null,
  };
}

/** The code if it can still be used (for this plan, when given), else why not. */
export async function findUsablePromo(client: Client, rawCode: unknown, planCode?: string, now = new Date()): Promise<PromoCode> {
  const code = normaliseCode(rawCode);
  if (!code) throw new PromoError("Enter a code");
  const promo = await client.promoCode.findUnique({ where: { code } });
  if (!promo || !promo.active) throw new PromoError("This code is not valid", 404);
  if (promo.expiresAt && promo.expiresAt <= now) throw new PromoError("This code has expired", 410);
  if (promo.maxRedemptions !== null && promo.redemptionCount >= promo.maxRedemptions) throw new PromoError("This code has been fully used", 410);
  if (planCode && !allowsPlan(promo, planCode)) {
    throw new PromoError(`This code is for ${publicPromo(promo).planNames}, not ${planDef(planCode).name}`);
  }
  return promo;
}

export type Redeemed = { mode: "NO_CARD" | "CARD"; planCode: string; freeMonths: number; endsAt: Date | null; label: string };

/**
 * Apply a code to a workspace (in the caller's transaction). No card: the
 * plan starts now as a trial ending after the free months. Card: recorded as
 * PENDING; the next checkout for an allowed plan carries the free months
 * (pendingCardTrial()) and activation completes it.
 */
export async function redeemPromo(tx: Prisma.TransactionClient, input: {
  tenantId: string; userId?: string | null; code: unknown; planCode: string; source: "signup" | "billing" | "invitation"; now?: Date;
}): Promise<Redeemed> {
  const now = input.now ?? new Date();
  if (!PLAN_ORDER.includes(input.planCode as never)) throw new PromoError("Choose a plan");
  const promo = await findUsablePromo(tx, input.code, input.planCode, now);
  const tenant = await tx.tenant.findUnique({ where: { id: input.tenantId }, include: { subscriptions: { orderBy: { renewalAt: "desc" }, take: 1 }, promoRedemption: true } });
  if (!tenant) throw new PromoError("Workspace not found", 404);
  if (tenant.status === "SUSPENDED") throw new PromoError("This workspace is suspended", 403);
  if (tenant.promoRedemption) {
    if (tenant.promoRedemption.status === "PENDING" && tenant.promoRedemption.promoCodeId === promo.id) {
      return { mode: "CARD", planCode: tenant.promoRedemption.planCode, freeMonths: promo.freeMonths, endsAt: null, label: promo.label };
    }
    throw new PromoError("This workspace has already used a code: codes cannot be combined", 409);
  }
  const sub = tenant.subscriptions[0];
  if (sub && sub.status !== "CANCELED" && sub.renewalAt > now) {
    throw new PromoError("Codes start a new subscription, and this workspace already has an active plan", 409);
  }
  // Count the use only while there is room (concurrent redemptions cannot overshoot).
  const claimed = await tx.promoCode.updateMany({
    where: { id: promo.id, active: true, ...(promo.maxRedemptions !== null ? { redemptionCount: { lt: promo.maxRedemptions } } : {}) },
    data: { redemptionCount: { increment: 1 } },
  });
  if (claimed.count !== 1) throw new PromoError("This code has been fully used", 410);

  const card = promo.cardRequired && paymentMode() === "stripe";
  const endsAt = card ? null : shiftUtcMonth(now, promo.freeMonths);
  await tx.promoRedemption.create({ data: {
    promoCodeId: promo.id, tenantId: tenant.id, userId: input.userId ?? null, planCode: input.planCode, freeMonths: promo.freeMonths,
    mode: card ? "CARD" : "NO_CARD", status: card ? "PENDING" : "ACTIVE", source: input.source,
    startedAt: card ? null : now, endsAt,
  } });
  await tx.tenant.update({ where: { id: tenant.id }, data: {
    planCode: input.planCode,
    // No card: the plan runs as a trial until the free months end.
    ...(card ? {} : { status: "TRIAL", trialEndsAt: endsAt }),
  } });
  await tx.auditEvent.create({ data: {
    actor: input.userId ? `user:${input.userId}` : "Docurama", actorRole: "SYSTEM", action: "promo.redeemed",
    resource: `tenant:${tenant.slug}`, tenantId: tenant.id, tenantName: tenant.name, ip: "system", severity: "INFO",
    detail: `${promo.code} (${promo.label}): ${promo.freeMonths} free month(s) of ${planDef(input.planCode).name}, ${card ? "card at checkout" : `no card, until ${endsAt!.toISOString().slice(0, 10)}`} (${input.source})`,
  } });
  return { mode: card ? "CARD" : "NO_CARD", planCode: input.planCode, freeMonths: promo.freeMonths, endsAt, label: promo.label };
}

/** A card code waiting for this workspace's checkout: the free months to give, if the plan is allowed. */
export async function pendingCardTrial(client: Client, tenantId: string, planCode: string): Promise<{ redemptionId: string; freeMonths: number; code: string } | null> {
  const r = await client.promoRedemption.findUnique({ where: { tenantId }, include: { promoCode: true } });
  if (!r || r.mode !== "CARD" || r.status !== "PENDING" || !allowsPlan(r.promoCode, planCode)) return null;
  return { redemptionId: r.id, freeMonths: r.freeMonths, code: r.promoCode.code };
}

/** Whole days from now to the end of the free months (Stripe trial_period_days). */
export function trialDays(freeMonths: number, now = new Date()): number {
  return Math.max(1, Math.round((shiftUtcMonth(now, freeMonths).getTime() - now.getTime()) / 86_400_000));
}

/** Checkout activated with a trial: the card code is now running until the first charge. */
export async function startCardTrial(tx: Prisma.TransactionClient, tenantId: string, planCode: string, endsAt: Date, now = new Date()): Promise<void> {
  await tx.promoRedemption.updateMany({
    where: { tenantId, mode: "CARD", status: "PENDING" },
    data: { status: "ACTIVE", planCode, startedAt: now, endsAt },
  });
}

/** Coupon line for admin lists. */
export async function redemptionsFor(promoCodeId: string) {
  const rows = await db.promoRedemption.findMany({
    where: { promoCodeId }, orderBy: { createdAt: "desc" }, take: 200,
    include: { tenant: { select: { name: true, slug: true } } },
  });
  return rows.map((r) => ({
    id: r.id, tenantName: r.tenant.name, tenantSlug: r.tenant.slug, planCode: r.planCode, mode: r.mode, status: r.status,
    source: r.source, createdAt: r.createdAt.toISOString(), startedAt: r.startedAt?.toISOString() ?? null, endsAt: r.endsAt?.toISOString() ?? null,
  }));
}

const DAY_MS = 86_400_000;
const fmtDay = (d: Date) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" }).format(d);
const eur = (cents: number) => `€${(cents / 100).toFixed(2).replace(/\.00$/, "")}`;

/**
 * Worker pass: remind 7 days and 1 day before the free months end (what
 * happens next: the first charge, or choosing a term), then mark the
 * redemption ENDED once they have. Idempotent: each stage is claimed once.
 */
export async function runPromoPass(opts: { now?: Date; limit?: number } = {}): Promise<{ reminded: number; ended: number }> {
  const now = opts.now ?? new Date();
  const out = { reminded: 0, ended: 0 };
  const due = await db.promoRedemption.findMany({
    where: { status: "ACTIVE", endsAt: { gt: now, lte: new Date(now.getTime() + 7 * DAY_MS) }, reminders: { lt: 2 } },
    include: { tenant: { include: { subscriptions: { orderBy: { renewalAt: "desc" }, take: 1 } } } },
    take: opts.limit ?? 50,
  });
  for (const r of due) {
    const stage = r.endsAt!.getTime() - now.getTime() <= DAY_MS ? 2 : 1;
    if (r.reminders >= stage) continue;
    const sent = await db.$transaction(async (tx) => {
      const claimed = await tx.promoRedemption.updateMany({ where: { id: r.id, reminders: r.reminders }, data: { reminders: stage } });
      if (!claimed.count) return false;
      const owner = await tx.member.findFirst({ where: { tenantId: r.tenantId, status: "ACTIVE", role: { in: ["OWNER", "ADMIN"] } }, include: { user: true } });
      if (!owner) return false;
      const plan = planDef(r.planCode).name;
      const day = fmtDay(r.endsAt!);
      const sub = r.tenant.subscriptions[0];
      const when = stage === 2 ? "tomorrow" : `on ${day}`;
      const body = r.mode === "CARD" && sub
        ? `Your free period of ${plan} ends ${when}. Your card will then be charged ${eur(termCents(sub.planCode, sub.termMonths))} for the first ${sub.termMonths}-month term, and the term renews after that.\n\nNothing to do if you want to continue. To change your plan or cancel before the first charge, open Settings → Billing.`
        : `Your free period of ${plan} ends ${when}. To keep sending documents after that, choose a term in Settings → Billing; nothing is charged unless you do.\n\nSigned documents, certificates and verification keep working either way.`;
      await tx.mailOutbox.create({ data: {
        toEmail: owner.user.email, template: "BILLING",
        subject: `Your free ${plan} period ends ${stage === 2 ? "tomorrow" : `on ${day}`}`,
        bodyText: `Hello ${owner.user.firstName || ""},\n\n${body}`.replace("Hello ,", "Hello,"),
      } });
      return true;
    });
    if (sent) out.reminded++;
  }
  const ended = await db.promoRedemption.updateMany({ where: { status: "ACTIVE", endsAt: { lte: now } }, data: { status: "ENDED" } });
  out.ended = ended.count;
  return out;
}
