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
 *   - Consents and legal holds: only seed rows (".example" addresses, seed
 *     reasons) are deleted. Real signup consents are never touched.
 *   - Retention policies: seed rows outside the "lifecycle:" scopes are deleted;
 *     the lifecycle policies (src/lib/lifecycle.ts) are kept.
 * Then run scripts/sync-compliance-library.ts to refresh the policy documents.
 */
import { db } from "../src/lib/db";

const APPLY = process.argv.includes("--apply");

const SEED_PEOPLE = ["E. Marchetti", "J. Weber", "A. Fischer", "H. Schulz", "Platform Team", "Growth Team", "Finance"];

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

async function main() {
  const owner = "VOIRIA SAS (direction)";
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
    accessReviews: await db.accessReview.count({ where: { reviewer: seedPeople } }),
    risks: await db.risk.count({ where: { owner: seedPeople } }),
    consents: await db.consent.count({ where: { subjectEmail: { endsWith: ".example" } } }),
    legalHolds: await db.legalHold.count({ where: { issuedBy: seedPeople } }),
    retentionPolicies: await db.retentionPolicy.count({ where: { NOT: { scope: { startsWith: "lifecycle:" } }, name: { in: ["Envelope records", "Unsigned drafts", "Audit trail exports", "Recruiting documents", "Marketing consents"] } } }),
  };
  console.log(APPLY ? "Applying compliance baseline:" : "Dry run (add --apply to change the database):");
  console.log(`  subprocessors: ${plan.subprocessorsBefore} -> ${subprocessors.length} (${subprocessors.map((s) => s.name).join("; ")})`);
  console.log(`  vendors:       ${plan.vendorsBefore} -> ${subprocessors.length}`);
  console.log(`  controls:      ${plan.controlsBefore} -> ${CONTROLS.length}`);
  for (const k of ["incidents", "changes", "restoreDrills", "accessReviews", "risks", "consents", "legalHolds", "retentionPolicies"] as const) {
    console.log(`  delete demo ${k}: ${plan[k]}`);
  }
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
    await tx.accessReview.deleteMany({ where: { reviewer: seedPeople } });
    await tx.risk.deleteMany({ where: { owner: seedPeople } });
    await tx.consent.deleteMany({ where: { subjectEmail: { endsWith: ".example" } } });
    await tx.legalHold.deleteMany({ where: { issuedBy: seedPeople } });
    await tx.retentionPolicy.deleteMany({ where: { NOT: { scope: { startsWith: "lifecycle:" } }, name: { in: ["Envelope records", "Unsigned drafts", "Audit trail exports", "Recruiting documents", "Marketing consents"] } } });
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
