/**
 * Coupon offer length, shared by the server (src/lib/promo.ts) and the admin
 * coupon form. 12 months is about 365 days, within Stripe's 730-day trial limit.
 */
export const MAX_FREE_MONTHS = 12;

/** The offer length in whole months (1 to MAX_FREE_MONTHS), or null when it is not one. */
export function parseOfferMonths(v: unknown): number | null {
  if (v === null || v === undefined || (typeof v === "string" && v.trim() === "")) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= MAX_FREE_MONTHS ? n : null;
}

export const OFFER_MONTHS_ERROR = `The offer length is a whole number of months, 1 to ${MAX_FREE_MONTHS}`;
