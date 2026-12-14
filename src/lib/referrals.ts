import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type Stripe from "stripe";
import { db } from "@/lib/db";
import { paymentMode, stripeClient } from "@/lib/payments";

/**
 * Referrals and the billing wallet.
 *
 * Every workspace has a shareable referral link (/welcome?ref=CODE). When a
 * workspace that signed up through it pays for a plan, and that first payment
 * has stood for REFERRAL_HOLD_DAYS without a refund, both sides earn credit:
 *
 *   - the inviting workspace: REFERRAL_REWARD_CENTS (default €20);
 *   - the new workspace:      REFERRAL_WELCOME_CENTS (default €10).
 *
 * Credit lives in the wallet (WalletEntry rows; the balance is their sum). In
 * Stripe mode each credit is copied to the Stripe customer balance, which
 * Stripe takes off the next invoice by itself; the invoice.paid webhook then
 * records how much was used (applyInvoiceToWallet). Without Stripe, credit
 * stays in the wallet and is shown on the billing page for the next invoice.
 *
 * Guards: no reward between workspaces that share a member, at most
 * REFERRAL_YEARLY_CAP rewards per inviting workspace per 365 days, one reward
 * per referred workspace (unique ref), and nothing for a refunded payment.
 */

function envCents(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isSafeInteger(v) && v >= 0 && v <= 100_000 ? v : fallback;
}
export const referralTerms = () => ({
  rewardCents: envCents("REFERRAL_REWARD_CENTS", 2000),
  welcomeCents: envCents("REFERRAL_WELCOME_CENTS", 1000),
  holdDays: Math.min(90, envCents("REFERRAL_HOLD_DAYS", 14)),
  yearlyCap: envCents("REFERRAL_YEARLY_CAP", 25),
});

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I

export function normaliseReferralCode(v: unknown): string | null {
  const code = String(v ?? "").trim().toUpperCase();
  return /^[A-Z0-9]{6,16}$/.test(code) ? code : null;
}

function newCode(): string {
  const bytes = randomBytes(8);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

/** The workspace's referral code, created on first use. */
export async function ensureReferralCode(tenantId: string): Promise<string> {
  const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { referralCode: true } });
  if (tenant?.referralCode) return tenant.referralCode;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newCode();
    try {
      const updated = await db.tenant.updateMany({ where: { id: tenantId, referralCode: null }, data: { referralCode: code } });
      if (updated.count) return code;
      const again = await db.tenant.findUnique({ where: { id: tenantId }, select: { referralCode: true } });
      if (again?.referralCode) return again.referralCode;
    } catch {
      // Code collision (unique index): try another.
    }
  }
  throw new Error("Could not create a referral code");
}

/** The inviting workspace's public name for a valid code (signup shows it), or null. */
export async function referrerForCode(code: unknown): Promise<{ id: string; name: string } | null> {
  const c = normaliseReferralCode(code);
  if (!c) return null;
  const t = await db.tenant.findUnique({ where: { referralCode: c }, select: { id: true, name: true, status: true } });
  return t && t.status !== "SUSPENDED" ? { id: t.id, name: t.name } : null;
}

/** Signup: remember who invited a brand-new workspace. Unknown codes are ignored, never an error. */
export async function attachReferral(tx: Prisma.TransactionClient, tenantId: string, code: unknown, now = new Date()): Promise<boolean> {
  const c = normaliseReferralCode(code);
  if (!c) return false;
  const referrer = await tx.tenant.findUnique({ where: { referralCode: c }, select: { id: true, status: true } });
  if (!referrer || referrer.id === tenantId || referrer.status === "SUSPENDED") return false;
  const updated = await tx.tenant.updateMany({
    where: { id: tenantId, referredByTenantId: null },
    data: { referredByTenantId: referrer.id, referredAt: now },
  });
  return updated.count > 0;
}

export async function walletBalanceCents(tenantId: string, client: Prisma.TransactionClient | typeof db = db): Promise<number> {
  const sum = await client.walletEntry.aggregate({ where: { tenantId }, _sum: { amountCents: true } });
  return sum._sum.amountCents ?? 0;
}

const refFor = (referredTenantId: string, side: "referrer" | "welcome") => `referral:${referredTenantId}:${side}`;

/**
 * Award referral credit for referred workspaces whose first paid payment has
 * stood for the hold period. Idempotent (unique refs); run by the worker.
 */
export async function runReferralPass({ limit = 50, now = new Date() } = {}): Promise<{ rewarded: number; skipped: number }> {
  const terms = referralTerms();
  const cutoff = new Date(now.getTime() - terms.holdDays * 86_400_000);
  const candidates = await db.tenant.findMany({
    where: {
      referredByTenantId: { not: null },
      walletEntries: { none: { ref: { startsWith: "referral:" } } },
      payments: { some: { status: "PAID", amountCents: { gt: 0 }, paidAt: { lte: cutoff } } },
    },
    select: { id: true, name: true, referredByTenantId: true },
    take: limit,
  });
  let rewarded = 0, skipped = 0;
  for (const t of candidates) {
    const referrerId = t.referredByTenantId!;
    await db.$transaction(async (tx) => {
      // The first paid payment must still be paid (a refund flips it to REFUNDED).
      const first = await tx.payment.findFirst({
        where: { tenantId: t.id, amountCents: { gt: 0 }, status: { in: ["PAID", "REFUNDED"] } },
        orderBy: { paidAt: "asc" },
      });
      const referrer = await tx.tenant.findUnique({ where: { id: referrerId }, select: { id: true, name: true, status: true } });
      const shared = await tx.member.count({
        where: { tenantId: referrerId, user: { memberships: { some: { tenantId: t.id } } } },
      });
      const yearAgo = new Date(now.getTime() - 365 * 86_400_000);
      const rewardsThisYear = await tx.walletEntry.count({
        where: { tenantId: referrerId, kind: "REFERRAL_REWARD", amountCents: { gt: 0 }, createdAt: { gte: yearAgo } },
      });
      const reason =
        !first || first.status !== "PAID" ? "the first payment was refunded"
        : !referrer || referrer.status === "SUSPENDED" ? "the inviting workspace is no longer active"
        : shared > 0 ? "both workspaces share a member"
        : null;
      if (reason) {
        // A zero entry closes the case so it is not re-examined every pass.
        await tx.walletEntry.create({ data: {
          tenantId: t.id, amountCents: 0, kind: "REFERRAL_WELCOME", ref: refFor(t.id, "welcome"),
          note: `Referral not rewarded: ${reason}`,
        } });
        skipped++;
        return;
      }
      await tx.walletEntry.create({ data: {
        tenantId: t.id, amountCents: terms.welcomeCents, kind: "REFERRAL_WELCOME", ref: refFor(t.id, "welcome"),
        note: `Welcome credit: invited by ${referrer!.name}`,
      } });
      const capped = rewardsThisYear >= terms.yearlyCap;
      await tx.walletEntry.create({ data: {
        tenantId: referrerId, amountCents: capped ? 0 : terms.rewardCents, kind: "REFERRAL_REWARD", ref: refFor(t.id, "referrer"),
        note: capped ? `Referral of ${t.name}: yearly limit of ${terms.yearlyCap} rewards reached` : `Referral reward: ${t.name} subscribed`,
      } });
      await tx.auditEvent.create({ data: {
        actor: "Docurama Billing", actorRole: "SYSTEM", action: "billing.referral_rewarded", resource: `tenant:${t.id}`,
        tenantId: referrerId, tenantName: referrer!.name, ip: "system",
        detail: `Referral of ${t.name}: ${capped ? "no reward (yearly limit)" : `${terms.rewardCents} cents`} to ${referrer!.name}, ${terms.welcomeCents} cents welcome credit to ${t.name}`,
      } });
      rewarded++;
    });
  }
  return { rewarded, skipped };
}

/**
 * Stripe mode: copy wallet credits not yet sent to the Stripe customer
 * balance (negative = credit), where Stripe takes them off the next invoice.
 * The entry id is the idempotency key, so a retry never doubles a credit.
 */
export async function syncWalletToStripe({ limit = 20 } = {}): Promise<{ synced: number }> {
  if (paymentMode() !== "stripe") return { synced: 0 };
  const pending = await db.walletEntry.findMany({
    where: { amountCents: { gt: 0 }, syncedAt: null, tenant: { paymentCustomers: { some: { provider: "stripe" } } } },
    include: { tenant: { select: { paymentCustomers: { where: { provider: "stripe" }, select: { externalId: true } } } } },
    orderBy: { createdAt: "asc" }, take: limit,
  });
  const stripe = stripeClient();
  let synced = 0;
  for (const entry of pending) {
    const customer = entry.tenant.paymentCustomers[0]?.externalId;
    if (!customer) continue;
    const txn = await stripe.customers.createBalanceTransaction(customer, {
      amount: -entry.amountCents, currency: entry.currency.toLowerCase(),
      description: entry.note.slice(0, 350), metadata: { app: "docurama", walletEntryId: entry.id },
    }, { idempotencyKey: `docurama-wallet-${entry.id}` });
    await db.walletEntry.update({ where: { id: entry.id }, data: { stripeTxnId: txn.id, syncedAt: new Date() } });
    synced++;
  }
  return { synced };
}

/**
 * A paid Stripe invoice that used customer-balance credit: record the use as a
 * wallet debit, once per invoice. Returns the cents applied.
 */
export async function applyInvoiceToWallet(invoice: Pick<Stripe.Invoice, "id" | "customer" | "starting_balance" | "ending_balance" | "number">): Promise<number> {
  const customerId = typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id;
  if (!customerId || !invoice.id) return 0;
  const start = invoice.starting_balance ?? 0, end = invoice.ending_balance ?? start;
  // Credit is a negative balance; using it moves the balance up towards zero.
  const applied = start < 0 ? Math.min(-start, Math.max(0, end - start)) : 0;
  if (!applied) return 0;
  const owner = await db.paymentCustomer.findFirst({ where: { provider: "stripe", externalId: customerId }, select: { tenantId: true } });
  if (!owner) return 0;
  try {
    await db.walletEntry.create({ data: {
      tenantId: owner.tenantId, amountCents: -applied, kind: "APPLIED", ref: `invoice:${invoice.id}`,
      note: `Applied to invoice ${invoice.number ?? invoice.id}`, syncedAt: new Date(),
    } });
  } catch {
    return 0; // already recorded (webhook replay)
  }
  return applied;
}

/** What Settings → Billing shows: the link, the counts and the ledger. */
export async function referralOverview(tenantId: string, origin: string) {
  const code = await ensureReferralCode(tenantId);
  const [invited, entries, balance] = await Promise.all([
    db.tenant.count({ where: { referredByTenantId: tenantId } }),
    db.walletEntry.findMany({ where: { tenantId }, orderBy: { createdAt: "desc" }, take: 50 }),
    walletBalanceCents(tenantId),
  ]);
  const terms = referralTerms();
  return {
    code,
    link: `${origin}/welcome?ref=${code}`,
    invited,
    rewarded: entries.filter((e) => e.kind === "REFERRAL_REWARD" && e.amountCents > 0).length,
    earnedCents: entries.filter((e) => e.kind === "REFERRAL_REWARD").reduce((s, e) => s + Math.max(0, e.amountCents), 0),
    balanceCents: balance,
    stripe: paymentMode() === "stripe",
    terms: { rewardCents: terms.rewardCents, welcomeCents: terms.welcomeCents, holdDays: terms.holdDays },
    entries: entries.map((e) => ({ id: e.id, at: e.createdAt.toISOString(), kind: e.kind, amountCents: e.amountCents, note: e.note })),
  };
}
