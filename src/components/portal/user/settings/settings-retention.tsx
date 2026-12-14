"use client";

/**
 * Settings → Data & retention: how long the workspace keeps what. The
 * lifecycle drawn as a timeline with the chosen values, the controls (signed
 * files limited by plan), legal holds, and applying the rules to envelopes
 * from before they existed.
 */

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Archive, CalendarClock, FileCheck2, Gavel, Hourglass, Mail, Save, Send, ShieldCheck, Trash2, UserX } from "lucide-react";
import { apiGet } from "@/lib/client";
import { ConfirmDialog, ErrorState, StatusBadge, fmtDate, cn } from "@/components/portal/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { describeDays, type RetentionPrefs } from "@/lib/retention";
import { useSettingsAct, ToggleRow } from "./settings-shared";

import { useI18n, T } from "@/lib/i18n";
type Range = { min: number; max: number };
type RetentionData = {
  prefs: RetentionPrefs; planCode: string;
  choices: { signedFilesDays: number[]; evidenceYears: readonly number[]; ranges: Record<"draftDays" | "deadlineDays" | "endedFilesDays" | "endedEvidenceYears", Range> };
  counts: { earlier: number; deletingSoon: number; filesDeleted: number; anonymised: number; expired: number };
  holds: { id: string; reason: string; status: string; issuedBy: string; issuedAt: string; releasedAt: string | null; envelope: { code: string; title: string } | null; workspaceWide: boolean }[];
  canEdit: boolean;
};

const PLAN_NAMES: Record<string, string> = { get SOLO() { return T("Solo"); }, get STARTER() { return T("Starter"); }, get BUSINESS() { return T("Business"); }, get ENTERPRISE() { return T("Enterprise"); } };

export function RetentionTab() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["workspace", "settings-retention"],
    queryFn: () => apiGet<RetentionData>("/api/workspace/settings-retention"),
  });
  // The legal-hold fields live outside the keyed form: saving the rules must not wipe what is being typed there.
  const hold = useState({ reason: "", code: "" });
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  if (isLoading || !data) return <div className="h-96 animate-pulse rounded-xl bg-muted" aria-busy />;
  // Keyed on the saved values: a save (or another admin's) resets the form to what is stored.
  return <RetentionForm key={JSON.stringify(data.prefs)} data={data} hold={hold} />;
}

function NumberField({ id, label, value, range, unit, onChange, disabled, hint }: {
  id: string; label: string; value: number; range: Range; unit: string; onChange: (n: number) => void; disabled: boolean; hint: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-2">
        <Input id={id} type="number" inputMode="numeric" min={range.min} max={range.max} value={value} disabled={disabled}
          onChange={(e) => onChange(Number(e.target.value))} className="h-11 w-24" />
        <span className="text-sm text-muted-foreground">{unit}</span>
      </div>
      <p className="text-xs text-muted-foreground">{hint} ({range.min}–{range.max})</p>
    </div>
  );
}

function RetentionForm({ data, hold: [holdDraft, setHoldDraft] }: {
  data: RetentionData; hold: [{ reason: string; code: string }, React.Dispatch<React.SetStateAction<{ reason: string; code: string }>>];
}) {
  const { tr } = useI18n();
  const act = useSettingsAct(["settings-retention", "envelopes"]);
  const [p, setP] = useState<RetentionPrefs>(data.prefs);
  const set = <K extends keyof RetentionPrefs>(k: K, v: RetentionPrefs[K]) => setP((prev) => ({ ...prev, [k]: v }));
  const r = data.choices.ranges;
  const ro = !data.canEdit;
  const dirty = JSON.stringify(p) !== JSON.stringify(data.prefs);
  const filesLabel = p.signedFilesDays === -1 ? "until you delete them" : describeDays(p.signedFilesDays);
  const holdReason = holdDraft.reason;
  const holdCode = holdDraft.code;
  const setHoldReason = (reason: string) => setHoldDraft((h) => ({ ...h, reason }));
  const setHoldCode = (code: string) => setHoldDraft((h) => ({ ...h, code }));

  const steps = [
    { icon: Send, title: tr("Sent"), text: `Signers have ${describeDays(p.deadlineDays)} to sign, reminded 3 days and 1 day before. Then it expires.` },
    { icon: FileCheck2, title: tr("Signed by everyone"), text: p.attachFilesToEmail ? "Every party gets the signed document and the certificate as two email attachments." : "Every party gets a download link by email." },
    { icon: Trash2, title: tr("Files deleted"), text: `${filesLabel === "until you delete them" ? "Kept until you delete them" : `After ${filesLabel}`}: the uploaded document, signed document, certificate and drawn signatures.` },
    { icon: UserX, title: tr("Record anonymised"), text: `After ${p.evidenceYears} years: names, emails, IP addresses and values removed. The seal stays verifiable.` },
  ];

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><CalendarClock className="h-5 w-5 text-primary" aria-hidden />{" "}{tr("How long your data is kept")}</CardTitle>
          <CardDescription>{tr("Docurama delivers the files instead of hoarding them. The evidence record, which proves who signed what and when, is kept far longer than the files themselves.")}</CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="grid gap-3 md:grid-cols-4" data-testid="retention-timeline">
            {steps.map((s, i) => (
              <li key={s.title} className="relative rounded-lg border bg-muted/30 p-3">
                <span className="mb-2 flex h-8 w-8 items-center justify-center rounded-full bg-primary/10 text-primary"><s.icon className="h-4 w-4" aria-hidden /></span>
                <p className="text-sm font-semibold"><span className="sr-only">{tr("Step")}{" "}{i + 1}: </span>{s.title}</p>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{s.text}</p>
              </li>
            ))}
          </ol>
          <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-4">
            <div className="rounded-lg border p-2.5"><dt className="text-xs text-muted-foreground">{tr("Files deleted in the next 7 days")}</dt><dd className="text-lg font-semibold tabular-nums">{data.counts.deletingSoon}</dd></div>
            <div className="rounded-lg border p-2.5"><dt className="text-xs text-muted-foreground">{tr("Envelopes with files deleted")}</dt><dd className="text-lg font-semibold tabular-nums">{data.counts.filesDeleted}</dd></div>
            <div className="rounded-lg border p-2.5"><dt className="text-xs text-muted-foreground">{tr("Expired unsigned")}</dt><dd className="text-lg font-semibold tabular-nums">{data.counts.expired}</dd></div>
            <div className="rounded-lg border p-2.5"><dt className="text-xs text-muted-foreground">{tr("Records anonymised")}</dt><dd className="text-lg font-semibold tabular-nums">{data.counts.anonymised}</dd></div>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tr("Rules")}</CardTitle>
          <CardDescription>{tr("Changes apply to envelopes going forward and re-date envelopes already following the rules; a shorter period never deletes anything sooner than in 2 days.")}{ro && " Only workspace owners and admins can change them."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="grid gap-5 sm:grid-cols-2">
            <NumberField id="ret-deadline" label={tr("Signing deadline")} value={p.deadlineDays} range={r.deadlineDays} unit="days after sending"
              onChange={(n) => set("deadlineDays", n)} disabled={ro} hint={tr("The sender can pick another date per document")} />
            <div className="space-y-1.5">
              <Label htmlFor="ret-signed-files">{tr("Keep signed files")}</Label>
              <Select value={String(p.signedFilesDays)} onValueChange={(v) => set("signedFilesDays", Number(v))} disabled={ro}>
                <SelectTrigger id="ret-signed-files" className="h-11 w-56"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {data.choices.signedFilesDays.map((d) => (
                    <SelectItem key={d} value={String(d)}>{d === -1 ? "Until deleted" : describeDays(d)}{d === 7 ? " (recommended)" : ""}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{tr("After completion.")}{" "}{PLAN_NAMES[data.planCode] ?? data.planCode}{" "}{tr("plan: up to")}{" "}{(() => { const m = data.choices.signedFilesDays; return m.includes(-1) ? "10 years or until deleted" : describeDays(Math.max(...m)); })()}.
                {p.signedFilesDays >= 30 || p.signedFilesDays === -1 ? " The sender is emailed 2 days before deletion." : ""}
              </p>
            </div>
            <NumberField id="ret-ended-files" label={tr("Keep files of unsigned documents")} value={p.endedFilesDays} range={r.endedFilesDays} unit="days"
              onChange={(n) => set("endedFilesDays", n)} disabled={ro} hint={tr("After a document is declined, voided or expires")} />
            <div className="space-y-1.5">
              <Label htmlFor="ret-evidence">{tr("Keep the evidence record of signed documents")}</Label>
              <Select value={String(p.evidenceYears)} onValueChange={(v) => set("evidenceYears", Number(v))} disabled={ro}>
                <SelectTrigger id="ret-evidence" className="h-11 w-56"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {data.choices.evidenceYears.map((y) => <SelectItem key={y} value={String(y)}>{y}{" "}{tr("years")}</SelectItem>)}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{tr("Then it is anonymised. 10 years covers French and most EU limitation periods for contracts.")}</p>
            </div>
            <NumberField id="ret-ended-evidence" label={tr("Keep the record of unsigned documents")} value={p.endedEvidenceYears} range={r.endedEvidenceYears} unit="years"
              onChange={(n) => set("endedEvidenceYears", n)} disabled={ro} hint={tr("Declined, voided or expired; then anonymised")} />
          </div>
          <ToggleRow
            checked={p.attachFilesToEmail} onCheckedChange={(v) => set("attachFilesToEmail", v)} disabled={ro}
            label={tr("Attach the files to completion emails")}
            desc={tr("The signed document and the signature certificate as two attachments (up to 15 MB together; above that, the certificate is attached and the document linked).")}
          />
          {!ro && (
            <div className="flex justify-end">
              <Button className="h-11" disabled={!dirty || act.isPending} onClick={() => act.mutate({ op: "retention.save", data: { ...p } })} data-testid="retention-save">
                <Save className="h-4 w-4" aria-hidden />{" "}{tr("Save rules")}</Button>
            </div>
          )}
        </CardContent>
      </Card>

      {data.counts.earlier > 0 && data.canEdit && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2"><Archive className="h-5 w-5 text-primary" aria-hidden />{" "}{tr("Earlier envelopes")}</CardTitle>
            <CardDescription>
              {data.counts.earlier}{" "}{tr("envelope")}{data.counts.earlier === 1 ? "" : "s"}{" "}{tr("from before these rules existed")}{" "}{data.counts.earlier === 1 ? "is" : "are"}{" "}{tr("kept as")}{" "}{data.counts.earlier === 1 ? "it was" : "they were"}{tr(": no deadline, files kept until you delete them.")}</CardDescription>
          </CardHeader>
          <CardContent>
            <ConfirmDialog
              trigger={<Button variant="outline" className="h-11" data-testid="apply-earlier">{tr("Apply these rules to them")}</Button>}
              title={tr("Apply the rules to earlier envelopes?")}
              description={`Deadlines, file deletion and anonymisation are scheduled for ${data.counts.earlier} earlier envelope${data.counts.earlier === 1 ? "" : "s"}, counted from when each was sent, signed or ended. Nothing is deleted sooner than 7 days from now, so you can still download what you need. Envelopes under a legal hold are not touched.`}
              confirmLabel={tr("Apply the rules")}
              onConfirm={() => act.mutateAsync({ op: "retention.apply-earlier", data: { confirm: true } })}
            />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Gavel className="h-5 w-5 text-primary" aria-hidden />{" "}{tr("Legal holds")}</CardTitle>
          <CardDescription>{tr("A hold pauses every deletion and anonymisation in its scope, the whole workspace or one envelope, until it is released.")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {data.holds.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tr("No legal holds.")}</p>
          ) : (
            <ul className="space-y-2">
              {data.holds.map((h) => (
                <li key={h.id} className={cn("flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3", h.status !== "ACTIVE" && "opacity-70")}>
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{h.workspaceWide ? "Whole workspace" : h.envelope ? `${h.envelope.code} · ${h.envelope.title}` : "One envelope"}</p>
                    <p className="text-xs text-muted-foreground">{h.reason} · {h.issuedBy}, {fmtDate(h.issuedAt)}{h.releasedAt ? ` · released ${fmtDate(h.releasedAt)}` : ""}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusBadge status={h.status} />
                    {h.status === "ACTIVE" && data.canEdit && (
                      <ConfirmDialog
                        trigger={<Button variant="outline" size="sm">{tr("Release")}</Button>}
                        title={tr("Release this legal hold?")}
                        description={tr("Deletions and anonymisation that fell due during the hold resume, never sooner than 2 days from now.")}
                        confirmLabel={tr("Release hold")}
                        onConfirm={() => act.mutateAsync({ op: "hold.release", id: h.id })}
                      />
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {data.canEdit && (
            <form
              className="grid gap-3 rounded-lg border border-dashed p-3 sm:grid-cols-[1fr_12rem_auto] sm:items-end"
              onSubmit={(e) => {
                e.preventDefault();
                void act.mutateAsync({ op: "hold.create", data: { reason: holdReason, envelopeCode: holdCode } }).then(() => { setHoldReason(""); setHoldCode(""); });
              }}
            >
              <div className="space-y-1.5">
                <Label htmlFor="hold-reason">{tr("Reason")}</Label>
                <Input id="hold-reason" value={holdReason} onChange={(e) => setHoldReason(e.target.value)} placeholder={tr("e.g. Dispute with supplier, counsel's instruction")} className="h-11" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="hold-code">{tr("Envelope code")}{" "}<span className="font-normal text-muted-foreground">{tr("(empty: all)")}</span></Label>
                <Input id="hold-code" value={holdCode} onChange={(e) => setHoldCode(e.target.value)} placeholder="DOC-…" className="h-11 font-mono" />
              </div>
              <Button type="submit" className="h-11" disabled={act.isPending || holdReason.trim().length < 5}>
                <ShieldCheck className="h-4 w-4" aria-hidden />{" "}{tr("Place hold")}</Button>
            </form>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Hourglass className="h-5 w-5 text-primary" aria-hidden />{" "}{tr("Always")}</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="space-y-1.5 text-sm text-muted-foreground">
            <li className="flex gap-2"><Trash2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{" "}{tr("Uploads never attached to an envelope are deleted after 24 hours.")}</li>
            <li className="flex gap-2"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{" "}{tr("One-time signing codes are deleted 30 days after the envelope ends.")}</li>
            <li className="flex gap-2"><Mail className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{" "}{tr("Email bodies are cleared 90 days after sending; the delivery log stays.")}</li>
            <li className="flex gap-2"><Archive className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{" "}{tr("Deleted data leaves the encrypted backups within 30 days.")}</li>
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}
