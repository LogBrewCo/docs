import { expect, test } from "bun:test";
import { chromium } from "playwright";

test("keyboard focus clears the consent banner and either choice restores the reading area", async () => {
  const channel = process.env["PLAYWRIGHT_CHANNEL"];
  const browser = await chromium.launch(channel ? { channel } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 568 } });
    await page.route("**/*", (route) => route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="de"><style>* { box-sizing: border-box } body { margin: 0 }</style>
        <main id="content-area" style="height: 1200px">
          <a href="#setup">Setup</a>
          <button style="display: block; margin-top: 460px">Kopieren</button>
        </main><footer id="footer"></footer></html>`,
    }));
    await page.goto("https://docs.test/de/quickstart");
    await page.addStyleTag({ path: "style.css" });
    const height = () => page.evaluate(() => document.documentElement.scrollHeight);
    await page.addScriptTag({ path: "analytics-consent.js" });
    const banner = page.locator(".lb-consent");
    const settings = page.locator(".lb-cookie-settings");
    await page.getByText("Setup", { exact: true }).focus();
    await page.keyboard.press("Tab");
    const copy = page.getByRole("button", { name: "Kopieren" });
    expect(await copy.evaluate((el) => el === document.activeElement)).toBe(true);
    expect(await copy.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThan(
      await banner.evaluate((el) => el.getBoundingClientRect().top),
    );

    await banner.getByText("Ablehnen").click();
    const closedHeight = await height();
    expect(closedHeight).toBe(await page.locator("footer").evaluate((el) => Math.round(el.getBoundingClientRect().bottom + scrollY)));
    await settings.press("Enter");
    expect(await height()).toBeGreaterThan(closedHeight);
    await banner.getByText("Akzeptieren").click();
    expect(await height()).toBe(closedHeight);
    expect(await settings.evaluate((el) => el === document.activeElement)).toBe(true);
  } finally {
    await browser.close();
  }
});
