"use client";

/**
 * Admin > Users > Customer invitations (rules in src/lib/customer-invite.ts).
 * Invite a customer with a plan (free for 1 to 12 months, or complimentary:
 * no card, no end) or without one (they choose, a coupon pre-applied). The
 * link is shown once after sending; resending issues a new one.
 */

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Copy, Send, UserPlus } from "lucide-react";
import { apiPost, ApiError } from "@/lib/client";
import { StatusBadge, fmtDate } from "@/components/portal/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { PLAN_ORDER, planDef } from "@/lib/plans";

import { useI18n } from "@/lib/i18n";
export type CustomerInviteRow = {
  id: string; email: string; name: string | null; company: string | null; language: string; access: string;
  planCode: string | null; couponCode: string | null; offer: string; status: string; resendCount: number;
  expiresAt: string; createdAt: string; acceptedAt: string | null;
};

export function AdminCustomerInvites({ invitations }: { invitations: CustomerInviteRow[] }) {
  const { tr } = useI18n();
  const queryClient = useQueryClient();
  const blank = { email: "", name: "", company: "", language: "en", access: "PLAN", planCode: "STARTER", seats: "", period: "1", promoCode: "", message: "" };
  const [form, setForm] = useState(blank);
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState<string | null>(null);

  const act = useMutation({
    mutationFn: (vars: { op: string; id: string; data?: Record<string, unknown> }) =>
      apiPost<{ ok: boolean; message: string; link?: string }>("/api/admin/users", vars),
    onSuccess: (res) => {
      toast.success(res.message);
      if (res.link) setLink(res.link);
      queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
    },
    onError: (err: ApiError) => toast.error(err.message),
  });

  const send = () => act.mutate({ op: "customer-invite.create", id: "", data: {
    email: form.email, name: form.name, company: form.company, language: form.language, access: form.access, message: form.message,
    ...(form.access === "PLAN"
      ? { planCode: form.planCode, seats: form.seats || null, complimentary: form.period === "complimentary", freeMonths: form.period === "complimentary" ? 0 : Number(form.period) }
      : { promoCode: form.promoCode || null }),
  } }, { onSuccess: () => setOpen(false) });

  return (
    <Card data-testid="customer-invitations">
      <CardHeader className="flex flex-row items-center justify-between space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2 text-base"><UserPlus className="h-4 w-4 text-primary" aria-hidden />{" "}{tr("Customer invitations")}</CardTitle>
          <p className="mt-0.5 text-xs text-muted-foreground">{tr("Invite a new customer with a plan (months on us, or complimentary), or let them choose with a coupon.")}</p>
        </div>
        <Button size="sm" data-testid="invite-customer" onClick={() => { setForm(blank); setOpen(true); }}><Send className="h-4 w-4" aria-hidden />{" "}{tr("Invite customer")}</Button>
      </CardHeader>
      <CardContent>
        {invitations.length === 0 ? <p className="text-sm text-muted-foreground">{tr("No invitations yet.")}</p> : (
          <ul className="space-y-2">
            {invitations.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">{i.name ? `${i.name} · ` : ""}{i.email} <StatusBadge status={i.status} /></p>
                  <p className="text-xs text-muted-foreground">
                    {i.company ? `${i.company} · ` : ""}{i.offer}{i.couponCode ? ` (coupon ${i.couponCode})` : ""} · {i.language.toUpperCase()}{" "}{tr("· sent")}{" "}{fmtDate(i.createdAt)}
                    {i.status === "PENDING" ? ` · valid until ${fmtDate(i.expiresAt)}` : i.acceptedAt ? ` · joined ${fmtDate(i.acceptedAt)}` : ""}
                  </p>
                </div>
                {(i.status === "PENDING" || i.status === "EXPIRED") && (
                  <div className="flex gap-1">
                    <Button variant="ghost" size="sm" onClick={() => act.mutate({ op: "customer-invite.resend", id: i.id })}>{tr("Resend")}</Button>
                    {i.status === "PENDING" && <Button variant="ghost" size="sm" className="text-destructive" onClick={() => act.mutate({ op: "customer-invite.revoke", id: i.id })}>{tr("Revoke")}</Button>}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{tr("Invite a customer")}</DialogTitle>
            <DialogDescription>{tr("They receive an email with a personal link (valid 14 days) to set up their access and workspace.")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5"><Label htmlFor="ci-email">{tr("Email")}</Label>
                <Input id="ci-email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
              <div className="space-y-1.5"><Label htmlFor="ci-name">{tr("Name")}{" "}<span className="font-normal text-muted-foreground">{tr("(optional)")}</span></Label>
                <Input id="ci-name" value={form.name} maxLength={120} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
              <div className="space-y-1.5"><Label htmlFor="ci-company">{tr("Company")}{" "}<span className="font-normal text-muted-foreground">{tr("(optional)")}</span></Label>
                <Input id="ci-company" value={form.company} maxLength={80} onChange={(e) => setForm({ ...form, company: e.target.value })} /></div>
              <div className="space-y-1.5"><Label htmlFor="ci-lang">{tr("Language")}</Label>
                <select id="ci-lang" value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })} className="h-10 w-full rounded-md border bg-background px-3 text-sm">
                  <option value="en">{tr("English")}</option><option value="fr">{tr("Français")}</option>
                </select></div>
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">{tr("Access")}</legend>
              {[
                { v: "PLAN", title: tr("With a subscription"), desc: tr("You choose the plan and seats; free for a period or complimentary. No card.") },
                { v: "NONE", title: tr("Without a subscription"), desc: tr("They choose a plan when they join, as at signup. Attach a coupon to give months on us.") },
              ].map((o) => (
                <label key={o.v} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm">
                  <input type="radio" name="ci-access" className="mt-1" checked={form.access === o.v} onChange={() => setForm({ ...form, access: o.v })} data-testid={`ci-access-${o.v}`} />
                  <span><span className="font-medium">{o.title}</span><span className="block text-xs text-muted-foreground">{o.desc}</span></span>
                </label>
              ))}
            </fieldset>
            {form.access === "PLAN" ? (
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1.5"><Label htmlFor="ci-plan">{tr("Plan")}</Label>
                  <select id="ci-plan" value={form.planCode} onChange={(e) => setForm({ ...form, planCode: e.target.value })} className="h-10 w-full rounded-md border bg-background px-3 text-sm">
                    {PLAN_ORDER.map((p) => <option key={p} value={p}>{planDef(p).name}</option>)}
                  </select></div>
                <div className="space-y-1.5"><Label htmlFor="ci-seats">{tr("Seats")}</Label>
                  <Input id="ci-seats" type="number" min={1} placeholder={String(planDef(form.planCode).seatLimit)} value={form.seats} onChange={(e) => setForm({ ...form, seats: e.target.value })} /></div>
                <div className="space-y-1.5"><Label htmlFor="ci-period">{tr("Free period")}</Label>
                  <select id="ci-period" value={form.period} onChange={(e) => setForm({ ...form, period: e.target.value })} className="h-10 w-full rounded-md border bg-background px-3 text-sm">
                    {[1, 2, 3, 6, 12].map((m) => <option key={m} value={String(m)}>{m}{" "}{tr("month")}{m > 1 ? "s" : ""}</option>)}
                    <option value="complimentary">{tr("Complimentary (no end)")}</option>
                  </select></div>
              </div>
            ) : (
              <div className="space-y-1.5"><Label htmlFor="ci-coupon">{tr("Coupon")}{" "}<span className="font-normal text-muted-foreground">{tr("(optional, from Billing > Coupons)")}</span></Label>
                <Input id="ci-coupon" value={form.promoCode} className="font-mono uppercase" onChange={(e) => setForm({ ...form, promoCode: e.target.value.toUpperCase() })} /></div>
            )}
            <div className="space-y-1.5"><Label htmlFor="ci-message">{tr("Personal message")}{" "}<span className="font-normal text-muted-foreground">{tr("(optional)")}</span></Label>
              <Textarea id="ci-message" rows={3} maxLength={2000} value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} /></div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>{tr("Cancel")}</Button>
            <Button data-testid="ci-send" disabled={act.isPending || !form.email.includes("@")} onClick={send}>{tr("Send invitation")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!link} onOpenChange={(o) => { if (!o) setLink(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{tr("Invitation link")}</DialogTitle>
            <DialogDescription>{tr("Also sent by email. It is shown only now: resending creates a new link and the old one stops working.")}</DialogDescription>
          </DialogHeader>
          {link && (
            <div className="flex gap-2">
              <Input readOnly value={link} aria-label={tr("Invitation link")} className="font-mono text-xs" />
              <Button variant="outline" size="icon" aria-label={tr("Copy the link")}
                onClick={() => navigator.clipboard.writeText(link).then(() => toast.success(tr("Link copied")), () => toast.error(tr("Could not copy")))}>
                <Copy className="h-4 w-4" aria-hidden />
              </Button>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}
