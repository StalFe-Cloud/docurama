"use client";

/**
 * /join/<token>: a customer invited by a platform admin. Shows what the
 * invitation gives (a plan free for N months, complimentary, or a plan of
 * their choice with a coupon), then: a new account (name and password; the
 * email is verified by the link itself), or, for an existing account signed
 * in as the invited email, the new workspace. English or French, as the
 * admin chose for this customer.
 */

import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Gift, Loader2, LogIn } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BrandLogo } from "@/components/brand/logo";
import { MarketingHomeLink } from "@/components/brand/home-link";
import { PortalProviders } from "@/components/portal/providers";
import { setSessionToken } from "@/lib/client";
import { planDef } from "@/lib/plans";

type Join = {
  email: string; name: string | null; company: string | null; language: string; access: "PLAN" | "NONE";
  plan: { code: string; name: string } | null; offer: string; message: string | null; expiresAt: string;
  choosablePlans: string[]; accountExists: boolean; signedInAsInvitee: boolean;
};

const TEXT = {
  en: {
    title: "Welcome to Docurama", sub: "You've been invited. Here is what you get:", from: "Message",
    first: "First name", last: "Last name", email: "Email", password: "Password", passwordHint: "At least 10 characters, with a letter and a number.",
    org: "Organisation", plan: "Plan", consent1: "I accept the ", terms: "Terms of Service", and: " and the ", privacy: "Privacy Policy",
    create: "Create my access", accept: "Create my workspace", existing: "An account already exists for", signIn: "Sign in, then open this link again.",
    signInButton: "Sign in", until: "Link valid until", bad: "This invitation cannot be used",
  },
  fr: {
    title: "Bienvenue sur Docurama", sub: "Vous avez été invité. Voici ce qui vous attend :", from: "Message",
    first: "Prénom", last: "Nom", email: "E-mail", password: "Mot de passe", passwordHint: "Au moins 10 caractères, dont une lettre et un chiffre.",
    org: "Organisation", plan: "Offre", consent1: "J'accepte les ", terms: "conditions d'utilisation", and: " et la ", privacy: "politique de confidentialité",
    create: "Créer mon accès", accept: "Créer mon espace", existing: "Un compte existe déjà pour", signIn: "Connectez-vous, puis rouvrez ce lien.",
    signInButton: "Se connecter", until: "Lien valable jusqu'au", bad: "Cette invitation ne peut pas être utilisée",
  },
};

export function JoinCustomer({ token }: { token: string }) {
  return <PortalProviders><Inner token={token} /></PortalProviders>;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { credentials: "same-origin", ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `Request failed (HTTP ${res.status})`);
  return body;
}

function Inner({ token }: { token: string }) {
  const q = useQuery({ queryKey: ["join", token], queryFn: () => call<Join>(`/api/join/${encodeURIComponent(token)}`), retry: false });
  const data = q.data;
  const t = TEXT[data?.language === "fr" ? "fr" : "en"];
  const [form, setForm] = useState({ firstName: "", lastName: "", password: "", organization: "", planCode: "", consent: false });
  const [error, setError] = useState<string | null>(null);
  const submit = useMutation({
    mutationFn: (op: "create" | "accept") => call<{ token?: string }>(`/api/join/${encodeURIComponent(token)}`, {
      method: "POST", body: JSON.stringify({ op, ...form, organization: form.organization || data?.company || "", planCode: form.planCode || data?.choosablePlans[0] }),
    }),
    onSuccess: (res) => { if (res.token) setSessionToken(res.token); window.location.href = "/"; },
    onError: (e: Error) => setError(e.message),
  });

  return (
    <div className="flex min-h-screen flex-col bg-muted">
      <header className="border-b bg-background">
        <div className="mx-auto flex h-16 max-w-3xl items-center px-4 sm:px-6"><MarketingHomeLink><BrandLogo /></MarketingHomeLink></div>
      </header>
      <main className="mx-auto w-full max-w-lg flex-1 px-4 py-10">
        {q.isLoading && <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-label="Loading" /></div>}
        {q.isError && (
          <Card><CardContent className="space-y-2 p-8 text-center" data-testid="join-invalid">
            <h1 className="text-xl font-semibold">{TEXT.en.bad} · {TEXT.fr.bad}</h1>
            <p className="text-sm text-muted-foreground">{(q.error as Error).message}</p>
          </CardContent></Card>
        )}
        {data && (
          <Card>
            <CardContent className="space-y-5 p-6 sm:p-8">
              <div className="space-y-1.5">
                <h1 className="text-2xl font-semibold tracking-tight">{t.title}{data.name ? `, ${data.name}` : ""}</h1>
                <p className="text-sm text-muted-foreground">{t.sub}</p>
              </div>
              <p className="flex items-start gap-2 rounded-lg border border-primary/40 bg-primary-soft/40 p-3 text-sm" data-testid="join-offer">
                <Gift className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden /> {data.offer}
              </p>
              {data.message && (
                <div className="rounded-lg border bg-muted/40 p-3 text-sm"><p className="text-xs font-medium text-muted-foreground">{t.from}</p><p className="mt-1 whitespace-pre-line">{data.message}</p></div>
              )}

              {data.accountExists && !data.signedInAsInvitee ? (
                <div className="space-y-3 text-sm" data-testid="join-sign-in">
                  <p>{t.existing} <span className="font-medium">{data.email}</span>. {t.signIn}</p>
                  <Button asChild><a href="/login"><LogIn className="h-4 w-4" aria-hidden /> {t.signInButton}</a></Button>
                </div>
              ) : (
                <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); setError(null); submit.mutate(data.signedInAsInvitee ? "accept" : "create"); }}>
                  {!data.signedInAsInvitee && (
                    <>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5"><Label htmlFor="join-first">{t.first}</Label>
                          <Input id="join-first" autoComplete="given-name" maxLength={40} value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} /></div>
                        <div className="space-y-1.5"><Label htmlFor="join-last">{t.last}</Label>
                          <Input id="join-last" autoComplete="family-name" maxLength={40} value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} /></div>
                      </div>
                      <div className="space-y-1.5"><Label htmlFor="join-email">{t.email}</Label>
                        <Input id="join-email" value={data.email} readOnly className="bg-muted" /></div>
                      <div className="space-y-1.5"><Label htmlFor="join-password">{t.password}</Label>
                        <Input id="join-password" type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
                        <p className="text-xs text-muted-foreground">{t.passwordHint}</p></div>
                    </>
                  )}
                  <div className="space-y-1.5"><Label htmlFor="join-org">{t.org}</Label>
                    <Input id="join-org" maxLength={80} value={form.organization} placeholder={data.company ?? ""}
                      onChange={(e) => setForm({ ...form, organization: e.target.value })} /></div>
                  {data.access === "NONE" && data.choosablePlans.length > 0 && (
                    <div className="space-y-1.5"><Label htmlFor="join-plan">{t.plan}</Label>
                      <select id="join-plan" value={form.planCode || data.choosablePlans[0]} onChange={(e) => setForm({ ...form, planCode: e.target.value })}
                        className="h-10 w-full rounded-md border bg-background px-3 text-sm">
                        {data.choosablePlans.map((p) => <option key={p} value={p}>{planDef(p).name}</option>)}
                      </select></div>
                  )}
                  {!data.signedInAsInvitee && (
                    <label className="flex items-start gap-3 text-sm">
                      <Checkbox id="join-consent" checked={form.consent} onCheckedChange={(v) => setForm({ ...form, consent: v === true })} className="mt-0.5" />
                      <span>{t.consent1}<a className="underline" href="/terms" target="_blank" rel="noreferrer">{t.terms}</a>{t.and}<a className="underline" href="/privacy" target="_blank" rel="noreferrer">{t.privacy}</a>.</span>
                    </label>
                  )}
                  {error && <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
                  <Button type="submit" className="w-full" data-testid="join-submit" disabled={submit.isPending}>
                    {submit.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} {data.signedInAsInvitee ? t.accept : t.create}
                  </Button>
                  <p className="text-center text-xs text-muted-foreground">
                    {t.until} {new Date(data.expiresAt).toLocaleDateString(data.language === "fr" ? "fr-FR" : "en-GB", { day: "numeric", month: "long", year: "numeric" })}
                  </p>
                </form>
              )}
            </CardContent>
          </Card>
        )}
      </main>
    </div>
  );
}
