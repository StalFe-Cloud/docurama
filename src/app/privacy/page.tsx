import type { Metadata } from "next";
import Link from "next/link";
import { BrandLogo, BRAND_LEGAL_NAME, BRAND_REGISTRATION, BRAND_ADDRESS } from "@/components/brand/logo";
import { MarketingHomeLink } from "@/components/brand/home-link";

export const metadata: Metadata = {
  title: "Privacy Policy · Docurama",
  description:
    "How Docurama processes personal data: account data, documents and signing evidence, retention, EU data residency, subprocessors and your GDPR rights.",
  alternates: { canonical: "/privacy" },
};

const UPDATED = "16 December 2026";

export default function PrivacyPage() {
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="border-b">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4 sm:px-6">
          <MarketingHomeLink>
            <BrandLogo size="sm" />
          </MarketingHomeLink>
          <nav className="flex items-center gap-4 text-sm">
            <Link className="text-muted-foreground transition-colors hover:text-foreground" href="/terms">Terms</Link>
            <Link className="text-muted-foreground transition-colors hover:text-foreground" href="/security">Security</Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
        <h1 className="text-3xl font-semibold tracking-tight">Privacy Policy</h1>
        <p className="mt-2 text-sm text-muted-foreground">Last updated {UPDATED} · {BRAND_LEGAL_NAME}, {BRAND_ADDRESS}</p>

        <div className="mt-10 space-y-10 text-[15px] leading-relaxed text-foreground/90">
          <section>
            <h2 className="text-lg font-semibold tracking-tight">1. Who is responsible</h2>
            <p className="mt-3">
              {BRAND_LEGAL_NAME} ({BRAND_REGISTRATION}; {`"`}Docurama{`"`}, {`"`}we{`"`}), {BRAND_ADDRESS}, is the
              data controller for the Docurama electronic signature platform. You can reach our Data
              Protection Officer at <a className="underline underline-offset-2" href="mailto:privacy@docurama.eu">privacy@docurama.eu</a>.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold tracking-tight">2. What we process and why</h2>
            <div className="mt-3 space-y-4">
              <div>
                <p className="font-medium">Account data</p>
                <p className="mt-1 text-muted-foreground">
                  Name, work email, a salted hash of your password, two-factor authentication state
                  (authenticator secrets are encrypted at rest; one-time recovery codes are stored as
                  SHA-256 hashes), session records with IP address and browser signature, and onboarding
                  progress. Basis: performance of the contract (GDPR Art. 6(1)(b)) and security of our
                  systems (Art. 6(1)(f)).
                </p>
              </div>
              <div>
                <p className="font-medium">Organization profile</p>
                <p className="mt-1 text-muted-foreground">
                  Organization name, industry and company size when you choose to provide them, plus
                  billing contact email. Basis: contract performance (Art. 6(1)(b)).
                </p>
              </div>
              <div>
                <p className="font-medium">Documents and signing evidence</p>
                <p className="mt-1 text-muted-foreground">
                  Documents you upload or generate, envelope metadata, recipient names and email
                  addresses, signing events (sent, viewed, signed, declined), cryptographic digests and
                  timestamps. We process this to provide the signing service you subscribed to
                  (Art. 6(1)(b)) and to maintain tamper-evident audit trails that protect the integrity
                  of signed documents (Art. 6(1)(f)).
                </p>
                <p className="mt-2 text-muted-foreground">
                  Around a document, only if people use these features: a mobile number the sender
                  enters for a signer (used only for SMS codes and one SMS reminder), questions a
                  signer asks the sender and the answers (kept with the document's evidence), and team
                  notes that workspace members write (visible to that workspace only, never to signers
                  or to us). All of it is deleted when the document's record is anonymised.
                </p>
              </div>
              <div>
                <p className="font-medium">Audit and security records</p>
                <p className="mt-1 text-muted-foreground">
                  Every significant action writes an audit event (actor, action, resource, time, IP).
                  Security events record sign-in attempts and blocked actions. Basis: legitimate
                  interest in security, fraud prevention and legal defence (Art. 6(1)(f)), and legal
                  obligations where applicable.
                </p>
              </div>
              <div>
                <p className="font-medium">Transactional email records</p>
                <p className="mt-1 text-muted-foreground">
                  A ledger of system emails (verification, invitations, signing links, reminders)
                  kept as proof of dispatch: recipient address, subject and delivery status. The
                  message content, which can include signing links, is cleared 90 days after sending.
                  Basis: contract performance (Art. 6(1)(b)).
                </p>
              </div>
              <div>
                <p className="font-medium">Consent records</p>
                <p className="mt-1 text-muted-foreground">
                  When you accept the Terms and this Policy at signup, we store a timestamped consent
                  record (GDPR Art. 7 requires us to be able to demonstrate consent).
                </p>
              </div>
            </div>
          </section>

          <section>
            <h2 className="text-lg font-semibold tracking-tight">3. Where your data lives</h2>
            <p className="mt-3">
              Customer data is processed and stored on infrastructure in the European Union. We do not
              transfer documents or signing evidence outside the EU, and we do not use analytics or
              advertising trackers on the platform.
            </p>
            <p className="mt-3">
              <span className="font-medium text-foreground">Who at Docurama can see your documents.</span>{" "}
              Nobody, in the normal course of the service. Our platform administration console shows
              a document&apos;s verification code, workspace, status, dates and the number of
              signers; it never shows the document, its title, or the names and email addresses of
              the people involved. A workspace&apos;s own members see its documents according to
              their role. Server access by our operators is limited to maintenance and security, is
              logged, and is never used to read customer documents.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold tracking-tight">4. Cookies and local storage</h2>
            <p className="mt-3">
              Docurama uses only essential and functional storage. The session cookie
              (<code className="rounded bg-muted px-1.5 py-0.5 text-xs">docurama_session</code>) keeps
              you signed in (HttpOnly, Secure on HTTPS). A language preference cookie
              (<code className="rounded bg-muted px-1.5 py-0.5 text-xs">NEXT_LOCALE</code>) and a
              sidebar-state cookie remember your UI choices. The browser app stores the session token
              and UI preferences in local storage. There are no advertising, analytics or third-party
              tracking cookies, so no tracking consent is required.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold tracking-tight">5. Subprocessors</h2>
            <p className="mt-3">
              Docurama runs on servers we manage ourselves in the EU. We use these subprocessors:
            </p>
            <ul className="mt-3 list-disc space-y-1 pl-5">
              <li>Contabo GmbH (EU data centre): server hosting for the application, its database and stored documents.</li>
              <li>Hostinger (EU): outgoing and incoming email for docurama.eu.</li>
              <li>Cloudflare: DNS, network protection and bot checks (Turnstile) on public forms; it processes IP addresses and request metadata.</li>
              <li>Stripe: subscription payments and invoicing for paid plans; it processes billing contact and payment data. Document content is never sent to Stripe.</li>
              <li>Sigstore Rekor (public transparency log) and an RFC 3161 timestamp authority: they receive cryptographic fingerprints of sealed records, not document content.</li>
            </ul>
            <p className="mt-3">
              Text messages (SMS codes and reminders) go through the SMS provider account a workspace
              connects itself (Twilio or Vonage). That provider works for the workspace, under its own
              contract; we do not send SMS through an account of ours.
            </p>
            <p className="mt-3">
              We will update this section and notify affected workspace owners before adding a
              subprocessor that receives personal data.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold tracking-tight">6. Retention</h2>
            <p className="mt-3">
              Docurama delivers signed documents to the people who signed them rather than keeping
              them. Each document has two kinds of data, kept for different periods. The workspace
              that sends a document chooses the periods within the limits below, in Settings, Data
              &amp; retention; the defaults are shown.
            </p>
            <ul className="mt-3 list-disc space-y-1.5 pl-5">
              <li>
                <span className="font-medium text-foreground">Files</span> (the uploaded document, its page
                previews, the signed document, the signature certificate and drawn signatures): deleted
                7 days after the document is signed by everyone (from 1 day up to 90 days, 1 year or
                10 years depending on the plan; the Enterprise plan can keep them until deleted), and 7
                days after a document is declined, voided or expires (1 to 30 days). Every party receives
                the signed document and its certificate by email when signing completes. Uploads never
                sent for signature are deleted after 24 hours.
              </li>
              <li>
                <span className="font-medium text-foreground">Evidence record</span> (title, parties, audit
                trail with times and IP addresses, entered values, seal): kept 10 years after signing (5
                or 10 years), or 1 year for a document that was not signed (1 to 5 years), then
                anonymised. Anonymisation removes names, email addresses, IP addresses, entered values and
                the title; the verification code, dates, fingerprints and the seal remain, so a signed
                document stays verifiable.
              </li>
              <li>Documents awaiting signature expire at their signing deadline, 30 days after sending by default (1 to 120 days).</li>
              <li>One-time signing codes are deleted 30 days after the document is completed or ends.</li>
              <li>Message content in the email ledger is cleared 90 days after sending.</li>
              <li>A legal hold placed by a workspace or by us pauses deletion and anonymisation within its scope.</li>
              <li>Deleted data leaves our backups within 30 days.</li>
            </ul>
            <p className="mt-3">
              Documents and evidence records are also deleted when a workspace is deleted or a document
              is erased on request, except where a legal hold applies. Sessions expire after 7 days.
              Email verification tokens expire after 24 hours. Account data is deleted when the
              account is closed, subject to the same legal-hold exceptions and invoicing retention
              duties under French commercial law.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold tracking-tight">7. Your rights</h2>
            <p className="mt-3">
              You may request access, rectification, erasure, restriction or portability of your
              personal data, and object to processing based on legitimate interest. Write to{" "}
              <a className="underline underline-offset-2" href="mailto:privacy@docurama.eu">privacy@docurama.eu</a>{" "}
              or use the DSAR tooling available to workspace administrators. You may also lodge a
              complaint with the CNIL (cnil.fr), the French supervisory authority.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold tracking-tight">8. Security measures</h2>
            <p className="mt-3">
              Passwords are salted and hashed; authenticator (TOTP) secrets are encrypted at rest and
              recovery codes are stored as SHA-256 hashes; API keys are stored hashed and shown once. Traffic is served over TLS with
              strict transport security. Every mutation is recorded in a tamper-evident audit chain.
              See the <Link className="underline underline-offset-2" href="/security">security page</Link> for details.
            </p>
          </section>

          <section>
            <h2 className="text-lg font-semibold tracking-tight">9. Changes</h2>
            <p className="mt-3">
              If we change this policy we will update the date above and notify workspace owners by
              email for material changes before they take effect.
            </p>
          </section>
        </div>
      </main>
    </div>
  );
}
