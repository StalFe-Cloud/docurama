/**
 * Replace demonstration compliance registers with the service's real ones.
 *
 *   bun scripts/compliance-baseline.ts            # dry run: prints what would change
 *   bun scripts/compliance-baseline.ts --apply    # applies it in one transaction
 *
 * Back up the database first (scripts/backup.sh, or the pre-deploy copy).
 *
 * Why: databases created from prisma/seed.ts carry invented registers
 * (subprocessors such as "EU Cloud Host B.V.", incidents, change requests,
 * restore drills, access reviews, risks, SOC 2 controls owned by fictional
 * people). In production they read as compliance records, which they are not.
 *
 * What it does, idempotently:
 *   - Subprocessors and vendors: replaced by the list in /privacy §5 and the
 *     compliance library, plus every timestamp authority actually used to seal.
 *   - Controls: replaced by controls the code implements, with honest status.
 *   - Incidents, change requests, restore drills, access reviews, risks:
 *     rows written by the seed (matched by their exact seed titles or people)
 *     are deleted; anything an operator recorded is kept.
 *   - Consents and legal holds: only seed and test rows (reserved example
 *     domains, seed people) are deleted. Real signup consents are never touched.
 *   - Retention policies: seed rows outside the "lifecycle:" scopes are deleted;
 *     the lifecycle policies (src/lib/lifecycle.ts) are kept.
 *   - Real records are added once (matched by title, so re-runs add nothing):
 *     the risks, changes and incident that exist today, and a pending access
 *     review listing the platform admin accounts for the owner to sign off.
 * Then run scripts/sync-compliance-library.ts to refresh the policy documents.
 */
import { db } from "../src/lib/db";
import { COMPLIANCE_OWNER, riskScore } from "../src/lib/compliance-registers";

const APPLY = process.argv.includes("--apply");

const SEED_PEOPLE = ["E. Marchetti", "J. Weber", "A. Fischer", "H. Schulz", "Platform Team", "Growth Team", "Finance"];

// Access-review scopes written by the demo seed (some under a real reviewer's address).
const SEED_REVIEW_SCOPES = ["Platform admin & prod access (4 identities)", "Northwind workspace admin roles", "Helios workspace — segregation of duties"];
// Consents of demonstration and test sign-ups: reserved example domains (RFC 2606), never real people.
const TEST_CONSENT = { OR: [{ subjectEmail: { endsWith: ".example" } }, { subjectEmail: { endsWith: "@example.com" } }, { subjectEmail: { endsWith: "@example.org" } }, { subjectEmail: { endsWith: "@example.net" } }] };

const SUBPROCESSORS = [
  { name: "Contabo GmbH", purpose: "Hosting of the application, its database and stored documents", location: "EU data centre", dpaSigned: true, transferMechanism: "EU only" },
  { name: "Hostinger", purpose: "Outgoing and incoming email for docurama.eu", location: "EU", dpaSigned: true, transferMechanism: "EU only" },
  { name: "Cloudflare, Inc.", purpose: "DNS, network protection and Turnstile bot checks (IP addresses, request metadata)", location: "Global network", dpaSigned: true, transferMechanism: "EU-US Data Privacy Framework, SCC" },
  { name: "Stripe", purpose: "Subscription payments and invoices (billing contact, payment data; never document content)", location: "Ireland and US", dpaSigned: true, transferMechanism: "EU-US Data Privacy Framework, SCC" },
  { name: "Sigstore Rekor", purpose: "Public transparency log of seal fingerprints (no personal data, no content)", location: "Global", dpaSigned: false, transferMechanism: "No personal data" },
];

const CONTROLS: { ref: string; title: string; framework: string; category: string; status: "IMPLEMENTED" | "PARTIAL" | "PLANNED" }[] = [
  { ref: "GDPR-25", title: "Privacy by design: admin console shows envelope metadata only", framework: "GDPR", category: "Privacy", status: "IMPLEMENTED" },
  { ref: "GDPR-5.1.e", title: "Storage limitation: files deleted after signing, evidence anonymised at term", framework: "GDPR", category: "Privacy", status: "IMPLEMENTED" },
  { ref: "GDPR-15", title: "Data subject access and portability export (JSON)", framework: "GDPR", category: "Privacy", status: "IMPLEMENTED" },
  { ref: "GDPR-30", title: "Record of processing activities", framework: "GDPR", category: "Privacy", status: "IMPLEMENTED" },
  { ref: "GDPR-33", title: "Breach notification to the CNIL within 72 hours", framework: "GDPR", category: "Incident", status: "IMPLEMENTED" },
  { ref: "GDPR-28", title: "Subprocessor list and data processing terms", framework: "GDPR", category: "Vendor", status: "IMPLEMENTED" },
  { ref: "ISO-27001-A.8.24", title: "Sealing keys encrypted at rest (AES-256-GCM, operator key outside the database)", framework: "ISO 27001", category: "Cryptography", status: "IMPLEMENTED" },
  { ref: "ISO-27001-A.8.5", title: "Authentication: 10-character passwords, TOTP, sign-in rate limiting", framework: "ISO 27001", category: "Access", status: "IMPLEMENTED" },
  { ref: "ISO-27001-A.8.15", title: "Audit log of administrative actions", framework: "ISO 27001", category: "Logging", status: "IMPLEMENTED" },
  { ref: "ISO-27001-A.8.13", title: "Backups: nightly verified copy kept 14 days, nothing kept past 30 days; no off-site copy yet", framework: "ISO 27001", category: "Availability", status: "PARTIAL" },
  { ref: "ISO-27001-A.5.18", title: "Quarterly review of platform admin accounts", framework: "ISO 27001", category: "Access", status: "PLANNED" },
  { ref: "eIDAS-Art26", title: "Seal, RFC 3161 timestamp and PAdES up to B-LTA", framework: "eIDAS", category: "Signature", status: "IMPLEMENTED" },
];

const REAL_RISKS = [
  { title: "No off-site copy of backups", category: "Availability", likelihood: "LOW", impact: "CRITICAL",
    mitigation: "Nightly verified database and file copies on the same server, kept 14 days (nothing past 30). An encrypted off-site copy is not in place yet." },
  { title: "Backups stored unencrypted", category: "Confidentiality", likelihood: "LOW", impact: "HIGH",
    mitigation: "Kept in a root-only directory on the application server. Encryption to come with the off-site copy." },
  { title: "Single server, no failover", category: "Availability", likelihood: "MEDIUM", impact: "HIGH",
    mitigation: "Health-gated deploys that roll back on failure, a database copy before each deploy, nightly backups and a tested restore." },
  { title: "Single operator (key-person dependency)", category: "Operations", likelihood: "MEDIUM", impact: "HIGH",
    mitigation: "Deploy, backup and restore are scripted and documented in the repository." },
];

const REAL_CHANGES = [
  { title: "Go-live release line made the main line of all three repositories", decisionAt: "2026-12-15",
    description: "main and quality now carry the release that runs on both sites; the former mains are kept in archive/* branches." },
  { title: "Coupons up to 12 months; admin console shows envelope metadata only; compliance records corrected", decisionAt: "2026-12-16",
    description: "Release 09444de. Platform staff no longer see envelope titles, signer names or emails. Demonstration compliance data removed." },
  { title: "Backup retention: nothing kept past 30 days", decisionAt: "2026-12-16",
    description: "The nightly backup job now also removes pre-deploy database copies older than 30 days, as /privacy states." },
];

const REAL_INCIDENTS = [
  { title: "Email relay credential exposed in an operator tool transcript", severity: "MEDIUM", detectedAt: "2026-12-16",
    description: "A read-only diagnostic printed the SMTP connection string, including the password of the notifications mailbox, into an operator's AI-assistant session (stored on the operator's machine and processed by the assistant's provider). It was not posted or sent anywhere else, and there is no sign of misuse. No personal data was involved, so no notification under GDPR Art. 33. Action: change the mailbox password at Hostinger and update SMTP_URL on the server, then mark this resolved." },
];

async function main() {
  const owner = COMPLIANCE_OWNER;
  const tsaHosts = (await db.envelope.findMany({ where: { sealTimestampTsa: { not: null } }, distinct: ["sealTimestampTsa"], select: { sealTimestampTsa: true } }))
    .map((e) => { try { return new URL(e.sealTimestampTsa!).host; } catch { return e.sealTimestampTsa!; } });
  const tsaRows = [...new Set(tsaHosts)].map((host) => ({
    name: `Timestamp authority (${host})`, purpose: "RFC 3161 timestamps over seal fingerprints (no personal data, no content)",
    location: "Per authority", dpaSigned: false, transferMechanism: "No personal data",
  }));
  const subprocessors = [...SUBPROCESSORS, ...tsaRows];

  const seedPeople = { in: SEED_PEOPLE };
  const plan = {
    subprocessorsBefore: await db.subprocessor.count(),
    vendorsBefore: await db.vendor.count(),
    controlsBefore: await db.control.count(),
    incidents: await db.incident.count({ where: { assignee: seedPeople } }),
    changes: await db.change.count({ where: { OR: [{ requestedBy: seedPeople }, { decidedBy: seedPeople }] } }),
    restoreDrills: await db.restoreDrill.count({ where: { scope: { in: ["Primary database (eu-west-1a)", "Envelope storage bucket", "Signing HSM keys (offline backup)", "Cross-region failover"] } } }),
    accessReviews: await db.accessReview.count({ where: { OR: [{ reviewer: seedPeople }, { scope: { in: SEED_REVIEW_SCOPES } }] } }),
    risks: await db.risk.count({ where: { owner: seedPeople } }),
    consents: await db.consent.count({ where: TEST_CONSENT }),
    legalHolds: await db.legalHold.count({ where: { issuedBy: seedPeople } }),
    retentionPolicies: await db.retentionPolicy.count({ where: { NOT: { scope: { startsWith: "lifecycle:" } }, name: { in: ["Envelope records", "Unsigned drafts", "Audit trail exports", "Recruiting documents", "Marketing consents"] } } }),
  };
  const admins = await db.user.findMany({ where: { role: "PLATFORM_ADMIN" }, select: { status: true, totpEnabled: true } });
  const activeAdmins = admins.filter((a) => a.status === "ACTIVE");
  const reviewScope = `Platform admin accounts: ${activeAdmins.length} active (${activeAdmins.filter((a) => a.totpEnabled).length} with TOTP), ${admins.length - activeAdmins.length} not active. Confirm each is still needed.`;
  const reviewFindings = activeAdmins.filter((a) => !a.totpEnabled).length;
  const missing = {
    risks: [] as typeof REAL_RISKS, changes: [] as typeof REAL_CHANGES, incidents: [] as typeof REAL_INCIDENTS,
    review: !(await db.accessReview.findFirst({ where: { quarter: "2026-Q4", reviewer: owner } })),
  };
  for (const r of REAL_RISKS) if (!(await db.risk.findFirst({ where: { title: r.title } }))) missing.risks.push(r);
  for (const c of REAL_CHANGES) if (!(await db.change.findFirst({ where: { title: c.title } }))) missing.changes.push(c);
  for (const i of REAL_INCIDENTS) if (!(await db.incident.findFirst({ where: { title: i.title } }))) missing.incidents.push(i);

  console.log(APPLY ? "Applying compliance baseline:" : "Dry run (add --apply to change the database):");
  console.log(`  subprocessors: ${plan.subprocessorsBefore} -> ${subprocessors.length} (${subprocessors.map((s) => s.name).join("; ")})`);
  console.log(`  vendors:       ${plan.vendorsBefore} -> ${subprocessors.length}`);
  console.log(`  controls:      ${plan.controlsBefore} -> ${CONTROLS.length}`);
  for (const k of ["incidents", "changes", "restoreDrills", "accessReviews", "risks", "consents", "legalHolds", "retentionPolicies"] as const) {
    console.log(`  delete demo ${k}: ${plan[k]}`);
  }
  console.log(`  add real risks: ${missing.risks.length}, changes: ${missing.changes.length}, incidents: ${missing.incidents.length}, access review: ${missing.review ? 1 : 0}`);
  console.log(`  access review: ${reviewScope} Findings (no TOTP): ${reviewFindings}`);
  if (!APPLY) return;

  await db.$transaction(async (tx) => {
    await tx.subprocessor.deleteMany();
    await tx.subprocessor.createMany({ data: subprocessors });
    await tx.vendor.deleteMany();
    await tx.vendor.createMany({ data: subprocessors.map((s) => ({
      name: s.name, service: s.purpose, dpdSigned: s.dpaSigned, status: "APPROVED",
      riskLevel: s.name.startsWith("Contabo") ? "HIGH" : s.transferMechanism === "No personal data" ? "LOW" : "MEDIUM",
    })) });
    await tx.control.deleteMany();
    await tx.control.createMany({ data: CONTROLS.map((c) => ({ ...c, owner, evidenceCount: 0, lastReviewedAt: new Date() })) });
    await tx.incident.deleteMany({ where: { assignee: seedPeople } });
    await tx.change.deleteMany({ where: { OR: [{ requestedBy: seedPeople }, { decidedBy: seedPeople }] } });
    await tx.restoreDrill.deleteMany({ where: { scope: { in: ["Primary database (eu-west-1a)", "Envelope storage bucket", "Signing HSM keys (offline backup)", "Cross-region failover"] } } });
    await tx.accessReview.deleteMany({ where: { OR: [{ reviewer: seedPeople }, { scope: { in: SEED_REVIEW_SCOPES } }] } });
    await tx.risk.deleteMany({ where: { owner: seedPeople } });
    await tx.consent.deleteMany({ where: TEST_CONSENT });
    await tx.legalHold.deleteMany({ where: { issuedBy: seedPeople } });
    await tx.retentionPolicy.deleteMany({ where: { NOT: { scope: { startsWith: "lifecycle:" } }, name: { in: ["Envelope records", "Unsigned drafts", "Audit trail exports", "Recruiting documents", "Marketing consents"] } } });
    for (const r of missing.risks) await tx.risk.create({ data: { ...r, score: riskScore(r.likelihood, r.impact), status: "OPEN", owner } });
    for (const c of missing.changes) await tx.change.create({ data: { title: c.title, description: c.description, type: "STANDARD", status: "IMPLEMENTED", requestedBy: owner, decidedBy: owner, decisionAt: new Date(c.decisionAt) } });
    for (const i of missing.incidents) await tx.incident.create({ data: { title: i.title, severity: i.severity, status: "OPEN", description: i.description, assignee: owner, detectedAt: new Date(i.detectedAt) } });
    if (missing.review) await tx.accessReview.create({ data: { quarter: "2026-Q4", reviewer: owner, scope: reviewScope, status: "PENDING", findings: reviewFindings } });
    await tx.auditEvent.create({ data: {
      actor: "Docurama", actorRole: "SYSTEM", action: "compliance.baseline", resource: "compliance:registers", ip: "system", severity: "INFO",
      detail: `Demonstration registers replaced: ${subprocessors.length} subprocessors, ${CONTROLS.length} controls; demo incidents ${plan.incidents}, changes ${plan.changes}, drills ${plan.restoreDrills}, reviews ${plan.accessReviews}, risks ${plan.risks}, consents ${plan.consents}, holds ${plan.legalHolds}, policies ${plan.retentionPolicies} removed`,
    } });
  });
  console.log("Done. Now run: bun scripts/sync-compliance-library.ts");
}

main()
  .catch((err) => { console.error("Compliance baseline failed:", err); process.exit(1); })
  .finally(async () => { await db.$disconnect(); });
