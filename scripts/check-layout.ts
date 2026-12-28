// Opens every page in the docs navigation, in every locale, at phone, tablet, and desktop widths,
// and fails when a page scrolls sideways, a control is too small to hit, 2 paragraphs run together
// on one line, a code panel hides the end of a line, or an Arabic page does not mirror its English
// page.
//
//   bun install && bunx playwright install chromium
//   bun scripts/check-layout.ts [--base URL] [--locales en,ar] [--pages guides/] [--json FILE]
//
// --base defaults to the live site. Use http://localhost:3000 for `mint dev`.
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Page } from "playwright";

const WIDTHS = [320, 390, 768, 1440] as const;
const TARGET = 44; // px. The theme's --lb-target. A smaller control needs this much room around it.
const LABEL_MAX = 40;
const RTL_LOCALES = new Set(["ar"]);
const CONCURRENCY = 4;

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const base = (arg("base") ?? "https://docs.logbrew.co").replace(/\/$/, "");
const onlyLocales = arg("locales")?.split(",");
const pageFilter = arg("pages");

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const pagesOf = (node: unknown): string[] => {
  if (typeof node === "string") return [node];
  if (Array.isArray(node)) return node.flatMap((child) => pagesOf(child));
  if (!isRecord(node)) return [];
  return ["tabs", "anchors", "dropdowns", "groups", "pages"].flatMap((key) =>
    key in node ? pagesOf(node[key]) : [],
  );
};

function parseJobs(raw: unknown): { locale: string; page: string }[] {
  if (!isRecord(raw) || !isRecord(raw["navigation"]) || !Array.isArray(raw["navigation"]["languages"])) {
    throw new Error("docs.json must contain navigation.languages");
  }
  const result: { locale: string; page: string }[] = [];
  for (const locale of raw["navigation"]["languages"]) {
    if (!isRecord(locale) || typeof locale["language"] !== "string") continue;
    const lang = locale["language"];
    if (onlyLocales && !onlyLocales.includes(lang)) continue;
    for (const page of pagesOf(locale)) {
      if (!pageFilter || page.includes(pageFilter)) {
        result.push({ locale: lang, page });
      }
    }
  }
  return result;
}

const docs: unknown = JSON.parse(readFileSync(new URL("../docs.json", import.meta.url), "utf8"));
const jobs = parseJobs(docs);

type Finding = {
  page: string;
  width: number;
  kind: "sideways scroll" | "small target" | "overlapping controls" | "merged paragraphs" | "hidden code" | "not mirrored" | "not loaded";
  detail: string;
};

// Runs in the page. Returns one line per problem at the current viewport width.
const inspect = ({ target, labelMax, rtl }: { target: number; labelMax: number; rtl: boolean }) => {
  const problems: { kind: Finding["kind"]; detail: string }[] = [];
  const width = innerWidth;
  const name = (el: Element) => {
    const label = (el.getAttribute("aria-label") ?? el.textContent).trim().replace(/\s+/g, " ").slice(0, labelMax);
    return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""} "${label}"`;
  };
  const shown = (el: Element) => {
    const box = el.getBoundingClientRect();
    return (
      box.width > 0 &&
      box.height > 0 &&
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      !el.closest("[aria-hidden=true], [inert], .sr-only") &&
      box.right > 0 &&
      box.left < width
    );
  };

  const extra = document.documentElement.scrollWidth - width;
  if (extra > 0) {
    const scrolls = (el: Element | null): boolean =>
      !!el && el !== document.body && (/(auto|scroll|hidden|clip)/.test(getComputedStyle(el).overflowX) || scrolls(el.parentElement));
    const wide = [...document.body.querySelectorAll("*")].filter((el) => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && (box.right > width + 1 || box.left < -1) && !scrolls(el.parentElement);
    });
    const outermost = wide.filter((el) => el.parentElement === null || !wide.includes(el.parentElement)).slice(0, 3);
    problems.push({ kind: "sideways scroll", detail: `${extra}px by ${outermost.map((el) => name(el)).join(", ")}` });
  }

  const CONTROL =
    "a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=tab], [role=radio], [role=switch], [role=checkbox], [role=menuitem], [tabindex]:not([tabindex='-1'])";
  const controls = [...document.querySelectorAll(CONTROL)].filter((el) => {
    const inSentence =
      getComputedStyle(el).display === "inline" &&
      [...(el.parentElement?.childNodes ?? [])].some(
        (node) => node !== el && node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
      );
    return shown(el) && !el.parentElement?.closest(CONTROL) && !inSentence;
  });
  const boxes = controls.map((el) => el.getBoundingClientRect());
  const small = (box: DOMRect) => box.width < target - 0.5 || box.height < target - 0.5;
  // WCAG 2.2 2.5.8 spacing test, with the theme's 44 px in place of 24 px: a circle of that size on
  // the center of a small control must touch no other control and no other small control's circle.
  const circleHitsBox = (box: DOMRect, x: number, y: number) => {
    const dx = Math.max(box.left - x, 0, x - box.right);
    const dy = Math.max(box.top - y, 0, y - box.bottom);
    return Math.hypot(dx, dy) < target / 2 - 0.5;
  };
  boxes.forEach((box, i) => {
    const current = controls[i];
    if (!current) return;
    if (box.top >= 0 && box.bottom <= innerHeight) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const other = boxes[j];
        const neighbor = controls[j];
        if (!other || !neighbor) continue;
        if (other.top < 0 || other.bottom > innerHeight) continue;
        const overlapX = Math.min(box.right, other.right) - Math.max(box.left, other.left);
        const overlapY = Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top);
        if (overlapX > 1 && overlapY > 1) {
          problems.push({
            kind: "overlapping controls",
            detail: `${Math.round(overlapX)}x${Math.round(overlapY)}px ${name(current)} over ${name(neighbor)}`,
          });
        }
      }
    }
    if (!small(box)) return;
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const crowded = boxes.findIndex((other, j) => {
      if (i === j) return false;
      if (circleHitsBox(other, x, y)) return true;
      return small(other) && Math.hypot(other.left + other.width / 2 - x, other.top + other.height / 2 - y) < target - 0.5;
    });
    if (crowded >= 0) {
      const neighbor = controls[crowded];
      if (neighbor) {
        problems.push({
          kind: "small target",
          detail: `${Math.round(box.width)}x${Math.round(box.height)} ${name(current)} near ${name(neighbor)}`,
        });
      }
    }
  });

  // Mintlify writes a paragraph as a span. 2 paragraphs that both stay inline stand on one line
  // with no space between the 2 sentences. A block paragraph after an inline one starts a new line.
  const paragraphs = [...document.querySelectorAll('#content-area span[data-as="p"]')].filter((el) => shown(el));
  const merged = paragraphs.find((el) => {
    const next = el.nextElementSibling;
    return (
      getComputedStyle(el).display === "inline" &&
      !!next?.matches('span[data-as="p"]') &&
      shown(next) &&
      getComputedStyle(next).display === "inline"
    );
  });
  if (merged) problems.push({ kind: "merged paragraphs", detail: `"${merged.textContent.trim().slice(-30)}" joins the next paragraph` });

  // A code line longer than its panel passes the right edge of the code. The panel must scroll that far.
  for (const panel of document.querySelectorAll('#content-area [data-component-part="scroll-area-viewport"]:has(pre)')) {
    const code = panel.querySelector("pre");
    if (!code) continue;
    const rest = panel.scrollLeft;
    panel.scrollLeft = panel.scrollWidth;
    const past = Math.round(code.getBoundingClientRect().left + code.scrollWidth - panel.getBoundingClientRect().right);
    panel.scrollLeft = rest;
    if (shown(panel) && past > 1) problems.push({ kind: "hidden code", detail: `${past}px out of reach in ${name(code)}` });
  }

  if (rtl) {
    if (getComputedStyle(document.body).direction !== "rtl") problems.push({ kind: "not mirrored", detail: "text direction is ltr" });
    // A list bullet stands before its item, so it is on the right.
    const item = [...document.querySelectorAll("#content-area .prose ul > li")].find(
      (el) => shown(el) && getComputedStyle(el, "::before").content !== "none",
    );
    const bullet = item && getComputedStyle(item, "::before");
    if (item && bullet && parseFloat(bullet.right) > parseFloat(bullet.left))
      problems.push({ kind: "not mirrored", detail: `list bullet is on the left of ${name(item)}` });
    // A logo keeps its own form: the mug stays on the left of the name.
    const mark = [...document.querySelectorAll("a > img.nav-logo")].find((el) => shown(el));
    const logo = mark?.parentElement?.getBoundingClientRect();
    const markBox = mark?.getBoundingClientRect();
    if (logo && markBox && markBox.left + markBox.width / 2 > logo.left + logo.width / 2)
      problems.push({ kind: "not mirrored", detail: "logo mug is on the right of the name" });
    // The search shortcut reads left to right. Its key stands on the left of its letter.
    const keys = [...(document.querySelector('#search-bar-entry [data-search-item="trigger-hint"]')?.childNodes ?? [])].map((key) => {
      const range = document.createRange();
      range.selectNodeContents(key);
      return range.getBoundingClientRect();
    });
    const firstKey = keys[0];
    const lastKey = keys.at(-1);
    if (keys.length > 1 && firstKey && lastKey && lastKey.width > 0 && firstKey.left > lastKey.left)
      problems.push({ kind: "not mirrored", detail: "search shortcut letter is on the left of its key" });
  }
  return problems;
};

// Runs in the page. The left and right edge of each part of the page frame that has a box.
const LANDMARKS = {
  logo: "a:has(> img.nav-logo)",
  search: "#search-bar-entry, #search-bar-entry-mobile",
  menu: "#search-bar-entry-mobile + button",
  tabs: ".nav-tabs",
  "theme switch": '[data-switch="pill"]',
  "language menu": "#localization-select-trigger",
  "language menu arrow": "#localization-select-trigger > svg",
  sidebar: "#sidebar",
  "sidebar heading": ".sidebar-group-header .sidebar-title",
  outline: "#table-of-contents",
  "copy page menu": "#page-context-menu",
  "previous or next page link": "#pagination a[href]",
};
const edges = (landmarks: Record<string, string>): Record<string, [number, number]> => {
  const result: Record<string, [number, number]> = {};
  for (const [part, selector] of Object.entries(landmarks)) {
    const box = [...document.querySelectorAll(selector)]
      .map((el) => el.getBoundingClientRect())
      .find((b) => b.width > 0 && b.height > 0 && b.right > 0 && b.left < innerWidth);
    if (box) result[part] = [box.left, box.right];
  }
  return result;
};

// An Arabic page mirrors its English page: a part that starts at the left edge in English starts
// at the right edge in Arabic. Text lengths differ, so either the start or the end edge must match.
const unmirrored = (english: Record<string, [number, number]>, arabic: Record<string, [number, number]>, width: number) =>
  Object.entries(english).flatMap(([part, [left, right]]) => {
    const mirrored = arabic[part];
    if (!mirrored) return [];
    const ok = Math.abs(mirrored[1] - (width - left)) <= 4 || Math.abs(mirrored[0] - (width - right)) <= 4;
    return ok ? [] : [`${part} at ${Math.round(mirrored[0])} to ${Math.round(mirrored[1])}px, ${Math.round(left)} to ${Math.round(right)}px in English`];
  });

const settle = async (page: Page, width: number) => {
  await page.setViewportSize({ width, height: 900 });
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            done();
          });
        });
      }),
  );
  await page.waitForTimeout(150);
};

const open = async (page: Page, path: string) => {
  await page.setViewportSize({ width: WIDTHS[0], height: 900 });
  await page.goto(`${base}/${path}`, { waitUntil: "load" });
  await page.waitForSelector("#content-area");
  await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
};

const runSequential = <T>(items: readonly T[], fn: (item: T) => Promise<void>): Promise<void> =>
  items.reduce<Promise<void>>(async (prev, item) => {
    await prev;
    await fn(item);
  }, Promise.resolve());

const check = async (page: Page, { locale, page: path }: (typeof jobs)[number]): Promise<Finding[]> => {
  const rtl = RTL_LOCALES.has(locale);
  const english: Record<number, Record<string, [number, number]>> = {};
  if (rtl) {
    await open(page, path.slice(locale.length + 1));
    await runSequential(WIDTHS, async (width) => {
      await settle(page, width);
      english[width] = await page.evaluate(edges, LANDMARKS);
    });
  }
  await open(page, path);
  const findings: Finding[] = [];
  await runSequential(WIDTHS, async (width) => {
    await settle(page, width);
    const problems = await page.evaluate(inspect, { target: TARGET, labelMax: LABEL_MAX, rtl });
    const englishEdges = english[width];
    if (rtl && englishEdges) {
      const parts = unmirrored(englishEdges, await page.evaluate(edges, LANDMARKS), width);
      problems.push(...parts.map((detail): { kind: Finding["kind"]; detail: string } => ({ kind: "not mirrored", detail })));
    }
    findings.push(...problems.map((p) => ({ page: path, width, kind: p.kind, detail: p.detail })));
  });
  return findings;
};

const channel = process.env["PLAYWRIGHT_CHANNEL"];
const browser = await chromium.launch(channel ? { channel } : {});
const queue = [...jobs];
const findings: Finding[] = [];
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    const page = await browser.newPage();
    const drain = async (): Promise<void> => {
      const job = queue.shift();
      if (!job) return;
      try {
        findings.push(...(await check(page, job)));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        findings.push({ page: job.page, width: 0, kind: "not loaded", detail: `could not check: ${message.split("\n")[0]}` });
      }
      return drain();
    };
    await drain();
    await page.close();
  }),
);
await browser.close();

const json = arg("json");
if (json) writeFileSync(json, JSON.stringify(findings, null, 2));
const byKind = Object.groupBy(findings, (f) => f.kind);
for (const [kind, list] of Object.entries(byKind)) {
  console.log(`\n${kind}: ${list.length}`);
  const lines = Object.groupBy(list, (f) => `${f.width}px ${f.detail}`);
  for (const [line, same] of Object.entries(lines).toSorted(([, a], [, b]) => (b?.length ?? 0) - (a?.length ?? 0))) {
    const first = same?.[0];
    console.log(`  ${same?.length} pages  ${line}${same?.length === 1 && first ? `  (${first.page})` : ""}`);
  }
}
console.log(`\nChecked ${jobs.length} pages at ${WIDTHS.join(", ")} px: ${findings.length} problems.`);
process.exit(findings.length ? 1 : 0);
