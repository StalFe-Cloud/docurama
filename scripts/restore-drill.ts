/**
 * Check a restored backup copy and record the result as a restore drill.
 *
 *   bun scripts/restore-drill.ts <restored.db> --files <n> --seconds <s> [--record]
 *
 * <restored.db> is a database decompressed from backups/db-*.db.gz into a
 * scratch path (never over the live one). --files is the number of entries the
 * matching storage archive lists, --seconds the time the restore took. The copy
 * passes when SQLite's integrity check is "ok" and the core tables hold as many
 * rows as the live database (a few more live rows since the backup is normal,
 * fewer is not). With --record the outcome is written to the Restore drills
 * register; without it nothing is written.
 *
 * No application instance is started on the copy: a second instance would run
 * the worker and could email real signers.
 */
import { Database } from "bun:sqlite";
import { basename } from "node:path";
import { db } from "../src/lib/db";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const opt = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
if (!file) { console.error("usage: bun scripts/restore-drill.ts <restored.db> --files <n> --seconds <s> [--record]"); process.exit(2); }
const files = Number(opt("files") ?? "NaN");
const seconds = Number(opt("seconds") ?? "NaN");

const TABLES = ["Tenant", "User", "Envelope", "Recipient", "AuditEvent", "ComplianceDocument"];

async function main() {
  const copy = new Database(file!, { readonly: true });
  const integrity = (copy.query("PRAGMA integrity_check").get() as Record<string, string>)["integrity_check"];
  const rows: string[] = [];
  let short = 0;
  for (const t of TABLES) {
    const restored = (copy.query(`SELECT count(*) AS n FROM "${t}"`).get() as { n: number }).n;
    const live = Number((await db.$queryRawUnsafe<{ n: bigint | number }[]>(`SELECT count(*) AS n FROM "${t}"`))[0].n);
    if (restored > live || live - restored > Math.max(5, Math.ceil(live * 0.05))) short++;
    rows.push(`${t} ${restored}/${live}`);
  }
  copy.close();
  const result = integrity === "ok" && short === 0 && Number.isFinite(files) ? "PASS" : integrity === "ok" ? "PARTIAL" : "FAIL";
  const notes = `Restored ${basename(file!)} to a scratch copy (no instance started). Integrity check: ${integrity}. ` +
    `Rows restored/live: ${rows.join(", ")}. Storage archive lists ${Number.isFinite(files) ? files : "?"} entries. Backups are on the same server, unencrypted.`;
  console.log(`${result}: ${notes}`);
  if (args.includes("--record")) {
    await db.restoreDrill.create({ data: {
      scope: "Database and stored files from the nightly backup",
      rtoTarget: "4 h for an incident on the server (PCA v4.2.0)",
      rtoActual: Number.isFinite(seconds) ? `${seconds.toFixed(1)} s to restore and check the copy` : null,
      result, notes,
    } });
    console.log("Recorded in the Restore drills register.");
  }
}

main()
  .catch((err) => { console.error("Restore drill failed:", err); process.exit(1); })
  .finally(async () => { await db.$disconnect(); });
