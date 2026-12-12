/// <reference types="bun-types" />

/**
 * Signing order — browser suite (Playwright).
 *
 * The sender builds a custom route in the send dialog: two people sign
 * together, then any one of two directors, then an approver, with a copy
 * recipient. Each person is emailed only when their step starts; someone who
 * opens their link early sees whose turn it is; the director who was not
 * needed is told so; the approver approves (no signature) and that seals it.
 *
 * Run: bun test e2e/browser/routing.test.ts   (needs a server + fresh seed;
 * DATABASE_URL must be the server's database, as run.sh and the CI jobs export it)
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { PrismaClient } from "@prisma/client";
import { clickByName, closeBrowser, goto, launchBrowser, seeText, signIn, withPage } from "./harness";

const SKIP = process.env.E2E_SKIP_BROWSER === "1";

/** Tick a Radix checkbox, retrying until React has attached (the page is server-rendered first). */
async function tick(page: Page, selector: string) {
  const box = page.locator(selector);
  for (let i = 0; i < 40 && (await box.getAttribute("data-state")) !== "checked"; i++) {
    await box.click();
    await page.waitForTimeout(250);
  }
}

async function query<T>(fn: (db: PrismaClient) => Promise<T>): Promise<T> {
  const db = new PrismaClient();
  try { return await fn(db); } finally { await db.$disconnect(); }
}

const pathOf = (link: string) => { const u = new URL(link); return `${u.pathname}${u.search}`; };

/** The visible text of a test id, once it is on screen. */
async function textOf(page: Page, testId: string): Promise<string> {
  const el = page.getByTestId(testId).first();
  await el.waitFor({ state: "visible", timeout: 30_000 });
  return el.innerText();
}

describe("signing order", () => {
  let browser: Browser | null = null;

  beforeAll(async () => {
    if (SKIP) return;
    browser = await launchBrowser();
  }, 90_000);

  afterAll(async () => {
    await closeBrowser(browser);
    browser = null;
  }, 30_000);

  const flow = (name: string, fn: (b: Browser) => Promise<void>, timeout = 300_000) =>
    test(name, async () => {
      if (SKIP) return;
      if (!browser) throw new Error("No Chromium browser — see beforeAll");
      await fn(browser);
    }, timeout);

  flow("a pair, then any one of two directors, then an approver: each emailed in turn, sealed with the route", async (b) => {
    const id = crypto.randomUUID().slice(0, 8);
    const title = `E2E routing ${id}`;
    const people = [
      { name: "Ann Martin", email: `ann.${id}@example.test` },
      { name: "Ben Petit", email: `ben.${id}@example.test` },
      { name: "Dora Director", email: `dora.${id}@example.test` },
      { name: "Dan Director", email: `dan.${id}@example.test` },
      { name: "Rita Review", email: `rita.${id}@example.test`, role: "APPROVER" },
      { name: "Carl Copy", email: `carl.${id}@example.test`, role: "CC" },
    ];
    const invite = (email: string, template = "SIGN_INVITE") =>
      query((db) => db.mailOutbox.findFirst({ where: { toEmail: email, template }, orderBy: { createdAt: "desc" } }));

    await withPage(b, async (page) => {
      await signIn(page);
      await clickByName(page, /Documents/);
      await clickByName(page, /New envelope/);
      await seeText(page, "Send a document for signature");
      await page.locator("#doc-title").fill(title);
      for (let i = 2; i < people.length; i++) await clickByName(page, /^Add recipient$/);
      for (const [i, p] of people.entries()) {
        await page.locator(`#recipient-${i + 1}-name`).fill(p.name);
        await page.locator(`#recipient-${i + 1}-email`).fill(p.email);
        if (p.role) await page.getByTestId(`recipient-${i + 1}-role`).selectOption(p.role);
      }
      // Custom steps start from one after another: 1, 2, 3, 4, 5.
      await page.getByTestId("routing-mode-STEPS").click();
      await page.getByTestId("routing-step-2").selectOption("1"); // Ben signs with Ann
      await page.getByTestId("routing-step-4").selectOption("2"); // Dan with Dora
      await page.getByTestId("step-rule-2-ANY").click();
      expect(await textOf(page, "routing-flow")).toMatch(
        /1\. all of Ann Martin, Ben Petit → 2\. any one of Dora Director, Dan Director → 3\. Rita Review · then 1 copy/,
      );
      await clickByName(page, /Send for signature/);
      await seeText(page, /Sent to 6 recipients/);
    });

    const env = await query((db) => db.envelope.findFirstOrThrow({ where: { title }, include: { recipients: { orderBy: { order: "asc" } } } }));
    expect(env.routing).toBe("STEPS");
    expect(env.stepRules).toBe('{"2":"ANY"}');
    expect(env.recipients.map((r) => `${r.role}:${r.step}:${r.status}`)).toEqual([
      "SIGNER:1:PENDING", "SIGNER:1:PENDING", "SIGNER:2:WAITING", "SIGNER:2:WAITING", "APPROVER:3:WAITING", "CC:0:PENDING",
    ]);
    expect(await invite(people[2].email)).toBeNull();
    const token = (email: string) => env.recipients.find((r) => r.email === email)!.accessToken;

    const signAs = async (page: Page, link: string, next: RegExp | null) => {
      await goto(page, link);
      await seeText(page, /Document for your signature/, 30_000);
      await tick(page, "#consent");
      await clickByName(page, /Sign document/);
      await seeText(page, "Document signed", 30_000);
      if (next) expect(await textOf(page, "next-up")).toMatch(next);
    };

    await withPage(b, async (page) => {
      // Dora opens her link early: not her turn, and she sees where things stand.
      await goto(page, `/sign/${token(people[2].email)}`);
      await seeText(page, "It is not your turn to sign yet", 30_000);
      expect(await textOf(page, "wait-progress")).toMatch(/Step 1 of 3 · waiting on Ann Martin, Ben Petit/);

      await signAs(page, pathOf((await invite(people[0].email))!.linkUrl!), /Ben Petit/);
      await signAs(page, pathOf((await invite(people[1].email))!.linkUrl!), /Dora Director, Dan Director/);

      // Both directors are emailed now; Dan signs, so Dora is not needed.
      expect(await invite(people[2].email)).not.toBeNull();
      await signAs(page, pathOf((await invite(people[3].email))!.linkUrl!), /Rita Review/);
      await goto(page, `/sign/${token(people[2].email)}`);
      await seeText(page, "Nothing more is needed from you", 30_000);
      await seeText(page, /Dan Director completed the step you shared/);
      expect(await invite(people[2].email, "NOT_NEEDED_NOTICE")).not.toBeNull();

      // The approver approves: no signature, and that completes the route.
      const approval = await invite(people[4].email, "APPROVAL_REQUEST");
      expect(approval).not.toBeNull();
      await goto(page, pathOf(approval!.linkUrl!));
      await seeText(page, /Document for your approval/, 30_000);
      expect(await textOf(page, "route-rail")).toContain("Not needed");
      await page.locator("#approve-note").fill("Budget checked");
      await tick(page, "#approve-confirm");
      await clickByName(page, /^Approve$/);
      await seeText(page, "Document approved", 30_000);
      await seeText(page, /Everyone has acted/);
    });

    const done = await query((db) => db.envelope.findUniqueOrThrow({ where: { id: env.id }, include: { recipients: true } }));
    expect(done.status).toBe("COMPLETED");
    expect(done.sealFormat).toBe("docurama-seal/3");
    expect(done.recipients.find((r) => r.email === people[2].email)?.status).toBe("SKIPPED");
    expect(done.recipients.find((r) => r.email === people[4].email)?.status).toBe("APPROVED");

    // The sender's details panel shows the route.
    await withPage(b, async (page) => {
      await signIn(page);
      await clickByName(page, /Documents/);
      await page.getByText(title).first().click();
      expect(await textOf(page, "detail-routing")).toContain("Custom steps");
      expect(await textOf(page, "detail-routing")).toContain("any one of Dora Director, Dan Director");
    });
  });
});
