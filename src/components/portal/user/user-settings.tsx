"use client";

import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/client";
import { ErrorState, PageHeader, cn } from "@/components/portal/shared";
import { AccountTab } from "@/components/portal/user/settings/settings-account";
import { ProfileTab } from "@/components/portal/user/settings/settings-profile";
import { UsersTab } from "@/components/portal/user/settings/settings-users";
import { EsignTab } from "@/components/portal/user/settings/settings-esign";
import { NotificationsTab } from "@/components/portal/user/settings/settings-notifications";
import { PersonalizationTab } from "@/components/portal/user/settings/settings-personalization";
import { SmsTab } from "@/components/portal/user/settings/settings-sms";
import { ApiTab } from "@/components/portal/user/settings/settings-api";
import { McpTab } from "@/components/portal/user/settings/settings-mcp";
import { BillingTab } from "@/components/portal/user/settings/settings-billing";
import { SsoTab } from "@/components/portal/user/settings/settings-sso";
import { RetentionTab } from "@/components/portal/user/settings/settings-retention";

import { useI18n, T } from "@/lib/i18n";
export const SETTINGS_TABS = [
  { key: "account", get label() { return T("Account"); } },
  { key: "profile", get label() { return T("Profile"); } },
  { key: "users", get label() { return T("Users"); } },
  { key: "billing", get label() { return T("Billing"); } },
  { key: "sso", label: "SSO" },
  { key: "esign", get label() { return T("eSign"); } },
  { key: "retention", get label() { return T("Data & retention"); } },
  { key: "notifications", get label() { return T("Notifications"); } },
  { key: "personalization", get label() { return T("Personalization"); } },
  { key: "sms", label: "SMS" },
  { key: "api", label: "API" },
  { key: "mcp", label: "MCP" },
] as const;

export type SettingsTabKey = (typeof SETTINGS_TABS)[number]["key"];

export function UserSettings({ tab, onTabChange }: { tab: SettingsTabKey; onTabChange: (t: SettingsTabKey) => void }) {
  const { tr } = useI18n();
  const { isError, error, refetch } = useQuery({
    queryKey: ["workspace", "settings"],
    queryFn: () => apiGet<unknown>("/api/workspace/settings"),
    staleTime: 10_000,
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title={tr("Settings")}
        description={tr("Account & security, profile & signatures, users, digital signatures (eSign), notifications, SMS delivery, API and MCP - every change is persisted and audit-logged.")}
      />

      {/* Tab bar - each tab is a real URL (/settings/{tab}) so it can be
          deep-linked, bookmarked and restored with the back button. */}
      <nav aria-label={tr("Settings sections")} className="docurama-scroll -mx-1 flex gap-1 overflow-x-auto pb-1">
        {SETTINGS_TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => onTabChange(t.key)}
            aria-current={tab === t.key ? "true" : undefined}
            className={cn(
              "min-h-10 shrink-0 rounded-lg px-4 text-sm font-medium transition-colors",
              tab === t.key
                ? "bg-primary text-primary-foreground"
                : "text-foreground/80 hover:bg-accent hover:text-foreground",
              "focus-visible:outline-2 focus-visible:outline-ring",
            )}
          >
            {t.label}
          </button>
        ))}
      </nav>

      {/* One mounted tab at a time - each fetches exactly its own data. */}
      {tab === "account" && <AccountTab />}
      {tab === "profile" && <ProfileTab />}
      {tab === "users" && <UsersTab />}
      {tab === "billing" && <BillingTab />}
      {tab === "sso" && <SsoTab />}
      {tab === "esign" && <EsignTab />}
      {tab === "retention" && <RetentionTab />}
      {tab === "notifications" && <NotificationsTab />}
      {tab === "personalization" && <PersonalizationTab />}
      {tab === "sms" && <SmsTab />}
      {tab === "api" && <ApiTab />}
      {tab === "mcp" && <McpTab />}

      {isError && (
        <div className="mt-4">
          <ErrorState message={(error as Error).message} onRetry={() => refetch()} />
        </div>
      )}
    </div>
  );
}
