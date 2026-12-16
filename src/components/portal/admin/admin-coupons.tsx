"use client";

/**
 * Admin > Billing > Coupons: offer codes (rules in src/lib/promo.ts).
 * Each code gives 1 to 12 months on us on all plans or chosen ones, either with
 * the card taken at checkout (nothing charged until the offer ends) or
 * with no card at all (the plan runs as a trial). Share it as a link
 * (/welcome?code=…) or a QR code; switch it off at any time (workspaces that
 * used it keep their free period). Edit and delete follow updatePromo() and
 * deletePromo(): the code and the card choice are fixed, the months and plans
 * change only while unused, and only an unused code can be deleted.
 */

import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import { toast } from "sonner";
import { Copy, Gift, Pencil, Plus, QrCode, Trash2 } from "lucide-react";
import { apiPost, ApiError } from "@/lib/client";
import { StatusBadge, fmtDate } from "@/components/portal/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { PLAN_ORDER, planDef } from "@/lib/plans";
import { MAX_FREE_MONTHS, parseOfferMonths } from "@/lib/offer-months";

import { useI18n } from "@/lib/i18n";
export type CouponRow = {
  id: string; code: string; label: string; freeMonths: number; cardRequired: boolean; cardRequiredEffective: boolean;
  plans: string; maxRedemptions: number | null; redemptionCount: number; expiresAt: string | null; active: boolean; createdAt: string;
  redemptions: { id: string; tenantName: string; planCode: string; mode: string; status: string; source: string; createdAt: string; endsAt: string | null }[];
};

const plansText = (plans: string, tr: (s: string) => string) => (plans === "ALL" ? tr("All plans") : plans.split("|").map((p) => planDef(p).name).join(", "));

function ShareQr({ url }: { url: string }) {
  const { tr } = useI18n();
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => { QRCode.toDataURL(url, { width: 220, margin: 1 }).then(setSrc).catch(() => setSrc(null)); }, [url]);
  return src ? <img src={src} alt={tr("QR code for the signup link with this coupon")} className="mx-auto h-44 w-44" /> : null;
}

export function AdminCoupons({ coupons }: { coupons: CouponRow[] }) {
  const { tr } = useI18n();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [share, setShare] = useState<CouponRow | null>(null);
  const [details, setDetails] = useState<CouponRow | null>(null);
  const [editing, setEditing] = useState<CouponRow | null>(null);
  const [removing, setRemoving] = useState<CouponRow | null>(null);
  const blank = { code: "", label: tr("Welcome offer"), freeMonths: "1", cardRequired: false, allPlans: true, plans: [] as string[], maxRedemptions: "", expiresAt: "" };
  const [form, setForm] = useState(blank);

  const act = useMutation({
    mutationFn: (vars: { op: string; id: string; data?: Record<string, unknown> }) => apiPost<{ ok: boolean; message: string }>("/api/admin/billing", vars),
    onSuccess: (res) => { toast.success(res.message); queryClient.invalidateQueries({ queryKey: ["admin", "billing"] }); },
    onError: (err: ApiError) => toast.error(err.message),
  });

  const used = (editing?.redemptionCount ?? 0) > 0;
  const monthsOk = parseOfferMonths(form.freeMonths) !== null;
  const startEdit = (c: CouponRow) => {
    setEditing(c);
    setForm({
      code: c.code, label: c.label, freeMonths: String(c.freeMonths), cardRequired: c.cardRequired, allPlans: c.plans === "ALL",
      plans: c.plans === "ALL" ? [] : c.plans.split("|"), maxRedemptions: c.maxRedemptions ? String(c.maxRedemptions) : "",
      expiresAt: c.expiresAt ? c.expiresAt.slice(0, 10) : "",
    });
    setOpen(true);
  };
  const payload = () => ({
    label: form.label, freeMonths: Number(form.freeMonths), plans: form.allPlans ? ["ALL"] : form.plans,
    maxRedemptions: form.maxRedemptions || null, expiresAt: form.expiresAt ? `${form.expiresAt}T23:59:59Z` : null,
  });

  const link = (c: CouponRow) => `${typeof window === "undefined" ? "" : window.location.origin}/welcome?code=${encodeURIComponent(c.code)}`;

  return (
    <Card data-testid="admin-coupons">
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2 text-base"><Gift className="h-4 w-4 text-primary" aria-hidden />{" "}{tr("Coupons")}</CardTitle>
          <p className="mt-0.5 text-xs text-muted-foreground">{tr("Months on us for new subscriptions, 1 to 12: with the card taken at checkout, or with no card at all. One code per workspace.")}</p>
        </div>
        <Button size="sm" onClick={() => { setEditing(null); setForm(blank); setOpen(true); }} data-testid="coupon-new"><Plus className="h-4 w-4" aria-hidden />{" "}{tr("New coupon")}</Button>
      </CardHeader>
      <CardContent>
        {coupons.length === 0 ? (
          <p className="text-sm text-muted-foreground">{tr("No coupons yet.")}</p>
        ) : (
          <ul className="space-y-2">
            {coupons.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3" data-testid={`coupon-${c.code}`}>
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    <span className="font-mono">{c.code}</span>
                    <StatusBadge status={c.active ? "ACTIVE" : "CANCELED"} />
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {c.label} · {tr("{count} month(s) on us", { count: c.freeMonths })} · {c.cardRequired ? (c.cardRequiredEffective ? tr("card at checkout") : tr("card at checkout (no card while payments are manual)")) : tr("no card")}
                    {" · "}{plansText(c.plans, tr)} · {c.maxRedemptions ? tr("used {count} of {max}", { count: c.redemptionCount, max: c.maxRedemptions }) : tr("used {count}", { count: c.redemptionCount })}
                    {c.expiresAt ? ` · ${tr("until {date}", { date: fmtDate(c.expiresAt) })}` : ""}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1">
                  <Button variant="ghost" size="sm" onClick={() => setDetails(c)} disabled={c.redemptions.length === 0}>{tr("Workspaces (")}{c.redemptions.length})</Button>
                  <Button variant="ghost" size="sm" aria-label={tr("Share {code}", { code: c.code })} onClick={() => setShare(c)}><QrCode className="h-4 w-4" aria-hidden />{" "}{tr("Share")}</Button>
                  <Button variant="ghost" size="sm" aria-label={tr("Edit {code}", { code: c.code })} onClick={() => startEdit(c)} data-testid={`coupon-edit-${c.code}`}><Pencil className="h-4 w-4" aria-hidden />{" "}{tr("Edit")}</Button>
                  <Button variant="ghost" size="sm" onClick={() => act.mutate({ op: "coupon.toggle", id: c.id })}>{c.active ? tr("Switch off") : tr("Switch on")}</Button>
                  {c.redemptionCount === 0 && (
                    <Button variant="ghost" size="sm" className="text-destructive" aria-label={tr("Delete {code}", { code: c.code })} onClick={() => setRemoving(c)} data-testid={`coupon-delete-${c.code}`}><Trash2 className="h-4 w-4" aria-hidden /></Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      {/* New coupon, or edit one */}
      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setEditing(null); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing ? tr("Edit {code}", { code: editing.code }) : tr("New coupon")}</DialogTitle>
            <DialogDescription>
              {editing
                ? (used
                  ? tr("Used {count} time(s): the code, how it starts, the offer length and the plans stay as they are.", { count: editing.redemptionCount })
                  : tr("The code and how it starts stay as they are: customers may already have the link."))
                : tr("Customers enter it at signup, on the pricing page or in Settings → Billing.")}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="coupon-code">{tr("Code")}{" "}<span className="font-normal text-muted-foreground">{tr("(empty: generated)")}</span></Label>
                <Input id="coupon-code" value={form.code} maxLength={32} disabled={!!editing} placeholder="e.g. LAUNCH2027" className="font-mono uppercase"
                  onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, "") })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="coupon-label">{tr("What customers see")}</Label>
                <Input id="coupon-label" value={form.label} maxLength={80} onChange={(e) => setForm({ ...form, label: e.target.value })} />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="coupon-months">{tr("Months on us")}{" "}<span className="font-normal text-muted-foreground">{tr("(1 to {max})", { max: MAX_FREE_MONTHS })}</span></Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input id="coupon-months" type="number" inputMode="numeric" min={1} max={MAX_FREE_MONTHS} step={1} value={form.freeMonths} disabled={used}
                  aria-invalid={!monthsOk} onChange={(e) => setForm({ ...form, freeMonths: e.target.value })} className="h-10 w-24" data-testid="coupon-months" />
                {[1, 3, 6, 12].map((m) => (
                  <Button key={m} type="button" size="sm" variant={Number(form.freeMonths) === m ? "secondary" : "outline"} disabled={used}
                    onClick={() => setForm({ ...form, freeMonths: String(m) })}>{tr("{count} month(s)", { count: m })}</Button>
                ))}
              </div>
              {!monthsOk && <p className="text-xs text-destructive">{tr("Enter a whole number of months, 1 to {max}.", { max: MAX_FREE_MONTHS })}</p>}
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">{tr("How it starts")}</legend>
              {[
                { card: false, title: tr("No card"), desc: tr("The plan is active at once. When the offer ends, the customer chooses a term to continue; nothing is charged unless they do.") },
                { card: true, title: tr("Card at checkout"), desc: tr("The customer adds a card at checkout and pays nothing until the offer ends; then the term renews as usual. Fewer drop-offs at the end.") },
              ].map((o) => (
                <label key={String(o.card)} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm">
                  <input type="radio" name="coupon-card" className="mt-1" disabled={!!editing} checked={form.cardRequired === o.card} onChange={() => setForm({ ...form, cardRequired: o.card })}
                    data-testid={o.card ? "coupon-card" : "coupon-no-card"} />
                  <span><span className="font-medium">{o.title}</span><span className="block text-xs text-muted-foreground">{o.desc}</span></span>
                </label>
              ))}
            </fieldset>
            <div className="space-y-2">
              <label className="flex items-center justify-between rounded-lg border p-3 text-sm">
                <span>{tr("All plans")}</span>
                <Switch checked={form.allPlans} disabled={used} onCheckedChange={(v) => setForm({ ...form, allPlans: v })} aria-label={tr("All plans")} />
              </label>
              {!form.allPlans && (
                <div className="flex flex-wrap gap-2">
                  {PLAN_ORDER.map((p) => (
                    <label key={p} className="flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs">
                      <input type="checkbox" disabled={used} checked={form.plans.includes(p)}
                        onChange={(e) => setForm({ ...form, plans: e.target.checked ? [...form.plans, p] : form.plans.filter((x) => x !== p) })} />
                      {planDef(p).name}
                    </label>
                  ))}
                </div>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="coupon-max">{tr("Maximum uses")}{" "}<span className="font-normal text-muted-foreground">{tr("(empty: unlimited)")}</span></Label>
                <Input id="coupon-max" type="number" min={1} value={form.maxRedemptions} onChange={(e) => setForm({ ...form, maxRedemptions: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="coupon-expires">{tr("Valid until")}{" "}<span className="font-normal text-muted-foreground">{tr("(optional)")}</span></Label>
                <Input id="coupon-expires" type="date" value={form.expiresAt} min={new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}
                  onChange={(e) => setForm({ ...form, expiresAt: e.target.value })} />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>{tr("Cancel")}</Button>
            {editing ? (
              <Button data-testid="coupon-save" disabled={act.isPending || !monthsOk || (!form.allPlans && form.plans.length === 0)}
                onClick={() => act.mutate({ op: "coupon.update", id: editing.id, data: payload() }, { onSuccess: () => { setOpen(false); setEditing(null); } })}>{tr("Save changes")}</Button>
            ) : (
              <Button data-testid="coupon-create" disabled={act.isPending || !monthsOk || (!form.allPlans && form.plans.length === 0)}
                onClick={() => act.mutate({ op: "coupon.create", id: "", data: { ...payload(), code: form.code || undefined, cardRequired: form.cardRequired } },
                  { onSuccess: () => setOpen(false) })}>{tr("Create coupon")}</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete an unused coupon */}
      <Dialog open={!!removing} onOpenChange={(o) => { if (!o) setRemoving(null); }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{tr("Delete {code}?", { code: removing?.code ?? "" })}</DialogTitle>
            <DialogDescription>{tr("Nobody has used this code. Links and QR codes already shared will stop working. This cannot be undone.")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)}>{tr("Cancel")}</Button>
            <Button variant="destructive" data-testid="coupon-delete-confirm" disabled={act.isPending}
              onClick={() => removing && act.mutate({ op: "coupon.delete", id: removing.id }, { onSuccess: () => setRemoving(null) })}>{tr("Delete")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Share */}
      <Dialog open={!!share} onOpenChange={(o) => { if (!o) setShare(null); }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>{tr("Share")}{" "}{share?.code}</DialogTitle>
            <DialogDescription>{tr("The signup link applies the code; the QR code opens the same link.")}</DialogDescription>
          </DialogHeader>
          {share && (
            <div className="space-y-3">
              <ShareQr url={link(share)} />
              <div className="flex gap-2">
                <Input readOnly value={link(share)} aria-label={tr("Signup link with the coupon")} className="font-mono text-xs" />
                <Button variant="outline" size="icon" aria-label={tr("Copy the link")}
                  onClick={() => navigator.clipboard.writeText(link(share)).then(() => toast.success(tr("Link copied")), () => toast.error(tr("Could not copy")))}>
                  <Copy className="h-4 w-4" aria-hidden />
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Workspaces that used it */}
      <Dialog open={!!details} onOpenChange={(o) => { if (!o) setDetails(null); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{tr("Workspaces that used")}{" "}{details?.code}</DialogTitle>
          </DialogHeader>
          <ul className="max-h-96 space-y-1.5 overflow-y-auto">
            {details?.redemptions.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5 text-sm">
                <span className="min-w-0">
                  <span className="block font-medium">{r.tenantName}</span>
                  <span className="block text-xs text-muted-foreground">
                    {planDef(r.planCode).name} · {r.mode === "CARD" ? tr("card") : tr("no card")} · {r.source} · {fmtDate(r.createdAt)}{r.endsAt ? ` · ${tr("free until {date}", { date: fmtDate(r.endsAt) })}` : ""}
                  </span>
                </span>
                <StatusBadge status={r.status} />
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
