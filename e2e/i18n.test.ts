/// <reference types="bun-types" />

/**
 * French catalogue checks (src/lib/locale.ts):
 *   - every tr("…"), trPlural(…, "…", "…") and translate(locale, "…") literal
 *     in src has a French entry, so nothing silently stays English;
 *   - every French entry keeps exactly the {placeholders} of its English;
 *   - no entry is empty, and no English text is defined in two area files;
 *   - the dotted-key files messages/en.json and messages/fr.json have the same keys.
 *
 * Run: bun test e2e/i18n.test.ts   (prints the missing lines on failure)
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) files(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

const unescape = (s: string) => s.replace(/\\(["'`\\])/g, "$1").replace(/\\n/g, "\n");
const STR = String.raw`("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\$])*\x60)`;

/** The English source texts passed to the translators. */
export function sourceTexts(): Map<string, string> {
  const found = new Map<string, string>();
  const patterns = [
    new RegExp(String.raw`\btr\(\s*` + STR, "g"),
    new RegExp(String.raw`\bmsg\(\s*` + STR, "g"),
    new RegExp(String.raw`\bT\(\s*` + STR, "g"),
    new RegExp(String.raw`\btranslate\(\s*[\w.]+\s*,\s*` + STR, "g"),
    new RegExp(String.raw`\btrPlural\(\s*(?:[\w.]+\s*,\s*)?[^,()]+,\s*` + STR + String.raw`\s*,\s*` + STR, "g"),
  ];
  for (const file of files(join(ROOT, "src"))) {
    if (file.endsWith(join("lib", "locale.ts")) || file.endsWith(join("lib", "i18n.tsx"))) continue;
    const text = readFileSync(file, "utf8");
    for (const re of patterns) {
      for (const m of text.matchAll(re)) {
        for (const lit of m.slice(1)) {
          if (!lit) continue;
          const value = unescape(lit.slice(1, -1));
          if (!found.has(value)) found.set(value, file.slice(ROOT.length + 1));
        }
      }
    }
  }
  return found;
}

function catalogue() {
  const dir = join(ROOT, "messages", "fr");
  const merged: Record<string, string> = {};
  const dupes: string[] = [];
  for (const name of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const entries = JSON.parse(readFileSync(join(dir, name), "utf8")) as Record<string, string>;
    for (const [k, v] of Object.entries(entries)) {
      if (k in merged) dupes.push(`${name}: ${k}`);
      merged[k] = v;
    }
  }
  return { merged, dupes };
}

const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");

describe("French catalogue", () => {
  const { merged, dupes } = catalogue();

  test("every English text passed to a translator has a French entry", () => {
    const missing = [...sourceTexts()].filter(([text]) => !(text in merged)).map(([text, file]) => `${file}: ${JSON.stringify(text)}`);
    if (missing.length) console.log(`Missing French (${missing.length}):\n${missing.join("\n")}`);
    expect(missing).toEqual([]);
  });

  test("French entries keep the placeholders, are not empty, and are defined once", () => {
    const bad = Object.entries(merged).filter(([en, fr]) => !fr.trim() || vars(en) !== vars(fr)).map(([en, fr]) => `${en} => ${fr}`);
    expect(bad).toEqual([]);
    expect(dupes).toEqual([]);
  });

  test("the dotted-key files have the same keys", () => {
    const keys = (o: Record<string, unknown>, p = ""): string[] => Object.entries(o).flatMap(([k, v]) =>
      v && typeof v === "object" ? keys(v as Record<string, unknown>, `${p}${k}.`) : [`${p}${k}`]);
    const en = keys(JSON.parse(readFileSync(join(ROOT, "messages", "en.json"), "utf8")));
    const fr = keys(JSON.parse(readFileSync(join(ROOT, "messages", "fr.json"), "utf8")));
    expect(fr.sort()).toEqual(en.sort());
  });
});
