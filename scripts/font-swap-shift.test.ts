import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

// On a slow connection, Outfit arrives after the first paint and replaces the fallback font. Text
// must keep its line breaks and height then, or the page below it moves (Lighthouse layout shift).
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
<style>body { margin: 0; width: 577px; font: 16px/28px var(--font-family-body-custom); }</style>
</head><body>${paragraphs(path).map((text) => `<p>${text}</p>`).join("")}</body></html>`;

const channel = process.env["PLAYWRIGHT_CHANNEL"];
const browser = await chromium.launch(channel ? { channel } : {});
afterAll(() => browser.close());

// Returns the layout shift score from the moment the browser gets Outfit.
const shiftWhenOutfitArrives = async (lang: string, path: string) => {
  const page = await browser.newPage();
  const { promise: held, resolve: release } = Promise.withResolvers<undefined>();
  const { promise: arrived, resolve: served } = Promise.withResolvers<undefined>();
  await page.route("https://docs.test/**", async (route) => {
    if (!route.request().url().endsWith(".woff2")) return route.fulfill({ contentType: "text/html", body: html(lang, path) });
    await held;
    await route.fulfill({ contentType: "font/woff2", body: font });
    served(undefined);
  });
  await page.goto("https://docs.test/", { waitUntil: "domcontentloaded" });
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

// The Arabic page checks the system font for Arabic pages. The English page checks the
// metrics of the Latin fallback font.
const pages: readonly (readonly [string, string])[] = [
  ["ar", "ar/introduction"],
  ["en", "introduction"],
];

for (const [lang, path] of pages) {
  test(`${path} keeps its layout when Outfit arrives after the first paint`, async () => {
    expect(await shiftWhenOutfitArrives(lang, path)).toBe(0);
  });
}
