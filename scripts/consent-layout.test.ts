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
    await page.goto("http://127.0.0.1/de/quickstart");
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

test("search and linked cards keep their accessible names and keyboard focus after navigation", async () => {
  const channel = process.env["PLAYWRIGHT_CHANNEL"];
  const browser = await chromium.launch(channel ? { channel } : {});
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: "<main></main>" }));
    await page.goto("http://127.0.0.1/quickstart");
    await page.addScriptTag({ path: "analytics-consent.js" });
    await page.locator("main").evaluate((main) => {
      main.innerHTML = `<button id="search-bar-entry" aria-label="Search"><span data-search-item="trigger-label">Search</span> ⌘K</button>
        <div class="card" role="link" aria-labelledby="title"><a aria-hidden="true">
          <h2 id="title" data-component-part="card-title">Projects</h2><div id="details" data-component-part="card-content">Manage keys.</div>
        </a></div>`;
    });
    const search = page.getByRole("button", { name: "Search ⌘K", exact: true });
    await search.focus();
    await page.evaluate(() => {
      const dialog = document.createElement("dialog");
      dialog.dataset["searchItem"] = "dialog";
      dialog.addEventListener("keydown", (event) => {
        if (event.key === "Escape") dialog.remove();
      });
      document.body.append(dialog);
      dialog.showModal();
    });
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement?.id === "search-bar-entry");
    const link = page.getByRole("link", { name: "Projects Manage keys.", exact: true });
    expect(await link.textContent()).toContain("Projects Manage keys.");
  } finally {
    await browser.close();
  }
});
