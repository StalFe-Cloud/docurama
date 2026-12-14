/// <reference types="bun-types" />

/**
 * Data lifecycle and completion delivery — browser suite (Playwright).
 *
 * A document sent with a "sign by" date shows that date to the signer. Once
 * signed, the signer's link opens a download page with the signed document
 * and the signature certificate as two files, and the date they are deleted.
 * The certificate checks out on /verify, read in the browser. The sender
 * sees the lifecycle in the envelope's details, deletes the files, and the
 * download page then explains the deletion while the code still verifies.
 * Settings > Data & retention saves its rules and places and releases a
 * legal hold.
 *
 * Run: bun test e2e/browser/lifecycle.test.ts   (needs a server + fresh seed;
 * DATABASE_URL must be the server's database, as run.sh and the CI jobs export it)
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { PrismaClient } from "@prisma/client";
import { clickByName, closeBrowser, goto, launchBrowser, seeText, signIn, withPage } from "./harness";

const SKIP = process.env.E2E_SKIP_BROWSER === "1";

/** Tick the consent box, retrying until React has attached (the page is server-rendered first). */
async function tickConsent(page: Page) {
  const consent = page.locator("#consent");
  for (let i = 0; i < 40 && (await consent.getAttribute("data-state")) !== "checked"; i++) {
    await consent.click();
    await page.waitForTimeout(250);
  }
}

async function newestMail(toEmail: string, template: string) {
  const db = new PrismaClient();
  try {
    return await db.mailOutbox.findFirst({ where: { toEmail, template }, orderBy: { createdAt: "desc" } });
  } finally {
    await db.$disconnect();
  }
}

const pathOf = (link: string) => { const u = new URL(link); return `${u.pathname}${u.search}`; };

/** "24 December 2026", as emails and the signing page write dates (Europe/Paris). */
const longDate = (d: Date) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" }).format(d);

describe("data lifecycle and completion delivery", () => {
  let browser: Browser | null = null;

  beforeAll(async () => {
    if (SKIP) return;
    browser = await launchBrowser();
  }, 90_000);

  afterAll(async () => {
    await closeBrowser(browser);
    browser = null;
  }, 30_000);

  const flow = (name: string, fn: (b: Browser) => Promise<void>, timeout = 240_000) =>
    test(name, async () => {
      if (SKIP) return;
      if (!browser) throw new Error("No Chromium browser — see beforeAll");
      await fn(browser);
    }, timeout);

  flow("sign by a date, download two files, check the certificate, delete the files", async (b) => {
    const title = `E2E lifecycle ${crypto.randomUUID()}`;
    const email = `lifecycle.${crypto.randomUUID().slice(0, 8)}@example.test`;
    const signBy = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
    await withPage(b, async (page) => {
      await signIn(page);
      await page.evaluate(async ({ envelopeTitle, signer, day }) => {
        const templates = await (await fetch("/api/workspace/templates")).json();
        const template = templates.rows.find((row: { name: string }) => row.name === "E2E Clause Library");
        if (!template) throw new Error("Missing template fixture");
        const sent = await fetch("/api/workspace/envelopes", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ op: "send", data: { title: envelopeTitle, templateId: template.id, signBy: day, recipients: [{ ...signer, role: "SIGNER" }] } }),
        });
        if (!sent.ok) throw new Error(`Send failed: ${sent.status} ${await sent.text()}`);
      }, { envelopeTitle: title, signer: { name: "Lifecycle Signer", email }, day: signBy });
    });
    const invite = await newestMail(email, "SIGN_INVITE");
    if (!invite?.linkUrl) throw new Error("Invitation mail row missing its link");
    expect(invite.bodyText).toContain(`Please sign by ${longDate(new Date(`${signBy}T12:00:00Z`))}`);
    const token = new URL(invite.linkUrl).pathname.split("/").pop()!;

    let code = "";
    await withPage(b, async (page) => {
      // The signer sees the date, signs, and reaches the download page.
      await goto(page, pathOf(invite.linkUrl!));
      await seeText(page, `Please sign by ${longDate(new Date(`${signBy}T12:00:00Z`))}`, 30_000);
      await seeText(page, /Adopt your signature/, 30_000);
      await page.getByTestId("font-great-vibes").click();
      await tickConsent(page);
      await clickByName(page, /Sign document/);
      await seeText(page, "Document signed", 60_000);
      await page.getByTestId("download-signed-pdf").click();
      await page.waitForURL(/\/d\//, { timeout: 30_000 });
      await page.getByTestId("download-ready").waitFor({ timeout: 30_000 });
      await seeText(page, "Signed document");
      await seeText(page, "Signature certificate");
      await seeText(page, /This link works until .*7 days left/);
      code = (await page.locator("text=/DOC-[0-9A-F]{8}/").first().textContent())?.match(/DOC-[0-9A-F]{8}/)?.[0] ?? "";
      expect(code).toMatch(/^DOC-/);

      // Both files are PDFs; the certificate proves the seal on /verify, read in the browser.
      // (Fetched outside the page: the browser turns "attachment" responses into downloads.)
      const files = await Promise.all(["document", "certificate"].map(async (kind) => {
        const res = await page.request.get(new URL(`/api/sign/${token}/files/${kind}`, page.url()).toString());
        const body = await res.body();
        return { status: res.status(), type: res.headers()["content-type"], magic: body.subarray(0, 5).toString("latin1"), body };
      }));
      expect(files.map((f) => [f.status, f.type, f.magic])).toEqual([[200, "application/pdf", "%PDF-"], [200, "application/pdf", "%PDF-"]]);
      await goto(page, "/verify");
      await page.getByTestId("certificate-input").setInputFiles({ name: "certificate.pdf", mimeType: "application/pdf", buffer: files[1].body });
      await page.getByTestId("certificate-match").waitFor({ timeout: 30_000 });
      expect(await page.getByTestId("certificate-match").textContent()).toContain(code);
    });

    await withPage(b, async (page) => {
      // The sender sees the dates and deletes the files.
      await signIn(page);
      await clickByName(page, /Documents/);
      await page.getByRole("button", { name: `Open details for ${title}` }).click({ timeout: 30_000 });
      await page.getByTestId("certificate-download").waitFor({ timeout: 30_000 });
      const lifecycle = page.getByTestId("envelope-lifecycle");
      await lifecycle.waitFor();
      expect(await lifecycle.textContent()).toMatch(/Kept until .*, then deleted/);
      await page.getByTestId("delete-files-now").click();
      await clickByName(page, /^Delete files$/);
      await seeText(page, /Files deleted\. The evidence record/, 30_000);
    });

    await withPage(b, async (page) => {
      await goto(page, `/d/${token}`);
      await page.getByTestId("download-deleted").waitFor({ timeout: 30_000 });
      expect((await page.request.get(new URL(`/api/sign/${token}/files/certificate`, page.url()).toString())).status()).toBe(410);
      await goto(page, `/verify?code=${code}`); // signed out: the public portal
      await seeText(page, "Verified - cryptographic evidence found", 30_000);
      await page.getByTestId("lifecycle-notice").waitFor();
    });
  });

  flow("Settings > Data & retention saves the rules and places and releases a hold", async (b) =>
    withPage(b, async (page) => {
      await signIn(page);
      await clickByName(page, /Settings/);
      await clickByName(page, /Data & retention/);
      await page.getByTestId("retention-timeline").waitFor({ timeout: 30_000 });
      await seeText(page, "How long your data is kept");

      const deadline = page.locator("#ret-deadline");
      const before = await deadline.inputValue();
      await deadline.fill("21");
      await page.getByTestId("retention-save").click();
      await seeText(page, /saved/i, 15_000);
      await page.reload();
      await page.locator("#ret-deadline").waitFor({ timeout: 30_000 });
      expect(await page.locator("#ret-deadline").inputValue()).toBe("21");
      await page.locator("#ret-deadline").fill(before);
      await page.getByTestId("retention-save").click();
      await seeText(page, /saved/i, 15_000);

      const reason = `E2E hold ${crypto.randomUUID().slice(0, 8)}`;
      // Under load the inputs can be filled before React has hydrated them, and
      // hydration then clears them: type again until the button accepts the reason.
      const placeHold = page.getByRole("button", { name: /Place hold/ });
      for (let attempt = 0; attempt < 20; attempt++) {
        await page.locator("#hold-reason").fill(reason);
        await page.locator("#hold-code").fill("DOC-E2E0001");
        if (await placeHold.isEnabled()) break;
        await page.waitForTimeout(500);
      }
      await clickByName(page, /Place hold/);
      const row = page.locator("li", { hasText: reason });
      await row.waitFor({ timeout: 15_000 });
      expect(await row.textContent()).toContain("DOC-E2E0001");
      await row.getByRole("button", { name: "Release" }).click();
      await clickByName(page, /^Release hold$/);
      await row.getByText(/released/).waitFor({ timeout: 15_000 });
    }));
});
