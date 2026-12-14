/**
 * The workspace profile: whether a workspace is an organisation or one person,
 * and the optional company details an organisation can add.
 *
 * Shared by the welcome wizard (src/components/onboarding/welcome-wizard.tsx),
 * Settings → Account and the server handlers that save it, so the lists and
 * rules are the same everywhere.
 */
export const ACCOUNT_TYPES = ["ORGANIZATION", "INDIVIDUAL"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export function asAccountType(v: unknown): AccountType | undefined {
  return v === "ORGANIZATION" || v === "INDIVIDUAL" ? v : undefined;
}

export const INDUSTRIES = [
  "Logistics & Transport", "Legal & Notary", "Finance & Insurance", "Healthcare & Life Sciences", "Real Estate",
  "Technology & SaaS", "Manufacturing", "Retail & E-commerce", "Education", "Public Sector", "Other",
];
export const COMPANY_SIZES = ["1-10", "11-50", "51-200", "201-1000", "1000+"];

export const WORKSPACE_NAME_MAX = 80;
