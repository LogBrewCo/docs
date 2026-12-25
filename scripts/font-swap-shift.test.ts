import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

// If Outfit arrives after first paint, the text must keep its line breaks and height.
// Each case renders the prose of 1 real page with style.css and, like the live site, preloads Outfit.
// The test holds the font until after the first paint.

const css = readFileSync(new URL("../style.css", import.meta.url), "utf8");
const font = readFileSync(new URL("../fonts/Outfit-Variable.woff2", import.meta.url));

// The paragraphs of a page, without its front matter, headings, tables, code, and components.
const paragraphs = (path: string) =>
  (readFileSync(new URL(`../${path}.mdx`, import.meta.url), "utf8").split(/^---$/m)[2] ?? "")
    .split(/\n\s*\n/)
    .map((block) => block.replace(/\s+/g, " ").replace(/`/g, "").trim())
    .filter((block) => block && !/^[<|#`-]|^\d+\./.test(block));

const html = (lang: string, path: string) => `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8">
<link rel="preload" href="/fonts/Outfit-Variable.woff2" as="font" type="font/woff2" crossorigin>
<style>@font-face { font-family: "Outfit"; src: url("/fonts/Outfit-Variable.woff2") format("woff2"); font-display: swap; }</style>
<style>${css}</style>
<style>body { margin: 0; max-width: 577px; font: 16px/28px var(--font-family-body-custom); }</style>
</head><body>${paragraphs(path).map((text) => `<p>${text}</p>`).join("")}</body></html>`;

const channel = process.env["PLAYWRIGHT_CHANNEL"];
const browser = await chromium.launch(channel ? { channel } : {});
afterAll(() => browser.close());

// Returns the layout shift score from the moment the browser gets Outfit.
const shiftWhenOutfitArrives = async (lang: string, path: string, width: number) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const { promise: held, resolve: release } = Promise.withResolvers<undefined>();
  const { promise: arrived, resolve: served } = Promise.withResolvers<undefined>();
  await page.route("http://127.0.0.1/**", async (route) => {
    if (!route.request().url().endsWith(".woff2")) {
      await route.fulfill({ contentType: "text/html", body: html(lang, path) });
      return;
    }
    await held;
    await route.fulfill({ contentType: "font/woff2", body: font });
    served(undefined);
  });
  await page.goto("http://127.0.0.1/", { waitUntil: "domcontentloaded" });
  const frames = () =>
    page.evaluate(
      () =>
        new Promise<void>((done) => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              done();
            });
          });
        }),
    );
  await page.waitForFunction(() => performance.getEntriesByType("paint").length > 0);
  await frames();
  await page.evaluate(() => {
    document.documentElement.dataset["lbShift"] = "0";
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if ("value" in entry && typeof entry.value === "number") {
          const current = Number(document.documentElement.dataset["lbShift"] ?? "0");
          document.documentElement.dataset["lbShift"] = String(current + entry.value);
        }
      }
    }).observe({ type: "layout-shift" });
  });
  release(undefined);
  await arrived;
  await page.evaluate(() => document.fonts.ready);
  await frames();
  const shift = await page.evaluate(() => Number(document.documentElement.dataset["lbShift"] ?? "0"));
  await page.close();
  return shift;
};

const pages: readonly (readonly [string, string, number])[] = [
  ["ar", "ar/introduction", 577],
  ["en", "introduction", 577],
  ["en", "reference/telemetry-api", 320],
];

for (const [lang, path, width] of pages) {
  test(`${path} keeps its layout at ${width}px when Outfit arrives after first paint`, async () => {
    expect(await shiftWhenOutfitArrives(lang, path, width)).toBe(0);
  });
}
