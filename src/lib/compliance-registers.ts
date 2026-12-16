/** Shared rules for the admin compliance registers (console, API and scripts/compliance-baseline.ts). */

/** Who owns compliance records: the publisher's management (never an invented role or person). */
export const COMPLIANCE_OWNER = "VOIRIA SAS (direction)";

/** Likelihood and impact on the console's 5-point scale. */
const LEVEL: Record<string, number> = { LOW: 2, MEDIUM: 3, HIGH: 4, CRITICAL: 5 };

/** Risk score shown out of 25: likelihood x impact. */
export function riskScore(likelihood: string, impact: string): number {
  return (LEVEL[likelihood] ?? 3) * (LEVEL[impact] ?? 3);
}

/** "2026-Q4" for a date in October to December 2026. */
export function currentQuarter(at: Date = new Date()): string {
  return `${at.getUTCFullYear()}-Q${Math.floor(at.getUTCMonth() / 3) + 1}`;
}
