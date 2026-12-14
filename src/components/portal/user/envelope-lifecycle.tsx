"use client";

/**
 * Where an envelope is in its data lifecycle: the signing deadline while it
 * is out for signature, then the date its files are deleted, then the date
 * its record is anonymised. With the two actions a sender has: move the
 * deadline, and delete the files now.
 */

import { useState } from "react";
import { CalendarClock, Hourglass, Trash2, UserX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ConfirmDialog, fmtDate } from "@/components/portal/shared";
import { DAY_MS, nextLifecycleStep } from "@/lib/retention";

import { useI18n } from "@/lib/i18n";
export type LifecycleEnvelope = {
  id: string; title: string; status: string;
  signingDeadline?: string | null; filesDeleteAt?: string | null; filesDeletedAt?: string | null;
  anonymiseAt?: string | null; anonymisedAt?: string | null;
  documentId?: string | null; hasContractText?: boolean;
};

const toDate = (v: string | null | undefined) => (v ? new Date(v) : null);

/** One line for the Documents table: "Sign by 24 Dec", "Files until 18 Dec"... */
export function lifecycleLine(e: LifecycleEnvelope): { text: string; urgent: boolean } | null {
  const step = nextLifecycleStep({
    status: e.status,
    signingDeadline: toDate(e.signingDeadline), filesDeleteAt: toDate(e.filesDeleteAt), filesDeletedAt: toDate(e.filesDeletedAt),
    anonymiseAt: toDate(e.anonymiseAt), anonymisedAt: toDate(e.anonymisedAt),
  });
  if (!step) return e.filesDeletedAt ? { text: "Files deleted", urgent: false } : null;
  if (step.kind === "kept") return { text: "Files kept", urgent: false };
  const soon = step.at.getTime() - Date.now() < 3 * DAY_MS;
  const day = fmtDate(step.at.toISOString());
  switch (step.kind) {
    case "deadline": return { text: step.at.getTime() <= Date.now() ? "Deadline passed" : `Sign by ${day}`, urgent: soon };
    case "files": return { text: `Files until ${day}`, urgent: soon };
    case "anonymise": return { text: e.filesDeletedAt ? "Files deleted" : `Record until ${day}`, urgent: false };
    case "anonymised": return { text: "Anonymised", urgent: false };
  }
}

export function EnvelopeLifecycle({ env, busy, onExtend, onDeleteFiles }: {
  env: LifecycleEnvelope; busy: boolean;
  onExtend: (signBy: string) => Promise<unknown>;
  onDeleteFiles: () => Promise<unknown>;
}) {
  const { tr } = useI18n();
  const [signBy, setSignBy] = useState("");
  const open = ["SENT", "PARTIALLY_SIGNED"].includes(env.status);
  const ended = ["COMPLETED", "DECLINED", "VOIDED", "EXPIRED"].includes(env.status);
  const hasFiles = !!(env.documentId || env.hasContractText) && !env.filesDeletedAt && ended;
  const deadline = toDate(env.signingDeadline);
  const min = new Date(Date.now() + DAY_MS).toISOString().slice(0, 10);
  const max = new Date(Date.now() + 120 * DAY_MS).toISOString().slice(0, 10);

  const rows: { icon: typeof Hourglass; label: string; value: string }[] = [];
  if (open) rows.push({ icon: Hourglass, label: tr("Signing deadline"), value: deadline ? fmtDate(deadline.toISOString(), true) : "None (sent before deadlines existed)" });
  if (ended) {
    rows.push({
      icon: Trash2, label: tr("Files"),
      value: env.filesDeletedAt ? `Deleted ${fmtDate(env.filesDeletedAt)}` : env.filesDeleteAt ? `Kept until ${fmtDate(env.filesDeleteAt)}, then deleted` : "Kept until you delete them",
    });
    rows.push({
      icon: UserX, label: tr("Evidence record"),
      value: env.anonymisedAt ? `Anonymised ${fmtDate(env.anonymisedAt)}` : env.anonymiseAt ? `Kept until ${fmtDate(env.anonymiseAt)}, then anonymised` : "Kept (rules apply to envelopes ended after the update)",
    });
  }
  if (rows.length === 0) return null;

  return (
    <section aria-labelledby="lifecycle" className="space-y-3 rounded-xl border bg-card p-4" data-testid="envelope-lifecycle">
      <h3 id="lifecycle" className="flex items-center gap-2 text-sm font-semibold">
        <CalendarClock className="h-4 w-4 text-primary" aria-hidden />{" "}{tr("Deadline and retention")}</h3>
      <dl className="space-y-1.5 text-sm">
        {rows.map((r) => (
          <div key={r.label} className="flex items-center justify-between gap-2">
            <dt className="flex items-center gap-1.5 text-muted-foreground"><r.icon className="h-3.5 w-3.5" aria-hidden /> {r.label}</dt>
            <dd className="text-right">{r.value}</dd>
          </div>
        ))}
      </dl>
      {open && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(ev) => { ev.preventDefault(); if (signBy) void onExtend(signBy).then(() => setSignBy("")); }}
        >
          <div className="space-y-1">
            <Label htmlFor="extend-deadline" className="text-xs">{tr("New deadline")}</Label>
            <Input id="extend-deadline" type="date" min={min} max={max} value={signBy} onChange={(e) => setSignBy(e.target.value)} className="h-10 w-44" />
          </div>
          <Button type="submit" variant="outline" className="h-10" disabled={busy || !signBy} data-testid="extend-deadline">
            {deadline ? "Change deadline" : "Set deadline"}
          </Button>
        </form>
      )}
      {hasFiles && (
        <ConfirmDialog
          trigger={<Button variant="outline" className="h-10 text-destructive" disabled={busy} data-testid="delete-files-now"><Trash2 className="h-4 w-4" aria-hidden />{" "}{tr("Delete files now")}</Button>}
          title={tr("Delete this envelope's files now?")}
          description={tr("{title}: the uploaded document, the signed document, the signature certificate and drawn signatures are deleted from Docurama, and links in emails stop working. The evidence record stays, so the verification code still proves the signatures. This cannot be undone.", { title: env.title })}
          confirmLabel={tr("Delete files")}
          onConfirm={() => onDeleteFiles()}
        />
      )}
    </section>
  );
}
