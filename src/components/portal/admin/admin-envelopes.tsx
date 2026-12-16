"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Ban, Clock, FileSignature } from "lucide-react";
import { apiGet, apiPost, ApiError } from "@/lib/client";
import {
  Column, ConfirmDialog, DataTable, PageHeader, StatusBadge, fmtDate, fmtRelative,
} from "@/components/portal/shared";
import { Progress } from "@/components/ui/progress";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { useI18n } from "@/lib/i18n";
/** Metadata only (adminEnvelopeMeta in src/lib/serializers.ts): no title, no sender or signer identity. */
type EnvelopeRow = {
  id: string; publicCode: string; status: string; tenantName: string;
  createdAt: string; sealedAt: string | null; completedAt: string | null;
  conformanceLevel: string | null; pages: number;
  signerCount: number; signedCount: number; ccCount: number;
};

const STATUS_TABS = ["ALL", "SENT", "PARTIALLY_SIGNED", "COMPLETED", "VOIDED", "DECLINED", "EXPIRED"];

export function AdminEnvelopes() {
  const { tr } = useI18n();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("ALL");
  const queryClient = useQueryClient();

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["admin", "envelopes", page, search, status],
    queryFn: () => apiGet<{ rows: EnvelopeRow[]; total: number; perPage: number }>(`/api/admin/envelopes?page=${page}&perPage=10&status=${status}&q=${encodeURIComponent(search)}`),
  });

  const voidIt = useMutation({
    mutationFn: (vars: { id: string; reason: string }) =>
      apiPost<{ ok: boolean; message: string }>("/api/admin/envelopes", { op: "void", id: vars.id, data: { reason: vars.reason } }),
    onSuccess: (res) => {
      toast.success(res.message);
      queryClient.invalidateQueries({ queryKey: ["admin", "envelopes"] });
    },
    onError: (err: ApiError) => toast.error(err.message),
  });

  const columns: Column<EnvelopeRow>[] = [
    {
      key: "code", header: tr("Verification code"),
      render: (e) => <span className="font-mono text-sm">{e.publicCode}</span>,
    },
    { key: "tenant", header: tr("Tenant"), render: (e) => <span className="text-sm">{e.tenantName}</span> },
    {
      key: "signers", header: tr("Signers"),
      render: (e) => (
        <div className="w-32 space-y-1">
          <p className="text-xs tabular-nums text-muted-foreground">{e.signedCount}/{e.signerCount}{" "}{tr("signed")}</p>
          <Progress value={e.signerCount ? (e.signedCount / e.signerCount) * 100 : 0} aria-label={tr("{signed} of {length} signers have signed", { signed: e.signedCount, length: e.signerCount })} />
        </div>
      ),
    },
    {
      key: "status", header: tr("Status"),
      render: (e) => (
        <div className="flex flex-col items-start gap-1">
          <StatusBadge status={e.status} />
          {e.conformanceLevel && <span className="text-[11px] text-muted-foreground">PAdES {e.conformanceLevel}</span>}
        </div>
      ),
    },
    { key: "created", header: tr("Sent"), render: (e) => <span className="whitespace-nowrap text-sm text-muted-foreground">{fmtRelative(e.createdAt)}</span> },
    {
      key: "sealed", header: tr("Sealed"),
      render: (e) => e.sealedAt
        ? <span className="whitespace-nowrap text-sm text-muted-foreground">{fmtRelative(e.sealedAt)}</span>
        : <span className="text-xs text-muted-foreground">{tr("not sealed")}</span>,
    },
    {
      key: "actions", header: <span className="sr-only">{tr("Actions")}</span>, className: "w-20",
      render: (e) => (
        <div className="flex justify-end">
          {["SENT", "PARTIALLY_SIGNED", "DRAFT"].includes(e.status) && (
            <ConfirmDialog
              trigger={
                <Button variant="ghost" size="icon" className="h-11 w-11 text-destructive" aria-label={tr("Void {title}", { title: e.publicCode })} title={tr("Void envelope")}>
                  <Ban className="h-4 w-4" aria-hidden />
                </Button>
              }
              title={tr("Void this envelope?")}
              description={tr("{title} - signers receive a void notification and the audit trail records the void with your reason.", { title: e.publicCode })}
              confirmLabel={tr("Void envelope")}
              requireReason
              onConfirm={(reason) => voidIt.mutateAsync({ id: e.id, reason })}
            />
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title={tr("Envelopes")}
        description={tr("Signing activity across workspaces: verification code, status and progress only. Titles, documents and the people involved stay private to each workspace.")}
      />

      <Tabs value={status} onValueChange={(v) => { setStatus(v); setPage(1); }}>
        <TabsList className="h-11 flex-wrap">
          {STATUS_TABS.map((s) => (
            <TabsTrigger key={s} value={s} className="min-h-9">
              {s === "ALL" ? "All" : StatusLabel(s)}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <DataTable<EnvelopeRow>
        ariaLabel={tr("Envelope monitor")}
        columns={columns}
        rows={data?.rows ?? []}
        total={data?.total}
        page={page}
        perPage={data?.perPage ?? 10}
        loading={isLoading}
        error={error ? (error as Error).message : null}
        onPageChange={setPage}
        onSearch={(q) => { setSearch(q); setPage(1); }}
        searchPlaceholder={tr("Search by verification code or workspace…")}
        onRetry={() => refetch()}
        emptyTitle={status === "ALL" ? "No envelopes yet" : `No ${StatusLabel(status).toLowerCase()} envelopes`}
        emptyDescription={status === "ALL" ? undefined : "Try a different status filter or clear the search."}
        emptyAction={
          status !== "ALL" ? (
            <Button variant="outline" size="sm" className="h-11" onClick={() => setStatus("ALL")}>
              <Clock className="h-4 w-4" aria-hidden />{" "}{tr("Clear filter")}</Button>
          ) : undefined
        }
      />

      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <FileSignature className="h-3.5 w-3.5" aria-hidden />{tr("Platform staff see no document content, titles, names or email addresses here (GDPR data minimisation).")}</p>
    </div>
  );
}

function StatusLabel(s: string) {
  return s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
