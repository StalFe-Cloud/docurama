"use client";

import { Building2, User } from "lucide-react";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n";
import type { AccountType } from "@/lib/workspace-profile";

/** Organisation or individual: two large choices, keyboard-operable as a radio group. */
export function AccountTypePicker({
  value, onChange, disabled, idPrefix = "account-type",
}: { value: AccountType; onChange: (v: AccountType) => void; disabled?: boolean; idPrefix?: string }) {
  const { tr } = useI18n();
  const options: { key: AccountType; icon: typeof User; title: string; hint: string }[] = [
    { key: "ORGANIZATION", icon: Building2, title: tr("Organisation"), hint: tr("A company, association or team. Documents are sent in the organisation's name.") },
    { key: "INDIVIDUAL", icon: User, title: tr("Individual"), hint: tr("Just you: a freelancer, a professional or a private person. Documents are sent in your name.") },
  ];
  return (
    <div role="radiogroup" aria-label={tr("Account type")} className="grid gap-3 sm:grid-cols-2">
      {options.map((o) => {
        const selected = value === o.key;
        return (
          <button
            key={o.key}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            data-testid={`${idPrefix}-${o.key.toLowerCase()}`}
            onClick={() => onChange(o.key)}
            onKeyDown={(e) => {
              if (["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(e.key)) {
                e.preventDefault();
                onChange(o.key === "ORGANIZATION" ? "INDIVIDUAL" : "ORGANIZATION");
              }
            }}
            className={cn(
              "flex items-start gap-3 rounded-lg border p-4 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60",
              selected ? "border-primary bg-primary/5" : "hover:bg-muted/50",
            )}
          >
            <o.icon className={cn("mt-0.5 h-5 w-5 shrink-0", selected ? "text-primary" : "text-muted-foreground")} aria-hidden />
            <span className="space-y-1">
              <span className="block text-sm font-medium">{o.title}</span>
              <span className="block text-xs text-muted-foreground">{o.hint}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
