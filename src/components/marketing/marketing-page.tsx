"use client";

/**
 * docurama.eu public marketing landing page.
 *
 * Served at `/` for unauthenticated visitors on the marketing domain (and at
 * `/marketing` for an always-available preview). The application itself lives
 * at app.docurama.eu. Sign in points to /login, the primary CTA to /welcome.
 *
 * Design rules applied (taste-skill): no em-dashes anywhere, one accent
 * (emerald), one signup CTA label across the page, live product demos only
 * (the hero movie, the bento table and verify demos, and the tabbed live
 * examples), asymmetric hero, bento grid with exact cell count and rhythm,
 * no "Step N" labels, eyebrows rationed to two, middle dots rationed,
 * honest copy ("aligned", never "certified"). The developer section lives
 * on its own /developers page.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowRight, BadgeCheck, BellRing, FileSignature, FileCheck2, Fingerprint,
  Lock, Menu, X, PenTool, ScrollText, ShieldCheck, Timer, MessageSquare, Mail, CalendarClock,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { BrandLogo, BRAND_LEGAL_NAME, BRAND_ADDRESS } from "@/components/brand/logo";
import { HeroDemo } from "@/components/marketing/hero-demo";
import { Playground } from "@/components/marketing/playground/playground";
import { KnowledgeLinks } from "@/components/marketing/knowledge-links";
import { TableDemo } from "@/components/marketing/table-demo";
import { VerifyDemo } from "@/components/marketing/verify-demo";
import { LiveExamples } from "@/components/marketing/live-examples";
import { ScrollTop } from "@/components/marketing/scroll-top";
import { CookieNotice } from "@/components/marketing/cookie-notice";
import { LanguageSwitcher } from "@/components/i18n/language-switcher";
import { useI18n } from "@/lib/i18n";
import { msg } from "@/lib/locale";
import { rich } from "@/components/i18n/rich";
import { cn } from "@/lib/utils";
import {
  PLAN_CATALOG, PLAN_ORDER, BILLING_TERMS, type BillingTerm,
  effectiveMonthlyEur, termTotalEur, termSavingsEur, planHasFreeTrial,
} from "@/lib/plans";

const NAV = [
  { href: "#product", labelKey: "nav.product", fallback: "Product" },
  { href: "#examples", labelKey: "nav.examples", fallback: "Examples" },
  { href: "#compliance", labelKey: "nav.compliance", fallback: "Compliance" },
  { href: "#pricing", labelKey: "nav.pricing", fallback: "Pricing" },
  { href: "/docs", labelKey: "nav.docs", fallback: "Docs" },
  { href: "/developers", labelKey: "nav.developers", fallback: "Developers" },
  { href: "#faq", labelKey: "nav.faq", fallback: "FAQ" },
];

/** The bento: three feature cells plus two live product demos. */
const BENTO_FEATURES = [
  {
    icon: FileSignature,
    title: msg("Send and eSign"),
    body: msg("Everyone at once, one after another, or custom steps where any one of two directors can countersign. Approvers, copies and reminders to whoever's turn it is. Signers never need an account."),
  },
  {
    icon: Fingerprint,
    title: msg("Signed PDFs any reader can check"),
    body: msg("Every completed PDF is signed at PAdES B-LTA: certificates, revocation proofs and an archive timestamp are embedded, so it stays verifiable for decades. Bring your CA or QTSP seal certificate to show as trusted in Acrobat."),
  },
  {
    icon: Timer,
    title: msg("RFC 3161 timestamps"),
    body: msg("Every seal and every signed PDF is timestamped by an independent authority: DigiCert by default, or your own TSA."),
  },
];

/** Capabilities listed below the bento as a quiet two-column cluster. */
const ALSO_INCLUDED = [
  { icon: Mail, title: msg("Documents delivered, not hoarded"), body: msg("At completion every party receives two attachments: the signed document and a separate signature certificate. Files leave our servers after 7 days by default; the code and the certificate keep proving the signatures.") },
  { icon: CalendarClock, title: msg("Deadlines and expiry"), body: msg("A sign-by date on every document, reminders 3 days and 1 day before, then it expires. Choose how long files and evidence are kept, with legal holds when you need them.") },
  { icon: BellRing, title: msg("Smart reminders"), body: msg("Manual nudges, per-envelope jobs or platform schedules with quiet hours and SMS escalation, sent only to the people whose turn it is.") },
  { icon: MessageSquare, title: msg("SMS codes and reminders"), body: msg("Signer codes, and a reminder by SMS after the days you choose, through your own Twilio or Vonage account. Nobody else holds the numbers.") },
  {
    icon: ScrollText,
    title: msg("Templates & Legal Contracts"),
    body: msg("Turn repeatedly signed documents into templates, or start instantly from our statutory French legal contracts."),
    href: "/modeles-de-contrats",
    linkText: msg("Explore French legal templates →"),
  },
  { icon: BadgeCheck, title: msg("Sending domains"), body: msg("Send from your own domain after live DNS verification over DNS-over-HTTPS.") },
];

const COMPLIANCE = [
  {
    icon: ShieldCheck,
    tag: "GDPR",
    title: msg("European by design"),
    points: [
      msg("EU data residency. Documents are processed and stored in the European Union."),
      msg("DSAR intake with access, erasure, rectification and portability workflows."),
      msg("Versioned consent records captured at signup (Art. 7 proof)."),
      msg("Data minimised by default: files deleted 7 days after signing, evidence anonymised after 10 years."),
      msg("DPO reachable at privacy@docurama.eu within statutory deadlines."),
    ],
  },
  {
    icon: FileCheck2,
    tag: "eIDAS",
    title: msg("Signature levels that mean something"),
    points: [
      msg("Simple, Advanced and Qualified-aligned signing workflows."),
      msg("Long-term PAdES B-LTA signed PDFs, verifiable in any PDF reader for decades."),
      msg("Per-tenant signing certificates with revocation and thumbprints."),
      msg("Honest conformance reporting. The level shown is the level applied."),
    ],
  },
  {
    icon: Lock,
    tag: "21 CFR Part 11",
    title: msg("Controls for regulated teams"),
    points: [
      msg("§11.50 signature manifestation: printed name, date and meaning on every signature."),
      msg("§11.100 identity and consent records, versioned and audit-logged."),
      msg("Optional re-authentication before each signing action."),
      msg("Organization-wide Part 11 mode: every signer verifies with a one-time code or a matching signed-in account."),
    ],
  },
];

const FAQS = [
  {
    q: msg("What's the difference between Solo and Starter?"),
    a: msg("Solo includes one seat and 30 envelopes for €12/month. Starter includes three seats and 100 envelopes for €29/month. Both include 35 sending days and rollover; Business supports larger teams."),
  },
  {
    q: msg("Is Docurama an EU company, and where is my data?"),
    a: msg("Docurama is a product of VOIRIA SAS (RCS Paris 131 914 012), 1 Rue Marguerin, 75014 Paris, France. Customer documents and signing evidence are processed and stored in the European Union."),
  },
  {
    q: msg("Are the signatures legally valid?"),
    a: msg("Docurama implements eIDAS-aligned electronic signature workflows (Simple and Advanced) with cryptographic sealing and RFC 3161 timestamps. For most B2B contracts across the EU, Simple and Advanced eSignatures are sufficient and fully enforceable. The signing level applied to each document is reported honestly in its evidence record."),
  },
  {
    q: msg("We're a regulated company. Can you support 21 CFR Part 11?"),
    a: msg("Yes. Organizations can enable Part 11 mode, which enforces signature manifestation under §11.50 (printed name, date/time and meaning of signature), versioned signer-consent records under §11.100, optional re-authentication before signing, and audit events on every mutation."),
  },
  {
    q: msg("Can we send from our own domain?"),
    a: msg("Yes. Add your domain in Settings, then Account, and Docurama verifies it over live DNS (TXT) before any mail is sent from it, protecting both deliverability and your brand."),
  },
  {
    q: msg("Is there an API?"),
    a: msg("Business and Enterprise plans include a REST API with X-API-Key authentication, envelope and template endpoints, a public verification endpoint and signed webhooks. An MCP server is also available for AI-agent integrations. See the API documentation at docs.docurama.eu."),
  },
  {
    q: msg("How long do you keep our documents?"),
    a: msg("Every party receives the signed document and its signature certificate by email when signing completes. Docurama keeps the files 7 days by default, and you choose: 1, 7, 30 or 90 days on every plan, up to 1 year on Business, and up to 10 years or until you delete them on Enterprise. The evidence record (who signed, when and how, and the seal) is kept 10 years, then anonymised. Anyone can still check the seal with the document's code or the certificate after that. Documents nobody finished signing expire at their deadline, 30 days after sending unless you set another date."),
  },
  {
    q: msg("Can people sign in a set order?"),
    a: msg("Yes, on every plan. Choose everyone at once, one after another, or custom steps: people in a step sign together, steps run in order, and a step can need everyone or any one of them. Each person is emailed when it is their turn, approvers approve without signing, and the order is part of what the seal protects."),
  },
  {
    q: msg("What is the signature certificate?"),
    a: msg("A separate PDF that comes with every signed document. It lists each participant, how they proved who they were, when they acted and in which step, the full event timeline, the fingerprints of the original and signed documents, and the seal with its RFC 3161 timestamp. It is digitally signed, and it carries the seal record inside, so it can be checked on our verify page or offline, even after the files are deleted."),
  },
  {
    q: msg("Do you run offers?"),
    a: msg("Solo starts with a 14-day free trial. When we run an offer, a code gives up to 12 months on us on any plan: some codes need no card at all, others take your card at checkout and charge nothing until the offer ends. Enter a code at signup, from a link, or in Settings, Billing."),
  },
  {
    q: msg("How do we exercise GDPR rights?"),
    a: msg("Write to privacy@docurama.eu or use the DSAR tooling available to workspace administrators. Access, erasure, rectification and portability requests are tracked with statutory due dates and completion records."),
  },
];

export function MarketingPage() {
  const [menuOpen, setMenuOpen] = useState(false);
  // Promotional billing-term switch: monthly (no engagement) or a committed
  // 3/6/12-month term with an incremental discount. Drives every card price.
  const [termChoice, setTermChoice] = useState<BillingTerm>(BILLING_TERMS[0]);
  // The hero is a clickable product; the replay movie stays one click away.
  const [heroMode, setHeroMode] = useState<"try" | "watch">("try");
  const { t, tr, trPlural, locale } = useI18n();
  // ?code= free-month coupon (src/lib/promo.ts): a banner above the plans, and the code on every plan link.
  const [promo, setPromo] = useState<Promo | null>(null);
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get("code")?.trim().toUpperCase();
    if (!code) return;
    fetch(`/api/billing/promo?code=${encodeURIComponent(code)}`)
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { promo?: Promo };
        if (res.ok && body.promo) setPromo(body.promo);
      })
      .catch(() => undefined);
  }, []);

  return (
    <div className="min-h-screen bg-background">
      {/* Nav: one line, 64px, light */}
      <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur">
        <nav className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6" aria-label="Main">
          <a href="#top" className="flex items-center gap-2" aria-label="Docurama home">
            <BrandLogo tagline size="sm" />
          </a>
          <div className="hidden items-center gap-6 md:flex">
            {NAV.map((n) => (
              <a key={n.href} href={n.href} className="text-sm font-medium text-muted-foreground transition-colors hover:text-foreground">
                {t(n.labelKey, n.fallback)}
              </a>
            ))}
          </div>
          <div className="hidden items-center gap-2 md:flex">
            <LanguageSwitcher />
            {/* Real links (asChild + Link), not onClick navigations: the CTAs
                keep working before hydration and for assistive tech, and the
                in-app transition stays client-side once hydrated. */}
            <Button variant="ghost" size="sm" asChild>
              <Link href="/login">{t("nav.signIn", "Sign in")}</Link>
            </Button>
            <Button size="sm" asChild>
              <Link href="/welcome">{t("nav.startTrial", "Start free trial")}</Link>
            </Button>
          </div>
          <button
            type="button" className="flex h-10 w-10 items-center justify-center rounded-lg border md:hidden"
            aria-expanded={menuOpen} aria-label={tr("Toggle menu")}
            onClick={() => setMenuOpen((v) => !v)}
          >
            {menuOpen ? <X className="h-5 w-5" aria-hidden /> : <Menu className="h-5 w-5" aria-hidden />}
          </button>
        </nav>
        {menuOpen && (
          <div className="space-y-1 border-t bg-background p-4 md:hidden">
            <div className="flex justify-end pb-2 border-b">
              <LanguageSwitcher />
            </div>
            {NAV.map((n) => (
              <a key={n.href} href={n.href} onClick={() => setMenuOpen(false)} className="block rounded-lg px-3 py-2.5 text-sm font-medium hover:bg-muted">
                {t(n.labelKey, n.fallback)}
              </a>
            ))}
            <div className="flex gap-2 pt-2">
              <Button variant="outline" className="flex-1" asChild>
                <Link href="/login">{t("nav.signIn", "Sign in")}</Link>
              </Button>
              <Button className="flex-1" asChild>
                <Link href="/welcome">{t("nav.startTrial", "Start free trial")}</Link>
              </Button>
            </div>
          </div>
        )}
      </header>

      {/* Hero: centered statement over the live product movie */}
      {/* overflow-x-clip: the decorative glow behind the demo is wider than the viewport on small screens */}
      <section id="top" className="overflow-x-clip border-b">
        <div className="mx-auto w-full max-w-6xl px-4 py-12 sm:px-6 sm:py-16">
          <div className="text-center">
            <h1 className="hero-in mx-auto max-w-3xl text-4xl font-semibold leading-[1.06] tracking-tighter sm:text-5xl lg:text-6xl">
              {locale === "fr" ? (
                <>
                  Signez vos documents.<br />
                  <span className="text-primary">Prouvez l'essentiel.</span>
                </>
              ) : (
                <>
                  Sign documents.<br />
                  <span className="text-primary">Prove everything.</span>
                </>
              )}
            </h1>
            <p className="hero-in mx-auto mt-5 max-w-xl text-base leading-relaxed text-muted-foreground sm:text-lg" style={{ animationDelay: ".08s" }}>
              {t("hero.subtitle", "EU-built eSignatures with cryptographic evidence: X.509 sealing, RFC 3161 timestamps and an audit trail built for review.")}
            </p>
            <div className="hero-in mt-7 flex flex-wrap justify-center gap-3" style={{ animationDelay: ".16s" }}>
              <Button size="lg" asChild>
                <Link href="/welcome">
                  {t("hero.startFree", "Start free trial")} <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
              </Button>
              <Button size="lg" variant="outline" asChild>
                <Link href="/verify">{t("hero.verifyDoc", "Verify a document")}</Link>
              </Button>
            </div>
          </div>
          <figure className="relative mt-8 sm:mt-10 w-full">
            <div aria-hidden className="pointer-events-none absolute -inset-x-8 -top-8 bottom-0 rounded-[32px]" style={{ background: "radial-gradient(60% 55% at 50% 30%, rgba(15,122,90,.06), transparent 70%)" }} />
            <div className="relative w-full">
              {heroMode === "try" ? <Playground /> : <HeroDemo />}
            </div>
            <figcaption className="mx-auto mt-2 max-w-2xl text-center text-xs leading-relaxed text-muted-foreground">
              {heroMode === "try" ? (
                <button type="button" onClick={() => setHeroMode("watch")} className="underline-offset-4 hover:text-foreground hover:underline">
                  {t("hero.watchReplay", "Prefer to watch? Play the 40-second replay")}
                </button>
              ) : (
                <>
                  {t("hero.caption", "The StålFe demo workspace replayed end to end: a mill certificate goes to the foundry, is signed, sealed and proven with cryptographic evidence.")}{" "}
                  <button type="button" onClick={() => setHeroMode("try")} className="font-medium text-foreground underline-offset-4 hover:underline">
                    {t("hero.tryIt", "Try it yourself")}
                  </button>
                </>
              )}
            </figcaption>
          </figure>
        </div>
      </section>

      {/* Trust strip: quiet, under the hero */}
      <section aria-label="Trust summary" className="border-b bg-muted/40">
        <p className="mx-auto max-w-6xl px-4 py-4 text-center text-xs leading-relaxed text-muted-foreground sm:px-6">
          {t("trust.summary", "EU data residency. GDPR and eIDAS-aligned workflows with 21 CFR Part 11-supporting controls. Public status at docurama.eu/status, platform security at docurama.eu/security.")}
        </p>
      </section>

      {/* Product bento: 2 live demos + 3 feature cells, asymmetric */}
      <section id="product" className="reveal border-b">
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6 lg:py-24">
          <h2 className="max-w-xl text-2xl font-semibold tracking-tight sm:text-3xl">
            {tr("A complete evidence pipeline, not just a signature in a corner")}
          </h2>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted-foreground sm:text-base">
            {tr("From the first invitation email to the sealed archive, every step is recorded, hashed and reportable.")}
          </p>

          <div className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-6">
            {/* Documents table: live demo, large cell, spans two rows */}
            <figure className="md:col-span-2 lg:col-span-4 lg:row-span-2">
              <div className="flex h-full flex-col overflow-hidden rounded-xl border bg-card">
                <div className="min-h-0 flex-1 border-b">
                  <TableDemo />
                </div>
                <figcaption className="px-5 py-4 text-xs leading-relaxed text-muted-foreground">
                  {tr("Signer progress, status and the evidence digest for every envelope in the workspace, replayed live.")}
                </figcaption>
              </div>
            </figure>

            {BENTO_FEATURES.slice(0, 2).map((f) => (
              <div key={f.title} className="rounded-xl border bg-card p-5 lg:col-span-2">
                <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg bg-primary-soft text-primary">
                  <f.icon className="h-5 w-5" aria-hidden />
                </span>
                <h3 className="text-sm font-semibold">{tr(f.title)}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{tr(f.body)}</p>
              </div>
            ))}

            {/* Timestamps feature cell */}
            <div className="rounded-xl border bg-primary-soft/30 p-5 md:col-span-2 lg:col-span-2">
              <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg bg-card text-primary">
                <Timer className="h-5 w-5" aria-hidden />
              </span>
              <h3 className="text-sm font-semibold">{tr(BENTO_FEATURES[2].title)}</h3>
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{tr(BENTO_FEATURES[2].body)}</p>
            </div>

            {/* Public verify portal: live demo, wide cell to close the grid */}
            <figure className="md:col-span-2 lg:col-span-4">
              <div className="flex h-full flex-col overflow-hidden rounded-xl border bg-card">
                <div className="min-h-0 flex-1 border-b">
                  <VerifyDemo />
                </div>
                <figcaption className="px-5 py-4 text-xs leading-relaxed text-muted-foreground">
                  {tr("Anyone can check a completed document's code on the public portal. Proof without exposing the file.")}
                </figcaption>
              </div>
            </figure>
          </div>

          {/* Also included: quiet two-column cluster, no card chrome */}
          <div className="mt-12 grid gap-x-10 gap-y-6 sm:grid-cols-2">
            {ALSO_INCLUDED.map((f) => (
              <div key={f.title} className="flex gap-3.5">
                <f.icon className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
                <div>
                  <h3 className="text-sm font-semibold">{tr(f.title)}</h3>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{tr(f.body)}</p>
                  {"href" in f && f.href && (
                    <a
                      href={f.href}
                      className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                    >
                      {("linkText" in f && f.linkText) ? tr(f.linkText) : tr("Learn more →")}
                    </a>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Live examples: one product flow per document type */}
      <LiveExamples />

      {/* Compliance: three framework rows, tag and title left, points right */}
      <section id="compliance" className="reveal border-b bg-muted/40">
        <div className="mx-auto max-w-6xl px-4 py-20 sm:px-6 lg:py-24">
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-primary">{tr("Compliance")}</p>
          <h2 className="mt-3 max-w-xl text-2xl font-semibold tracking-tight sm:text-3xl">
            {tr("Evidence you can show an auditor")}
          </h2>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted-foreground sm:text-base">
            {tr("Three frameworks, each backed by real mechanisms in the product rather than badges on a page.")}
          </p>

          <div className="mt-14 space-y-16">
            {COMPLIANCE.map((c) => (
              <div key={c.tag} className="grid gap-6 lg:grid-cols-12 lg:gap-12">
                <div className="lg:col-span-4">
                  <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary-soft text-primary">
                    <c.icon className="h-5 w-5" aria-hidden />
                  </span>
                  <span className="mt-4 inline-block rounded-md border bg-card px-2.5 py-0.5 text-[11px] font-bold tracking-wide text-muted-foreground">
                    {c.tag}
                  </span>
                  <h3 className="mt-3 text-lg font-semibold tracking-tight">{tr(c.title)}</h3>
                </div>
                <ul className="grid gap-x-10 gap-y-4 self-center sm:grid-cols-2 lg:col-span-8">
                  {c.points.map((p) => (
                    <li key={p} className="text-sm leading-relaxed text-muted-foreground">{tr(p)}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* How it works: asymmetric 1 + 2, verb labels only */}
      <section className="reveal border-b">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:py-20">
          <h2 className="max-w-xl text-2xl font-semibold tracking-tight sm:text-3xl">
            {tr("Three moves to a sealed contract")}
          </h2>
          <div className="mt-10 grid gap-10 lg:grid-cols-2">
            <div className="space-y-4 rounded-xl border bg-card p-6 sm:p-8">
              <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary-soft text-primary">
                <PenTool className="h-5 w-5" aria-hidden />
              </span>
              <h3 className="text-lg font-semibold tracking-tight">{tr("Prepare and send")}</h3>
              <p className="text-sm leading-relaxed text-muted-foreground">
                {tr("Upload your document, add the people who sign or approve, choose the signing order and a deadline. Invitations go out from notifications@docurama.eu or your own verified domain, to each person when it is their turn.")}
              </p>
            </div>
            <div className="grid gap-6">
              <div className="space-y-3">
                <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary-soft text-primary">
                  <FileSignature className="h-5 w-5" aria-hidden />
                </span>
                <h3 className="text-lg font-semibold tracking-tight">{tr("Sign anywhere")}</h3>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  {tr("Signers draw, type or upload a signature on any device, in English or French. Identity is captured, consent is versioned, and every action lands in the event ledger.")}
                </p>
              </div>
              <div className="space-y-3 border-t pt-6">
                <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary-soft text-primary">
                  <BadgeCheck className="h-5 w-5" aria-hidden />
                </span>
                <h3 className="text-lg font-semibold tracking-tight">{tr("Seal and prove")}</h3>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  {tr("On completion the document is sealed with your certificate and timestamped via RFC 3161. Everyone receives the signed document and its signature certificate by email, and a public verification code anyone can check.")}
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Pricing */}
      <section id="pricing" className="reveal border-b bg-muted/40">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:py-20">
          <h2 className="max-w-xl text-2xl font-semibold tracking-tight sm:text-3xl">
            {tr("Simple, EU-priced plans")}
          </h2>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted-foreground sm:text-base">
            {tr("Solo starts with a 14-day free trial, no credit card required. Starter and Business start the moment you check out. Monthly billing has no engagement, cancel anytime. Commit to a term and the discount grows: 3 months −5%, 6 months −10%, 12 months −20%. Enterprise is priced to your contract. Prices exclude VAT.")}
          </p>

          {promo && (
            <p className="mt-6 flex max-w-2xl items-start gap-2 rounded-xl border border-primary/40 bg-primary-soft/40 px-4 py-3 text-sm" role="status" data-testid="pricing-promo">
              <BadgeCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
              <span>
                <span className="font-semibold">{promo.label}</span>: {trPlural(promo.freeMonths, "{count} month on us", "{count} months on us")} · {promo.plans === "ALL" ? tr("all plans") : promo.planNames}
                {" · "}{promo.cardRequired ? tr("Add your card at checkout; nothing is charged until the offer ends.") : tr("No card needed.")}
                {" "}{rich(tr("Code {code} is applied when you sign up below."), { code: <span className="font-mono">{promo.code}</span> })}
              </span>
            </p>
          )}

          {/* Promotional billing-term switch */}
          <div className="mt-8">
            <div className="inline-flex max-w-full flex-wrap gap-1 rounded-xl border bg-card p-1" role="tablist" aria-label={tr("Billing term")}>
              {BILLING_TERMS.map((bt) => {
                const active = bt.months === termChoice.months;
                return (
                  <button
                    key={bt.months}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTermChoice(bt)}
                    className={cn(
                      "flex-1 rounded-lg px-3 py-2 text-xs font-medium transition-colors sm:text-sm",
                      active ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {tr(bt.label)}
                    {bt.discountPct > 0 && (
                      <span className={cn("ml-1.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold", active ? "bg-primary-foreground/20 text-primary-foreground" : "bg-emerald-100 text-emerald-800")}>
                        −{bt.discountPct}%
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <p className="mt-2.5 text-xs text-muted-foreground">
              {termChoice.months === 1
                ? tr("No engagement. Pay monthly and cancel anytime.")
                : tr("Committed {months}-month term: −{pct}% off list price, billed once for the term.", { months: termChoice.months, pct: termChoice.discountPct })}
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
            {PLAN_ORDER.map((code) => (
              <PricingCard key={code} code={code} term={termChoice} promo={promo} />
            ))}
          </div>
          <p className="mt-6 text-xs text-muted-foreground">
            <strong className="font-semibold text-foreground">{tr("Choose the allowance your team needs.")}</strong>{" "}
            {tr("Solo includes 30 envelopes and one seat; Starter includes 100 envelopes and three seats.")}
          </p>
          <p className="mt-3 text-xs text-muted-foreground">
            {tr("Unused envelopes roll over to the next period on renewal (up to one monthly allowance), so a quiet month is never a lost month. Need more envelopes, self-hosting or on-premises deployment?")}{" "}
            <Link className="font-medium underline underline-offset-2" href="/enterprise">{tr("Talk to sales about Enterprise")}</Link>.
          </p>
        </div>
      </section>

      {/* FAQ */}
      <section id="faq" className="reveal border-b bg-muted/40">
        <div className="mx-auto max-w-3xl px-4 py-16 sm:px-6 lg:py-20">
          <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">{tr("Frequently asked")}</h2>
          <div className="mt-8 space-y-3">
            {FAQS.map((f) => (
              <details key={f.q} className="group rounded-xl border bg-card px-5 py-4">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-sm font-medium">
                  {tr(f.q)}
                  <span className="text-muted-foreground transition-transform group-open:rotate-45" aria-hidden>+</span>
                </summary>
                <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{tr(f.a)}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* Final CTA: left-aligned */}
      <section className="reveal border-b">
        <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-16 sm:px-6 lg:flex-row lg:items-center lg:justify-between lg:py-20">
          <div>
            <h2 className="max-w-xl text-2xl font-semibold tracking-tight sm:text-3xl">
              {tr("Your next contract deserves better than a scanned PDF")}
            </h2>
            <p className="mt-3 max-w-md text-sm leading-relaxed text-muted-foreground">
              {tr("Set up a compliant eSignature workspace in about two minutes. Free for 14 days, no credit card required.")}
            </p>
          </div>
          <div className="shrink-0">
            <Button size="lg" asChild>
              <Link href="/welcome">
                {tr("Start free trial")} <ArrowRight className="h-4 w-4" aria-hidden />
              </Link>
            </Button>
          </div>
        </div>
      </section>

      <KnowledgeLinks />

      {/* Footer */}
      <footer className="bg-muted/40">
        <div className="mx-auto grid max-w-6xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-4">
            <a href="#top" aria-label="Docurama home" className="inline-flex"><BrandLogo tagline size="sm" /></a>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {BRAND_LEGAL_NAME}<br />{BRAND_ADDRESS}<br />{tr("EU data residency. Paris, France.")}
            </p>
          </div>
          <nav aria-label="Product">
            <p className="mb-4 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">{tr("Product")}</p>
            <ul className="space-y-2.5 text-sm">
              {[[msg("Features"), "#product"], [msg("Live examples"), "#examples"], [msg("Compliance"), "#compliance"], [msg("Pricing"), "#pricing"], [msg("Contract templates"), "/modeles-de-contrats"], [msg("Developers"), "/developers"], [msg("Verify a document"), "/verify"], [msg("Documentation"), "/docs"], [msg("Blog"), "/blog"], [msg("Create account"), "/welcome"]].map(([l, h]) => (
                <li key={l}><a className="text-muted-foreground transition-colors hover:text-foreground" href={h}>{tr(l)}</a></li>
              ))}
            </ul>
          </nav>
          <nav aria-label="Contact">
            <p className="mb-4 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">{tr("Contact")}</p>
            <ul className="space-y-2.5 text-sm">
              {[[msg("Support"), "support@docurama.eu"], [msg("Sales and enterprise"), "sales@docurama.eu"], [msg("Billing"), "billing@docurama.eu"], [msg("Privacy and DPO"), "privacy@docurama.eu"], [msg("Legal"), "legal@docurama.eu"], [msg("Security disclosure"), "security@docurama.eu"], [msg("Abuse report"), "abuse@docurama.eu"], [msg("Postmaster"), "postmaster@docurama.eu"]].map(([l, m]) => (
                <li key={m}><a className="text-muted-foreground transition-colors hover:text-foreground" href={`mailto:${m}`}>{tr(l)}</a></li>
              ))}
            </ul>
          </nav>
          <nav aria-label="Legal and trust">
            <p className="mb-4 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">{tr("Legal and trust")}</p>
            <ul className="space-y-2.5 text-sm">
              <li><a className="text-muted-foreground transition-colors hover:text-foreground" href="/terms">{tr("Terms of Service")}</a></li>
              <li><a className="text-muted-foreground transition-colors hover:text-foreground" href="/privacy">{tr("Privacy Policy")}</a></li>
              <li><a className="text-muted-foreground transition-colors hover:text-foreground" href="mailto:legal@docurama.eu">{tr("Data Processing Agreement (on request)")}</a></li>
              <li><a className="text-muted-foreground transition-colors hover:text-foreground" href="/privacy">{tr("Subprocessor list (Privacy Policy, §5)")}</a></li>
              <li><a className="text-muted-foreground transition-colors hover:text-foreground" href="/modeles-de-contrats">{tr("French legal templates")}</a></li>
              <li><a className="text-muted-foreground transition-colors hover:text-foreground" href="/security">{tr("Security policy")}</a></li>
              <li><a className="text-muted-foreground transition-colors hover:text-foreground" href="/status">{tr("Platform status")}</a></li>
              <li><a className="text-muted-foreground transition-colors hover:text-foreground" href="/.well-known/security.txt">security.txt</a></li>
            </ul>
          </nav>
        </div>
        <div className="border-t">
          <p className="mx-auto max-w-6xl px-4 py-5 text-[11px] leading-relaxed text-muted-foreground sm:px-6">
            © 2026 {BRAND_LEGAL_NAME}, {BRAND_ADDRESS}. {tr("All transactional mail is sent from notifications@docurama.eu. Docurama implements GDPR-, eIDAS- and 21 CFR Part 11-aligned workflows; it is not an accredited Qualified Trust Service Provider. For QES, pair Docurama with an EU QTSP.")}
          </p>
        </div>
      </footer>

      <CookieNotice />
      <ScrollTop />
    </div>
  );
}

// ─── Pricing card ─────────────────────────────────────────────────────────────
//
// Deliberately no "most popular" highlight (cycle 10): instead of steering
// buyers to a badge, each card shows what the plan helps them achieve —
// outcome bullets plus a "best for" line — so customers self-select.

type Promo = { code: string; label: string; freeMonths: number; cardRequired: boolean; plans: string[] | "ALL"; planNames: string };

function PricingCard({ code, term, promo = null }: { code: string; term: BillingTerm; promo?: Promo | null }) {
  const { tr, trPlural } = useI18n();
  const promoHere = promo && (promo.plans === "ALL" || promo.plans.includes(code)) ? promo : null;
  const p = PLAN_CATALOG[code as keyof typeof PLAN_CATALOG];
  if (!p) return null;
  if (p.custom) return <CustomPricingCard code={code} />;
  const monthly = effectiveMonthlyEur(p, term);
  const total = termTotalEur(p, term);
  const savings = termSavingsEur(p, term);
  const discounted = term.discountPct > 0;

  return (
    <div className="flex flex-col rounded-xl border bg-card p-6">
      {/* Fixed-height header keeps feature lists aligned across columns */}
      <div className="min-h-[128px]">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{p.name}</h3>
        <p className="mt-2 flex flex-wrap items-baseline gap-1.5">
          {discounted && (
            <span className="text-sm text-muted-foreground line-through" aria-hidden>€{p.monthlyEur.toFixed(2)}</span>
          )}
          <span className="text-3xl font-semibold tracking-tight">
            €{monthly.toFixed(2).replace(/\.00$/, "")}
          </span>
          <span className="text-sm text-muted-foreground">{tr("/mo")}</span>
        </p>
        <p className="mt-1 text-xs font-medium text-muted-foreground">
          {discounted
            ? tr("€{total} billed for {months} months · save €{savings}", { total: total.toFixed(2), months: term.months, savings: savings.toFixed(2) })
            : tr("Billed monthly · no engagement")}
        </p>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{tr(p.bestFor)}</p>
      </div>

      <ul className="mt-5 flex-1 space-y-2.5">
        {p.features.map((f) => (
          <li key={f} className="flex items-start gap-2 text-xs leading-relaxed">
            <span className="mt-[5px] h-1 w-1 shrink-0 rounded-full bg-primary" aria-hidden />
            {tr(f)}
          </li>
        ))}
      </ul>

      {/* What this plan helps you achieve — replaces the "most popular" badge */}
      <div className="mt-5 rounded-lg bg-muted/60 p-3.5">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {tr("With {plan} you'll", { plan: p.name })}
        </p>
        <ul className="mt-2 space-y-1.5">
          {p.outcomes.map((o) => (
            <li key={o} className="flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
              <BadgeCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
              {tr(o)}
            </li>
          ))}
        </ul>
      </div>

      <Button className="mt-5 w-full" variant="outline" asChild>
        <Link href={`/welcome?plan=${p.code}${promoHere ? `&code=${encodeURIComponent(promoHere.code)}` : ""}`}>
          {promoHere ? trPlural(promoHere.freeMonths, "Start with {count} month on us", "Start with {count} months on us") : planHasFreeTrial(p.code) ? tr("Start free trial") : tr("Get {plan}", { plan: p.name })}
        </Link>
      </Button>
    </div>
  );
}

// Sales-negotiated plan: no list price, seat count or envelope number is
// published — everything is sized per contract.
function CustomPricingCard({ code }: { code: string }) {
  const { tr } = useI18n();
  const p = PLAN_CATALOG[code as keyof typeof PLAN_CATALOG];
  return (
    <div className="flex flex-col rounded-xl border bg-card p-6">
      <div className="min-h-[128px]">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{p.name}</h3>
        <p className="mt-2 text-3xl font-semibold tracking-tight">{tr("Custom")}</p>
        <p className="mt-1 text-xs font-medium text-muted-foreground">{tr("Seats, envelopes, storage and price set per contract")}</p>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{tr(p.bestFor)}</p>
      </div>

      <ul className="mt-5 flex-1 space-y-2.5">
        {p.features.map((f) => (
          <li key={f} className="flex items-start gap-2 text-xs leading-relaxed">
            <span className="mt-[5px] h-1 w-1 shrink-0 rounded-full bg-primary" aria-hidden />
            {tr(f)}
          </li>
        ))}
      </ul>

      <div className="mt-5 rounded-lg bg-muted/60 p-3.5">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {tr("With {plan} you'll", { plan: p.name })}
        </p>
        <ul className="mt-2 space-y-1.5">
          {p.outcomes.map((o) => (
            <li key={o} className="flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
              <BadgeCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
              {tr(o)}
            </li>
          ))}
        </ul>
      </div>

      <Button className="mt-5 w-full" variant="outline" asChild>
        <Link href="/enterprise">Talk to sales</Link>
      </Button>
    </div>
  );
}
