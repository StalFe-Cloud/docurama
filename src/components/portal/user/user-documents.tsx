"use client";

import { useState, useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import QRCode from "qrcode";
import { Bell, Ban, Eye, FileSignature, Send, Plus, Trash2, UploadCloud, FileText, Loader2, Scale, Link2, QrCode, FileArchive, ServerCog, ShieldCheck, Sparkles, PenLine } from "lucide-react";
import { EnvelopeLifecycle, lifecycleLine } from "@/components/portal/user/envelope-lifecycle";
import { ReminderComposer, SignerQuestionsPanel, TeamNotes, type EnvelopeNoteRow, type EnvelopeQuestion, type WorkspaceMember } from "@/components/portal/user/envelope-conversation";
import { apiGet, apiPost, apiUpload, ApiError } from "@/lib/client";
import { DocumentBuilder, type BuilderDraft, type BuilderRecipient, type PlacedField } from "./document-builder";
import { ROLE_LABELS, RoutingEditor, presetSlots, removeRecipient, routePayload, type RoutedRecipient, type RoutingChoice, type RoutingPresetView } from "./routing-editor";
import { describeRoute, isRoutingMode, type RecipientRole } from "@/lib/routing";
import { MODE_LABELS } from "./routing-editor";
import type { SessionUser } from "@/lib/auth";
import {
  Column, ConfirmDialog, CopyableCode, DataTable, PageHeader, StatusBadge, fmtDate, fmtRelative,
} from "@/components/portal/shared";
import { pushPath } from "@/components/portal/portal-root";
import { Progress } from "@/components/ui/progress";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import { SEAL_FORMAT_V3, isManifestSeal, sealLevelLabel } from "@/lib/seal-shared";
import { cn } from "@/lib/utils";
import {
  Popover, PopoverContent, PopoverTrigger,
} from "@/components/ui/popover";

import { useI18n, T } from "@/lib/i18n";
type Recipient = { id: string; name: string; email: string; role: string; status: string; order: number; step?: number; authMethod: string; signedAt: string | null; signLink?: string | null };

const AUTH_METHOD_LABELS: Record<string, string> = {
  get EMAIL() { return T("email link"); }, get EMAIL_OTP() { return T("email link + email code"); }, get SMS_OTP() { return T("email link + SMS code"); },
  get EMAIL_AND_SMS_OTP() { return T("email link + email and SMS codes"); },
};
type EnvelopeRow = {
  id: string; publicCode: string; title: string; status: string; createdAt: string;
  createdBy: string; sealedAt: string | null; conformanceLevel: string | null; sha256: string | null;
  pages: number; lastRemindedAt: string | null; voidReason: string | null;
  attestedAt: string | null; attestStatus: string | null; verifiedSenderDomain: string | null;
  sealFormat?: string | null; sealTimestampAt?: string | null; sealTimestampTsa?: string | null;
  documentId?: string | null; hasContractText?: boolean; signedPdfLevel?: string | null; signedPdfSigner?: string | null; signedPdfSha256?: string | null;
  separateCertificate?: boolean; signingDeadline?: string | null; filesDeleteAt?: string | null; filesDeletedAt?: string | null;
  anonymiseAt?: string | null; anonymisedAt?: string | null; endedAt?: string | null;
  routing?: string; stepRules?: Record<string, "ALL" | "ANY">;
  recipients: Recipient[];
  fields?: PlacedField[];
};
type EnvelopeDetail = {
  envelope: EnvelopeRow;
  recipients: Recipient[];
  tenantName?: string;
  events: { id: string; at: string; actor: string; action: string; detail: string | null; ipHash: string | null }[];
  questions?: EnvelopeQuestion[];
  notes?: EnvelopeNoteRow[];
  members?: WorkspaceMember[];
};

const STATUS_TABS = ["ALL", "SENT", "PARTIALLY_SIGNED", "COMPLETED", "VOIDED", "DECLINED", "EXPIRED"];

/**
 * QR handoff for a pending signer: renders the personal signing link as a
 * scannable code so the envelope owner can hand the phone/tablet (or the
 * link itself) to the signer in the room. Roadmap item #2 — removes the
 * "I'll do it at my desk" failure mode.
 */
function SignLinkQr({ name, path }: { name: string; path: string }) {
  const { tr } = useI18n();
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  useEffect(() => {
    QRCode.toDataURL(`${window.location.origin}${path}`, {
      width: 220, margin: 1, color: { dark: "#0f172a", light: "#ffffff" },
    }).then(setDataUrl).catch(() => setDataUrl(null));
  }, [path]);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={tr("Show signing QR for {name}", { name })} title={tr("QR handoff")}>
          <QrCode className="h-4 w-4" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-4" align="end">
        <div className="space-y-2 text-center">
          {dataUrl ? (
            <img src={dataUrl} alt={tr("Signing link QR for {name}", { name })} width={220} height={220} className="rounded-md border" />
          ) : (
            <Loader2 className="mx-auto h-8 w-8 animate-spin text-muted-foreground" aria-hidden />
          )}
          <p className="max-w-[220px] text-xs text-muted-foreground">
            {name}{" "}{tr("scans this to open their personal signing page on their phone.")}</p>
        </div>
      </PopoverContent>
    </Popover>
  );
}

const sameEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const recipientsKey = (list: { name: string; email: string }[]) =>
  JSON.stringify(list.map((r) => [r.name.trim(), r.email.trim().toLowerCase()]));

export function UserDocuments() {
  const { tr } = useI18n();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("ALL");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [sendOpen, setSendOpen] = useState(false);
  // "Only me": the signed-in user signs their own document now; nobody is emailed.
  const [selfSign, setSelfSign] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState<{ id: string; name: string; pages: number; category: string } | null>(null);
  const [uploadedDoc, setUploadedDoc] = useState<{ id: string; filename: string; pageCount: number; byteSize: number } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [form, setForm] = useState<{ title: string; message: string; signBy: string; recipients: RoutedRecipient[] }>(
    { title: "", message: "", signBy: "", recipients: [{ name: "", email: "" }, { name: "", email: "" }] });
  // The document's language ("" = the workspace default): signing page, recipients' emails, certificate.
  const [docLocale, setDocLocale] = useState<"" | "en" | "fr">("");
  // Signing order: null until the sender changes it, so the workspace default applies.
  const [routingChoice, setRoutingChoice] = useState<RoutingChoice | null>(null);
  // "Replace" on a recipient who has not acted yet (details panel).
  const [replacing, setReplacing] = useState<{ recipient: Recipient; name: string; email: string; reason: string } | null>(null);
  // Work done in the Document Builder survives Back: the fields, each signer's
  // verification, and the recipient list it handed back (to tell whether the
  // dialog's list changed since).
  const [builderDraft, setBuilderDraft] = useState<{ draft: BuilderDraft; recipientsKey: string } | null>(null);
  const [builderStart, setBuilderStart] = useState<{ recipients: BuilderRecipient[]; fields: PlacedField[] }>({ recipients: [], fields: [] });
  const queryClient = useQueryClient();
  const session = useQuery({ queryKey: ["session"], queryFn: () => apiGet<{ user: SessionUser | null }>("/api/auth/me"), staleTime: 30_000 });
  const esign = useQuery({
    queryKey: ["workspace", "settings-esign"],
    queryFn: () => apiGet<{ prefs?: { defaultRouting?: string; defaultNotifyEachStep?: boolean }; routingPresets?: RoutingPresetView[] }>("/api/workspace/settings-esign"),
    enabled: sendOpen || builderOpen, staleTime: 60_000,
  });
  const defaultMode = esign.data?.prefs?.defaultRouting;
  const routing: RoutingChoice = routingChoice ?? { mode: isRoutingMode(defaultMode) ? defaultMode : "SEQUENTIAL", rules: {} };
  const savePreset = async (name: string, mode: RoutingChoice, list: RoutedRecipient[]) => {
    try {
      const res = await apiPost<{ message: string }>("/api/workspace/settings", {
        op: "routingPreset.save", data: { name, routing: mode.mode, rules: mode.rules, slots: presetSlots(mode.mode, list) },
      });
      toast.success(res.message);
      queryClient.invalidateQueries({ queryKey: ["workspace", "settings-esign"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "The preset could not be saved");
    }
  };
  // Notification emails link to /documents?code=DOC-…: open on that document,
  // with its drawer (where a signer's question is answered) once it is found.
  const [openCode, setOpenCode] = useState<string | null>(null);
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get("code");
    if (code && /^DOC-[A-Z0-9]{4,16}$/i.test(code)) { setSearch(code.toUpperCase()); setOpenCode(code.toUpperCase()); }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    const templateId = sp.get("template");
    if (!templateId) return;

    apiGet<{ rows: { id: string; name: string; pages: number; category: string; publicSlug?: string }[] }>("/api/workspace/templates")
      .then((res) => {
        const match = (res.rows ?? []).find((t) => t.id === templateId || t.publicSlug === templateId);
        if (match) {
          setSelectedTemplate({ id: match.id, name: match.name, pages: match.pages, category: match.category });
          setForm((prev) => ({
            ...prev,
            title: match.name,
            message: `Please review and sign ${match.name}.`,
          }));
          setSendOpen(true);
          toast.success(tr("Loaded template: {name}", { name: match.name }));
        }
      })
      .catch(() => undefined)
      .finally(() => {
        pushPath("/documents");
      });
  }, []);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["workspace", "envelopes", page, search, status],
    queryFn: () => apiGet<{ rows: EnvelopeRow[]; total: number; perPage: number; myQueue: EnvelopeRow[] }>(`/api/workspace/envelopes?page=${page}&perPage=10&status=${status}&q=${encodeURIComponent(search)}`),
  });

  useEffect(() => {
    if (!openCode) return;
    const match = data?.rows?.find((r) => r.publicCode === openCode);
    if (match) { setDetailId(match.id); setOpenCode(null); }
  }, [openCode, data]);
  const detail = useQuery({
    queryKey: ["workspace", "envelope-detail", detailId],
    queryFn: () => apiGet<EnvelopeDetail>(`/api/workspace/envelope-detail?id=${detailId}`),
    enabled: !!detailId,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["workspace", "envelopes"] });
    queryClient.invalidateQueries({ queryKey: ["workspace", "overview"] });
    queryClient.invalidateQueries({ queryKey: ["workspace", "envelope-detail"] });
  };

  const act = useMutation({
    mutationFn: (vars: { op: string; id?: string; data?: Record<string, unknown> }) =>
      apiPost<{ ok: boolean; message: string }>("/api/workspace/envelopes", vars),
    onSuccess: (res) => { toast.success(res.message); invalidate(); },
    onError: (err: ApiError) => toast.error(err.message),
  });

  async function handleFileUpload(file: File) {
    if (!file.name.toLowerCase().endsWith(".pdf") && file.type !== "application/pdf") {
      toast.error(tr("Only PDF files are supported"));
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      toast.error(tr("File exceeds 50 MB limit"));
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await apiUpload<{ id: string; filename: string; pageCount: number; byteSize: number }>("/api/workspace/documents", fd);
      setUploadedDoc(res);
      setBuilderDraft(null);
      if (!form.title.trim()) {
        const cleanName = file.name.replace(/\.pdf$/i, "").replace(/[-_]+/g, " ");
        setForm((prev) => ({ ...prev, title: cleanName }));
      }
      toast.success(`Uploaded ${res.filename} (${res.pageCount} page${res.pageCount > 1 ? "s" : ""})`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to upload document");
    } finally {
      setUploading(false);
    }
  }

  const send = useMutation<
    { ok: boolean; message: string; signUrl?: string },
    ApiError,
    { fields?: PlacedField[]; recipients?: RoutedRecipient[]; title?: string; routing?: RoutingChoice } | void
  >({
    mutationFn: (override) =>
      apiPost<{ ok: boolean; message: string; signUrl?: string }>("/api/workspace/envelopes", {
        op: "send",
        data: selfSign ? {
          selfSign: true,
          title: override?.title || form.title,
          ...(docLocale ? { locale: docLocale } : {}),
          documentId: uploadedDoc?.id,
          templateId: selectedTemplate?.id,
          recipients: selfRecipient ? [selfRecipient] : [],
          fields: override?.fields ?? draftFieldsFor(selfRecipient ? [selfRecipient] : []),
        } : {
          title: override?.title || form.title,
          ...(docLocale ? { locale: docLocale } : {}),
          routing: (override?.routing ?? routing).mode,
          stepRules: (override?.routing ?? routing).rules,
          // Unset until the sender ticks or unticks it: the workspace default applies.
          ...((override?.routing ?? routing).notifyEachStep !== undefined ? { notifyEachStep: (override?.routing ?? routing).notifyEachStep } : {}),
          message: form.message,
          signBy: form.signBy || undefined,
          documentId: uploadedDoc?.id,
          templateId: selectedTemplate?.id,
          recipients: (() => {
            const list = (override?.recipients && override.recipients.length > 0 ? override.recipients : form.recipients).filter((r) => r.email.trim());
            // Steps (custom steps) and copy recipients' view steps, as the signing order editor shows them.
            const routed = routePayload((override?.routing ?? routing).mode, list);
            return list.map((r, i) => ({ name: r.name, email: r.email, role: r.role ?? "SIGNER", verification: r.verification, ...(r.phone?.trim() ? { phone: r.phone.trim() } : {}), ...routed[i] }));
          })(),
          fields: override?.fields ?? draftFieldsFor(form.recipients.filter((r) => r.email.trim())),
        },
      }),
    onSuccess: (res) => {
      toast.success(res.message);
      // Self-signing continues on the signing page, in this browser.
      if (res.signUrl) { window.location.assign(res.signUrl); return; }
      setSendOpen(false);
      setBuilderOpen(false);
      setUploadedDoc(null);
      setBuilderDraft(null);
      setSelectedTemplate(null);
      setForm({ title: "", message: "", signBy: "", recipients: [{ name: "", email: "" }, { name: "", email: "" }] });
      setRoutingChoice(null);
      setDocLocale("");
      invalidate();
    },
    onError: (err: ApiError) => toast.error(err.message),
  });

  const columns: Column<EnvelopeRow>[] = [
    {
      key: "title", header: tr("Document"),
      render: (e) => (
        <div className="min-w-0">
          <p className="truncate font-medium">{e.title}</p>
          <p className="font-mono text-xs text-muted-foreground">{e.publicCode} · {e.pages}{" "}{tr("pages")}</p>
        </div>
      ),
    },
    {
      key: "signers", header: tr("Signers"),
      render: (e) => {
        const signers = e.recipients.filter((r) => r.role !== "CC");
        const signed = signers.filter((r) => r.status === "SIGNED").length;
        return (
          <div className="w-28 space-y-1">
            <p className="text-xs tabular-nums text-muted-foreground">{signed}/{signers.length}{" "}{tr("signed")}</p>
            <Progress value={signers.length ? (signed / signers.length) * 100 : 0} aria-label={tr("{signed} of {length} signed", { signed, length: signers.length })} />
          </div>
        );
      },
    },
    {
      key: "status", header: tr("Status"),
      render: (e) => {
        const line = lifecycleLine(e);
        return (
          <div className="space-y-1">
            <StatusBadge status={e.status} />
            {line && <p className={cn("whitespace-nowrap text-xs", line.urgent ? "font-medium text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>{line.text}</p>}
          </div>
        );
      },
    },
    { key: "sent", header: tr("Sent"), render: (e) => <span className="whitespace-nowrap text-sm text-muted-foreground">{fmtRelative(e.createdAt)}</span> },
    {
      key: "digest", header: tr("Evidence digest"),
      render: (e) => e.sha256 ? <CopyableCode value={e.sha256} max={12} /> : <span className="text-xs text-muted-foreground">{tr("not sealed")}</span>,
    },
    {
      key: "actions", header: <span className="sr-only">{tr("Actions")}</span>, className: "w-36",
      render: (e) => (
        <div className="flex justify-end gap-1">
          {/* Row actions stop propagation: without it, the click bubbles to
              the row's onRowClick and opens the detail sheet UNDERNEATH the
              action's own dialog (two Radix overlays fighting for focus). */}
          <Button
            variant="ghost" size="icon" className="h-11 w-11"
            aria-label={tr("Open details for {title}", { title: e.title })} title={tr("Details")}
            onClick={(ev) => { ev.stopPropagation(); setDetailId(e.id); }}
          >
            <Eye className="h-4 w-4" aria-hidden />
          </Button>
          {["SENT", "PARTIALLY_SIGNED"].includes(e.status) && (
            <Button
              variant="ghost" size="icon" className="h-11 w-11"
              aria-label={tr("Send reminder for {title}", { title: e.title })} title={tr("Send reminder")}
              disabled={act.isPending}
              onClick={(ev) => { ev.stopPropagation(); act.mutate({ op: "remind", id: e.id }); }}
            >
              <Bell className="h-4 w-4" aria-hidden />
            </Button>
          )}
          {["SENT", "PARTIALLY_SIGNED", "DRAFT"].includes(e.status) && (
            <ConfirmDialog
              trigger={
                <Button
                  variant="ghost" size="icon" className="h-11 w-11 text-destructive"
                  aria-label={tr("Void {title}", { title: e.title })} title={tr("Void envelope")}
                  onClick={(ev) => ev.stopPropagation()}
                >
                  <Ban className="h-4 w-4" aria-hidden />
                </Button>
              }
              title={tr("Void this envelope?")}
              description={tr("{title} - signers are notified immediately and the audit trail records your reason verbatim.", { title: e.title })}
              confirmLabel={tr("Void envelope")}
              requireReason
              onConfirm={(reason) => act.mutateAsync({ op: "void", id: e.id, data: { reason } })}
            />
          )}
        </div>
      ),
    },
  ];

  const env = detail.data?.envelope;
  const me = session.data?.user ?? null;
  const selfRecipient: RoutedRecipient | null = me
    ? { name: [me.firstName, me.lastName].filter(Boolean).join(" ") || me.email, email: me.email, role: "SIGNER" }
    : null;
  const validRecipients = selfSign ? (selfRecipient ? [selfRecipient] : []) : form.recipients.filter((r) => r.email.includes("@"));

  // Builder fields re-pointed at a recipient list by email; fields whose
  // signer is no longer on it are dropped.
  function draftFieldsFor(list: { email: string }[]): PlacedField[] | undefined {
    if (!builderDraft || builderDraft.draft.fields.length === 0) return undefined;
    return builderDraft.draft.fields.flatMap((f) => {
      const i = list.findIndex((r) => r.email.trim() && sameEmail(r.email, f.recipientEmail));
      return i >= 0 ? [{ ...f, recipientIndex: i }] : [];
    });
  }

  function openBuilder() {
    const fallback: BuilderRecipient[] = validRecipients.length > 0 ? validRecipients : [{ name: "", email: "" }];
    if (selfSign) {
      setBuilderStart({ recipients: fallback, fields: draftFieldsFor(fallback) ?? [] });
      setSendOpen(false);
      setBuilderOpen(true);
      return;
    }
    let start = { recipients: fallback, fields: [] as PlacedField[] };
    if (builderDraft) {
      const { draft } = builderDraft;
      if (builderDraft.recipientsKey === recipientsKey(form.recipients)) {
        start = { recipients: draft.recipients, fields: draft.fields };
      } else {
        const recipients = fallback.map((r) => {
          const prev = draft.recipients.find((p) => r.email.trim() && sameEmail(p.email, r.email));
          return prev?.verification ? { ...r, verification: prev.verification } : r;
        });
        const fields = draftFieldsFor(recipients) ?? [];
        const dropped = draft.fields.length - fields.length;
        if (dropped > 0) toast.info(`${dropped} placed field${dropped === 1 ? " was" : "s were"} removed: ${dropped === 1 ? "its signer is" : "their signers are"} no longer a recipient`);
        start = { recipients, fields };
      }
    }
    setBuilderStart(start);
    setSendOpen(false);
    setBuilderOpen(true);
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={tr("Documents")}
        description={tr("Every envelope your workspace has sent - with signer progress, reminders and cryptographic evidence.")}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" className="h-11" data-testid="sign-myself" onClick={() => { setSelfSign(true); setSendOpen(true); }}>
              <PenLine className="h-4 w-4" aria-hidden />{" "}{tr("Sign myself")}</Button>
            <Button className="h-11" onClick={() => { setSelfSign(false); setSendOpen(true); }}>
              <Send className="h-4 w-4" aria-hidden />{" "}{tr("New envelope")}</Button>
          </div>
        }
      />

      <Tabs value={status} onValueChange={(v) => { setStatus(v); setPage(1); }}>
        <TabsList className="h-11 flex-wrap">
          {STATUS_TABS.map((s) => (
            <TabsTrigger key={s} value={s} className="min-h-9">
              {s === "ALL" ? "All" : s.replace(/_/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase())}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <DataTable<EnvelopeRow>
        ariaLabel={tr("Documents")}
        columns={columns}
        rows={data?.rows ?? []}
        total={data?.total}
        page={page}
        perPage={data?.perPage ?? 10}
        loading={isLoading}
        error={error ? (error as Error).message : null}
        onPageChange={setPage}
        onSearch={(q) => { setSearch(q); setPage(1); }}
        searchPlaceholder={tr("Search documents…")}
        onRetry={() => refetch()}
        onRowClick={(row) => setDetailId(row.id)}
        emptyTitle={status === "ALL" ? "No documents yet" : "No documents with this status"}
        emptyDescription={status === "ALL" ? "Send your first envelope - recipients sign in their browser, no account needed." : "Try another status filter."}
        emptyAction={
          status === "ALL" ? (
            <Button size="sm" className="h-11" onClick={() => setSendOpen(true)}>
              <Send className="h-4 w-4" aria-hidden />{" "}{tr("Send a document")}</Button>
          ) : undefined
        }
      />

      {/* Detail sheet with audit trail */}
      <Sheet open={!!detailId} onOpenChange={(v) => !v && setDetailId(null)}>
        <SheetContent side="right" aria-describedby={undefined} className="docurama-scroll w-full overflow-y-auto sm:max-w-lg">
          <SheetTitle className="sr-only">{tr("Envelope details")}</SheetTitle>
          {detail.isLoading || !env ? (
            <div className="space-y-4 p-6" aria-busy>
              <div className="h-8 w-48 animate-pulse rounded-md bg-muted" />
              <div className="h-40 animate-pulse rounded-xl bg-muted" />
              <div className="h-56 animate-pulse rounded-xl bg-muted" />
            </div>
          ) : (
            <div className="space-y-6 p-6">
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="truncate text-lg font-semibold tracking-tight">{env.title}</h2>
                    <p className="font-mono text-xs text-muted-foreground">{env.publicCode}</p>
                  </div>
                  <StatusBadge status={env.status} />
                </div>
                <p className="mt-1 text-xs text-muted-foreground">{tr("Sent by")}{" "}{env.createdBy} · {fmtDate(env.createdAt, true)} · {env.pages}{" "}{tr("pages")}</p>
              </div>

              {env.voidReason && (
                <p className="rounded-lg bg-destructive/10 p-3 text-xs text-destructive">{tr("Voided:")}{" "}{env.voidReason}
                </p>
              )}

              {/* Evidence */}
              {env.sealedAt && (
                <section aria-labelledby="evidence" className="space-y-2 rounded-xl border bg-card p-4">
                  <h3 id="evidence" className="text-sm font-semibold">{tr("Cryptographic evidence")}</h3>
                  <div className="space-y-1.5 text-sm">
                    <p className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">{tr("Sealed")}</span>
                      <span>{fmtDate(env.sealedAt, true)}</span>
                    </p>
                    <p className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">{tr("Conformance")}</span>
                      <span>{sealLevelLabel(env.conformanceLevel)}</span>
                    </p>
                    <p className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">{tr("Seal covers")}</span>
                      <span className="text-right">{env.sealFormat === SEAL_FORMAT_V3 ? "Document, signers, signing order, audit trail, field values" : isManifestSeal(env.sealFormat) ? "Document, signers, audit trail, field values" : "Legacy seal, before signer binding"}</span>
                    </p>
                    {env.sealTimestampAt && (
                      <p className="flex items-center justify-between gap-2">
                        <span className="text-muted-foreground">{tr("Timestamp")}</span>
                        <span className="text-right">
                          RFC 3161, {fmtDate(env.sealTimestampAt, true)}{env.sealTimestampTsa ? ` · ${(() => { try { return new URL(env.sealTimestampTsa).host; } catch { return env.sealTimestampTsa; } })()}` : ""}
                        </span>
                      </p>
                    )}
                    {env.verifiedSenderDomain && (
                      <p className="flex items-center justify-between gap-2">
                        <span className="text-muted-foreground">{tr("Sender domain")}</span>
                        <span className="font-medium text-primary-deep">{env.verifiedSenderDomain}{" "}{tr("· DNS TXT verified")}</span>
                      </p>
                    )}
                    <p className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-muted-foreground">{tr("SHA-256 digest")}</span>
                      {env.sha256 && <CopyableCode value={env.sha256} max={22} />}
                    </p>
                    {env.attestedAt && (
                      <p className="flex items-center justify-between gap-2">
                        <span className="text-muted-foreground">{tr("Public portal")}</span>
                        <span className="flex items-center gap-1.5 font-medium text-primary-deep">
                          <ServerCog className="h-3.5 w-3.5" aria-hidden />{" "}{tr("fingerprint attested")}{" "}{fmtDate(env.attestedAt)}
                        </span>
                      </p>
                    )}
                  </div>
                  {env.signedPdfLevel && (
                    <p className="flex items-center justify-between gap-2 text-sm">
                      <span className="text-muted-foreground">{tr("Signed PDF")}</span>
                      <span className="text-right">{env.signedPdfLevel.replace("-", " ")}{env.signedPdfSigner ? ` · ${env.signedPdfSigner.split(" (")[0]}` : ""}</span>
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    {(env.documentId || env.hasContractText) && !env.filesDeletedAt && (
                      <a
                        href={`/api/workspace/envelopes/${env.id}/signed-pdf`}
                        data-testid="signed-pdf-download"
                        className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <FileText className="h-4 w-4" aria-hidden />{" "}{tr("Signed document")}</a>
                    )}
                    {(env.documentId || env.hasContractText) && !env.filesDeletedAt && env.separateCertificate && (
                      <a
                        href={`/api/workspace/envelopes/${env.id}/certificate`}
                        data-testid="certificate-download"
                        className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border bg-background px-4 text-sm font-medium transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <ShieldCheck className="h-4 w-4" aria-hidden />{" "}{tr("Signature certificate")}</a>
                    )}
                    <a
                      href={`/api/evidence-pack/${env.id}`}
                      data-testid="evidence-pack-download"
                      className={cn(
                        "inline-flex h-10 items-center justify-center gap-2 rounded-lg px-4 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        env.documentId || env.hasContractText ? "border bg-background hover:bg-muted" : "bg-primary text-primary-foreground hover:bg-primary/90",
                      )}
                    >
                      <FileArchive className="h-4 w-4" aria-hidden />{" "}{tr("Evidence pack (.zip)")}</a>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {env.filesDeletedAt
                      ? `The files were deleted on ${fmtDate(env.filesDeletedAt)} under your retention settings; every party received them by email. `
                      : env.documentId || env.hasContractText
                        ? `The signed document and its signature certificate each carry a PAdES digital signature any PDF reader can check. `
                        : ""}{tr("The evidence pack adds the seal manifest, the full ledger and an offline verifier.")}</p>
                </section>
              )}

              {/* Signers */}
              <section aria-labelledby="signers">
                <h3 id="signers" className="mb-2 text-sm font-semibold">{tr("Signers")}</h3>
                {env.routing && isRoutingMode(env.routing) && (detail.data?.recipients ?? []).some((r) => r.role !== "CC") && (
                  <p className="mb-2 text-xs text-muted-foreground" data-testid="detail-routing">
                    <span className="font-medium text-foreground">{MODE_LABELS[env.routing].title}</span>
                    {" · "}{describeRoute(env.routing, (detail.data?.recipients ?? []).map((r) => ({ ...r, step: r.step ?? r.order })), env.stepRules ?? {})}
                  </p>
                )}
                <ol className="space-y-1.5">
                  {/* recipients live at the top level of the detail response
                      (WS9a moved them out of the envelope object) */}
                  {(detail.data?.recipients ?? []).map((r) => (
                    <li key={r.id} className="flex items-center justify-between gap-3 rounded-lg border bg-card p-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary-soft text-xs font-semibold text-primary"
                          title={r.role === "CC" ? "Gets a copy at the end" : `Step ${r.step ?? r.order}`} aria-hidden>
                          {r.role === "CC" ? "cc" : r.step ?? r.order}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">{r.name}{r.role === "APPROVER" && <span className="ml-1.5 text-xs font-normal text-muted-foreground">{tr("approves")}</span>}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {r.email} · {r.role === "CC" ? "copy" : AUTH_METHOD_LABELS[r.authMethod] ?? "email link"}
                          </p>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <div className="flex items-center gap-1.5">
                          {r.signLink && (
                            <>
                              <Button
                                variant="ghost" size="icon" className="h-8 w-8"
                                aria-label={tr("Copy signing link for {name}", { name: r.name })} title={tr("Copy signing link")}
                                onClick={() => {
                                  navigator.clipboard.writeText(`${window.location.origin}${r.signLink}`).then(
                                    () => toast.success(tr("Your signing link copied — it opens as you")),
                                    () => toast.error(tr("Could not copy the link")),
                                  );
                                }}
                              >
                                <Link2 className="h-4 w-4" aria-hidden />
                              </Button>
                              <SignLinkQr name={r.name} path={r.signLink} />
                            </>
                          )}
                          <StatusBadge status={r.status} />
                          {["SENT", "PARTIALLY_SIGNED"].includes(env.status) && ["WAITING", "PENDING", "DELIVERED"].includes(r.status) && (
                            <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" data-testid={`replace-${r.id}`}
                              onClick={() => setReplacing({ recipient: r, name: "", email: "", reason: "" })}>{tr("Replace")}</Button>
                          )}
                        </div>
                        {r.signedAt && <span className="text-[11px] text-muted-foreground">{fmtDate(r.signedAt, true)}</span>}
                      </div>
                    </li>
                  ))}
                </ol>
                <p className="mt-2 text-xs text-muted-foreground">{tr("Signing links are private credentials: only your own link is shown here — every other signer receives theirs by email.")}</p>
              </section>

              {/* Placed signature holders */}
              {env.fields && env.fields.length > 0 && (
                <section aria-labelledby="placed-fields" className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 id="placed-fields" className="text-sm font-semibold">{tr("Signature & Form Holders")}</h3>
                    <Badge variant="secondary" className="text-xs">{env.fields.length}{" "}{tr("placed")}</Badge>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    {env.fields.map((f, i) => (
                      <div key={i} className="flex items-center justify-between rounded-lg border bg-card p-2.5">
                        <span className="font-medium capitalize">{f.type}</span>
                        <span className="text-muted-foreground">{tr("Page")}{" "}{f.pageNumber}</span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              <Separator />

              {/* Audit trail */}
              <section aria-labelledby="audit">
                <h3 id="audit" className="mb-2 text-sm font-semibold">{tr("Audit trail")}</h3>
                <ol className="relative space-y-4 border-l pl-4">
                  {(detail.data?.events ?? []).map((ev) => (
                    <li key={ev.id} className="relative">
                      <span className="absolute -left-[21px] top-1 h-2.5 w-2.5 rounded-full border-2 border-background bg-primary" aria-hidden />
                      <p className="text-sm font-medium capitalize">{ev.action.toLowerCase().replace(/_/g, " ")}</p>
                      <p className="text-xs text-muted-foreground">
                        {ev.actor} · {fmtDate(ev.at, true)}
                      </p>
                      {ev.detail && <p className="mt-0.5 text-xs text-muted-foreground">{ev.detail}</p>}
                    </li>
                  ))}
                </ol>
              </section>

              <EnvelopeLifecycle
                env={env} busy={act.isPending}
                onExtend={(signBy) => act.mutateAsync({ op: "extend", id: env.id, data: { signBy } })}
                onDeleteFiles={() => act.mutateAsync({ op: "deleteFiles", id: env.id })}
              />

              {["SENT", "PARTIALLY_SIGNED"].includes(env.status) && (
                <ReminderComposer envelopeId={env.id} lastRemindedAt={env.lastRemindedAt} onDone={invalidate} />
              )}

              <SignerQuestionsPanel envelopeId={env.id} questions={detail.data?.questions ?? []} onDone={invalidate} />

              <TeamNotes envelopeId={env.id} notes={detail.data?.notes ?? []} members={detail.data?.members ?? []} onDone={invalidate} />
            </div>
          )}
        </SheetContent>
      </Sheet>

      {/* Send dialog */}
      <Dialog open={sendOpen} onOpenChange={setSendOpen}>
        <DialogContent className="grid-cols-[minmax(0,1fr)] sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{selfSign ? tr("Sign a document yourself") : tr("Send a document for signature")}</DialogTitle>
            <DialogDescription>{selfSign
              ? tr("You are the only signer. Nothing is emailed: you sign straight away, and the sealed PDF and its certificate are kept with your documents.")
              : tr("Recipients receive a personal signing link - each token is unique and never exposed to other parties.")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div role="radiogroup" aria-label={tr("Who signs")} className="grid grid-cols-2 gap-1 rounded-lg border p-1">
              {[{ v: false, label: tr("Send to others") }, { v: true, label: tr("Only me") }].map((o) => (
                <button key={String(o.v)} type="button" role="radio" aria-checked={selfSign === o.v}
                  data-testid={o.v ? "mode-self" : "mode-others"}
                  onClick={() => setSelfSign(o.v)}
                  className={cn("h-10 rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selfSign === o.v ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}>
                  {o.label}
                </button>
              ))}
            </div>
            {/* Selected template context if opened from templates catalog */}
            {selectedTemplate && (
              <div className="flex items-center justify-between rounded-lg border border-primary/20 bg-primary/5 p-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <Scale className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-primary">{selectedTemplate.name}</p>
                    <p className="text-xs text-muted-foreground">{tr("Official template ·")}{" "}{selectedTemplate.pages}{" "}{tr("page")}{selectedTemplate.pages > 1 ? "s" : ""} · {selectedTemplate.category}
                    </p>
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => setSelectedTemplate(null)}
                >{tr("Detach")}</Button>
              </div>
            )}

            {/* Document upload step */}
            <div className="space-y-1.5">
              <Label>{tr("Document file (PDF)")}</Label>
              {uploadedDoc ? (
                <div className="flex items-center justify-between rounded-lg border bg-card p-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                      <FileText className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{uploadedDoc.filename}</p>
                      <p className="text-xs text-muted-foreground">
                        {uploadedDoc.pageCount}{" "}{tr("page")}{uploadedDoc.pageCount > 1 ? "s" : ""} · {Math.round(uploadedDoc.byteSize / 1024)} KB
                      </p>
                    </div>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 text-xs text-muted-foreground hover:text-destructive"
                    onClick={() => { setUploadedDoc(null); setBuilderDraft(null); }}
                  >{tr("Replace")}</Button>
                </div>
              ) : (
                <label className="flex flex-col items-center justify-center gap-1.5 rounded-lg border-2 border-dashed p-4 text-center cursor-pointer hover:border-primary/50 hover:bg-muted/30 transition-colors">
                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    className="sr-only"
                    disabled={uploading}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleFileUpload(f);
                    }}
                  />
                  {uploading ? (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground py-2">
                      <Loader2 className="h-4 w-4 animate-spin text-primary" />
                      <span>{tr("Ingesting and extracting pages…")}</span>
                    </div>
                  ) : (
                    <>
                      <UploadCloud className="h-6 w-6 text-muted-foreground" />
                      <p className="text-xs font-medium text-foreground">{tr("Click to upload or drag & drop")}</p>
                      <p className="text-[11px] text-muted-foreground">PDF up to 50 MB</p>
                    </>
                  )}
                </label>
              )}
            </div>

            {/* Direct Visual Builder Launch Callout */}
            {uploadedDoc && (
              <div className="rounded-xl border border-purple-500/30 bg-purple-500/10 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-purple-600 dark:text-purple-400" />
                    <span className="font-semibold text-xs text-foreground">{tr("Visual Document Builder")}</span>
                  </div>
                  <Badge variant="outline" className="border-purple-500/40 text-purple-700 dark:text-purple-300 bg-purple-100 dark:bg-purple-900/30 text-[10px]">
                    {builderDraft && builderDraft.draft.fields.length > 0
                      ? `${builderDraft.draft.fields.length} field${builderDraft.draft.fields.length === 1 ? "" : "s"} placed`
                      : "Interactive Canvas & AI"}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">{tr("Preview pages, place signatures, dates and fields to fill in (text, number, dropdown, checkbox) for each signer, and auto-detect them with AI before sending.")}</p>
                <Button
                  type="button"
                  onClick={openBuilder}
                  className="w-full h-auto min-h-9 gap-1.5 whitespace-normal bg-purple-600 hover:bg-purple-700 text-white font-medium text-xs shadow-sm"
                >
                  <Sparkles className="h-3.5 w-3.5" /> {builderDraft ? "Continue in Document Builder" : "Open in Document Builder"}
                </Button>
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="doc-title">{tr("Document title")}</Label>
              <Input
                id="doc-title" value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                placeholder={tr("e.g. Mutual NDA - Aurora Legal")} className="h-11"
              />
            </div>
            {!selfSign && <div className="space-y-1.5">
              <Label htmlFor="doc-message">{tr("Message to signers")}</Label>
              <Textarea
                id="doc-message" rows={2} value={form.message}
                onChange={(e) => setForm({ ...form, message: e.target.value })}
                placeholder={tr("Optional context shown on the signing page")}
              />
            </div>}
            {!selfSign && <div className="space-y-1.5">
              <Label htmlFor="doc-sign-by">{tr("Sign by")}{" "}<span className="font-normal text-muted-foreground">{tr("(optional)")}</span></Label>
              <Input
                id="doc-sign-by" type="date" value={form.signBy} className="h-11 w-48"
                min={new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}
                max={new Date(Date.now() + 120 * 86_400_000).toISOString().slice(0, 10)}
                onChange={(e) => setForm({ ...form, signBy: e.target.value })}
              />
              <p className="text-xs text-muted-foreground">{tr("Empty: your workspace default from Settings, Data & retention. Pending signers are reminded 3 days and 1 day before; after it, the document expires.")}</p>
            </div>}
            <div className="space-y-1.5">
              <Label htmlFor="doc-locale">{tr("Document language")}</Label>
              <select id="doc-locale" value={docLocale} onChange={(e) => setDocLocale(e.target.value as "" | "en" | "fr")}
                className="h-11 w-48 rounded-md border bg-background px-3 text-sm">
                <option value="">{tr("Workspace default")}</option>
                <option value="en">{tr("English")}</option>
                <option value="fr">{tr("Français")}</option>
              </select>
              <p className="text-xs text-muted-foreground">{tr("The signing page, the emails to recipients and the signature certificate. Each recipient can switch language on the signing page.")}</p>
            </div>
            {selfSign ? (
              <div className="space-y-1.5" data-testid="self-signer">
                <Label>{tr("Signer")}</Label>
                {selfRecipient ? (
                  <div className="flex items-center gap-3 rounded-lg border bg-card p-3">
                    <PenLine className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{selfRecipient.name}</p>
                      <p className="truncate text-xs text-muted-foreground">{selfRecipient.email}</p>
                    </div>
                  </div>
                ) : <p className="text-sm text-muted-foreground">{tr("Loading your account…")}</p>}
                <p className="text-xs text-muted-foreground">{tr("On the signing page, confirm with your signed-in account (or a one-time code by email). The certificate records that you signed in your own authenticated session.")}</p>
              </div>
            ) : <>
            <div className="space-y-2">
              <Label>{tr("Recipients")}</Label>
              {form.recipients.map((r, i) => (
                <div key={i} className="flex gap-2">
                  <Input
                    id={`recipient-${i + 1}-name`}
                    aria-label={`Recipient ${i + 1} name`}
                    value={r.name} placeholder={tr("Name")}
                    onChange={(e) => {
                      const next = [...form.recipients];
                      next[i] = { ...next[i], name: e.target.value };
                      setForm({ ...form, recipients: next });
                    }}
                    className="h-11"
                  />
                  <Input
                    id={`recipient-${i + 1}-email`}
                    aria-label={`Recipient ${i + 1} email`}
                    type="email" value={r.email} placeholder="name@company.com"
                    onChange={(e) => {
                      const next = [...form.recipients];
                      next[i] = { ...next[i], email: e.target.value };
                      setForm({ ...form, recipients: next });
                    }}
                    className="h-11"
                  />
                  {(r.role ?? "SIGNER") !== "CC" && (
                    <Input
                      id={`recipient-${i + 1}-phone`}
                      aria-label={`Recipient ${i + 1} mobile, optional, for SMS reminders`}
                      type="tel" inputMode="tel" value={r.phone ?? ""} placeholder={tr("Mobile (optional)")}
                      title={tr("Optional. Used only for an SMS reminder through your gateway (Settings, Notifications) and pre-filled for SMS codes.")}
                      onChange={(e) => {
                        const next = [...form.recipients];
                        next[i] = { ...next[i], phone: e.target.value };
                        setForm({ ...form, recipients: next });
                      }}
                      className="h-11 w-36 shrink-0"
                    />
                  )}
                  <select
                    aria-label={`Recipient ${i + 1} role`} data-testid={`recipient-${i + 1}-role`}
                    value={r.role ?? "SIGNER"}
                    onChange={(e) => {
                      const next = [...form.recipients];
                      next[i] = { ...next[i], role: e.target.value as RecipientRole };
                      setForm({ ...form, recipients: next });
                    }}
                    className="h-11 w-32 shrink-0 rounded-md border bg-background px-2 text-sm"
                  >
                    {(Object.keys(ROLE_LABELS) as RecipientRole[]).map((role) => <option key={role} value={role}>{ROLE_LABELS[role]}</option>)}
                  </select>
                  {form.recipients.length > 1 && (
                    <Button
                      variant="ghost" size="icon" className="h-11 w-11 shrink-0 text-muted-foreground"
                      aria-label={`Remove recipient ${i + 1}`}
                      onClick={() => setForm({ ...form, recipients: removeRecipient(routing.mode, form.recipients, i) })}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden />
                    </Button>
                  )}
                </div>
              ))}
              <div className="flex flex-wrap gap-2">
                {form.recipients.length < 20 && (
                  <Button
                    variant="outline" size="sm" className="h-11"
                    onClick={() => setForm({ ...form, recipients: [...form.recipients, { name: "", email: "" }] })}
                  >
                    <Plus className="h-4 w-4" aria-hidden />{" "}{tr("Add recipient")}</Button>
                )}
                {(() => {
                  const me = session.data?.user;
                  if (!me || form.recipients.some((r) => r.email.trim().toLowerCase() === me.email.toLowerCase())) return null;
                  const self: RoutedRecipient = { name: [me.firstName, me.lastName].filter(Boolean).join(" ") || me.email, email: me.email };
                  const blank = (r: RoutedRecipient) => !r.name.trim() && !r.email.trim();
                  const add = (first: boolean) => {
                    const rest = form.recipients.filter((r) => !blank(r));
                    // First: step 1 and everyone else one step later; last: after everyone.
                    const list = first
                      ? [{ ...self, step: 1 }, ...rest.map((r) => ({ ...r, step: r.step ? r.step + 1 : undefined, viewStep: r.viewStep ? r.viewStep + 1 : r.viewStep }))]
                      : [...rest, { ...self, step: undefined }];
                    setForm({ ...form, recipients: list });
                  };
                  return (
                    <>
                      <Button variant="ghost" size="sm" className="h-11" data-testid="add-me-first" onClick={() => add(true)}>{tr("Add me first")}</Button>
                      <Button variant="ghost" size="sm" className="h-11" data-testid="add-me-last" onClick={() => add(false)}>{tr("Add me last")}</Button>
                    </>
                  );
                })()}
              </div>
            </div>
            <div className="rounded-lg border p-3">
              <RoutingEditor
                recipients={form.recipients}
                onRecipients={(recipients) => setForm({ ...form, recipients })}
                routing={routing}
                onRouting={setRoutingChoice}
                presets={esign.data?.routingPresets ?? []}
                onSavePreset={(name) => savePreset(name, routing, form.recipients)}
                defaultNotifyEachStep={esign.data?.prefs?.defaultNotifyEachStep === true}
              />
            </div>
            </>}
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setSendOpen(false)}>{tr("Cancel")}</Button>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {/* The primary action unless an uploaded PDF can go through the builder. */}
              <Button
                variant={uploadedDoc ? "outline" : "default"}
                onClick={() => send.mutate()}
                disabled={!form.title.trim() || validRecipients.length === 0 || send.isPending || uploading}
              >
                {selfSign ? (send.isPending ? tr("Preparing…") : tr("Sign now"))
                  : send.isPending ? "Sending…" : validRecipients.length > 0 ? `Send for signature (${validRecipients.length})` : "Send for signature"}
              </Button>
              {uploadedDoc && (
                <Button
                  onClick={openBuilder}
                  disabled={uploading}
                  className="gap-1.5 bg-purple-600 hover:bg-purple-700 text-white font-medium"
                >
                  <Sparkles className="h-4 w-4" />{" "}{tr("Prepare in Builder")}</Button>
              )}
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Replace a recipient who has not acted yet */}
      <Dialog open={!!replacing} onOpenChange={(open) => { if (!open) setReplacing(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{tr("Replace")}{" "}{replacing?.recipient.name}</DialogTitle>
            <DialogDescription>{tr("The new person takes the same place in the signing order, with their own private link; placed fields move to them.")}{replacing && replacing.recipient.status !== "WAITING" ? ` ${replacing.recipient.name}'s link stops working and they are told.` : ""}
            </DialogDescription>
          </DialogHeader>
          {replacing && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="replace-name">{tr("Name")}</Label>
                <Input id="replace-name" value={replacing.name} maxLength={200} onChange={(e) => setReplacing({ ...replacing, name: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="replace-email">{tr("Email")}</Label>
                <Input id="replace-email" type="email" value={replacing.email} maxLength={254} onChange={(e) => setReplacing({ ...replacing, email: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="replace-reason">{tr("Reason")}{" "}<span className="font-normal text-muted-foreground">{tr("(optional, kept in the audit trail)")}</span></Label>
                <Input id="replace-reason" value={replacing.reason} maxLength={500} onChange={(e) => setReplacing({ ...replacing, reason: e.target.value })} />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setReplacing(null)}>{tr("Cancel")}</Button>
            <Button
              data-testid="confirm-replace"
              disabled={!replacing || replacing.name.trim().length < 2 || !replacing.email.includes("@") || act.isPending}
              onClick={() => {
                if (!replacing || !env) return;
                act.mutate({ op: "replaceRecipient", id: env.id, data: {
                  recipientId: replacing.recipient.id, name: replacing.name.trim(), email: replacing.email.trim(), reason: replacing.reason.trim(),
                } }, { onSuccess: () => setReplacing(null) });
              }}
            >{tr("Replace")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Visual Document Builder Overlay */}
      {builderOpen && uploadedDoc && (
        <DocumentBuilder
          documentId={uploadedDoc.id}
          documentFilename={uploadedDoc.filename}
          pageCount={uploadedDoc.pageCount}
          recipients={builderStart.recipients}
          initialFields={builderStart.fields}
          title={form.title || uploadedDoc.filename.replace(/\.pdf$/i, "").replace(/[-_]+/g, " ")}
          message={form.message}
          isSending={send.isPending}
          routing={routing}
          defaultNotifyEachStep={esign.data?.prefs?.defaultNotifyEachStep === true}
          onClose={(draft) => {
            const recipients = draft.recipients.map((r) => ({ name: r.name, email: r.email, role: r.role, step: r.step, viewStep: r.viewStep }));
            setForm((prev) => ({ ...prev, title: draft.title.trim() || prev.title, recipients }));
            setRoutingChoice(draft.routing);
            setBuilderDraft({ draft, recipientsKey: recipientsKey(recipients) });
            setBuilderOpen(false);
            setSendOpen(true);
          }}
          onSend={(placedFields, builderRecipients, currentTitle, builderRouting) => {
            send.mutate({
              fields: placedFields,
              recipients: builderRecipients.map((r) => ({ name: r.name, email: r.email, verification: r.verification, role: r.role, step: r.step, viewStep: r.viewStep })),
              title: currentTitle,
              routing: builderRouting,
            });
          }}
        />
      )}
    </div>
  );
}
