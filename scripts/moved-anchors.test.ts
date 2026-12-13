import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

const root = join(import.meta.dir, "..");
const source = readFileSync(join(root, "moved-anchors.js"), "utf8");

type Site = Record<string, readonly string[]>;

async function flushMicrotasks(turns: number): Promise<void> {
  if (turns <= 0) return;
  await Promise.resolve();
  return flushMicrotasks(turns - 1);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseSite(value: unknown): Site {
  if (!isRecord(value)) throw new Error("expected movedTo map object");
  const result: Record<string, readonly string[]> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!Array.isArray(entry) || !entry.every((item): item is string => typeof item === "string")) {
      throw new Error(`expected string array for ${key}`);
    }
    result[key] = entry;
  }
  return result;
}

function parseDocLanguages(raw: unknown): string[] {
  if (!isRecord(raw) || !isRecord(raw["navigation"]) || !Array.isArray(raw["navigation"]["languages"])) {
    throw new Error("docs.json must contain navigation.languages");
  }
  const languages: string[] = [];
  for (const entry of raw["navigation"]["languages"]) {
    if (isRecord(entry) && typeof entry["language"] === "string" && entry["language"] !== "en") {
      languages.push(entry["language"]);
    }
  }
  return languages;
}

// Runs the page script at one URL. The site maps each page path to the ids on that page.
async function open(url: string, site: Site): Promise<{ opened?: string; fetched: string[] }> {
  const { pathname, search, hash } = new URL(url, "https://docs.logbrew.co");
  const fetched: string[] = [];
  let opened: string | undefined;
  let done: Promise<unknown> = Promise.resolve();
  const ids = (path: string) => ({ getElementById: (id: string) => (site[path]?.includes(id) ? {} : null) });
  runInNewContext(source, {
    location: {
      pathname,
      search,
      hash,
      replace: (to: string) => {
        opened = to;
      },
    },
    document: ids(pathname),
    fetch: (path: string) => {
      fetched.push(path);
      const ok = path in site;
      done = Promise.resolve({ ok, text: async () => path });
      return done;
    },
    DOMParser: class {
      parseFromString(path: string) {
        return ids(path);
      }
    },
    addEventListener: () => {},
  });
  await flushMicrotasks(50);
  await done;
  return opened === undefined ? { fetched } : { opened, fetched };
}

test("opens the new page at the old anchor", async () => {
  const site = { "/reference/usage-history-and-plans": ["plans-and-allowances"], "/reference/account-usage": [] };
  const { opened } = await open("/reference/account-api#plans-and-allowances", site);
  expect(opened).toBe("/reference/usage-history-and-plans#plans-and-allowances");
});

test("keeps the language, the query, and a translated anchor", async () => {
  const site = { "/ja/reference/retention-responses": ["再訪のエラー"] };
  const { opened } = await open(`/ja/reference/analytics-responses/?ref=x#${encodeURIComponent("再訪のエラー")}`, site);
  expect(opened).toBe(`/ja/reference/retention-responses?ref=x#${encodeURIComponent("再訪のエラー")}`);
});

test("follows a section that moved twice", async () => {
  const site = { "/de/reference/analytics-responses": [], "/de/reference/retention-responses": ["auto"] };
  const { opened } = await open("/de/reference/telemetry-response-shapes#auto", site);
  expect(opened).toBe("/de/reference/retention-responses#auto");
});

test("stays when the anchor is on the page, is missing, or cannot be read", async () => {
  const site = { "/reference/account-api": ["api-tokens"], "/reference/account-usage": [], "/reference/usage-history-and-plans": [] };
  const urls = [
    "/reference/account-api#api-tokens",
    "/reference/account-api",
    "/reference/account-api#%E0",
    "/reference/account-api#gone",
    "/guides/go#gone",
  ];
  await Promise.all(
    urls.map(async (url) => {
      expect((await open(url, site)).opened).toBeUndefined();
    }),
  );
  expect((await open("/reference/account-api#api-tokens", site)).fetched).toEqual([]);
});

test("names pages that exist in every language and every docs language", () => {
  const literal = source.match(/const movedTo = (\{[^]*?\n {2}\});/u)?.[1];
  expect(literal).toBeDefined();
  const movedTo = parseSite(runInNewContext(`(${literal ?? "{}"})`, {}));
  const rawConfig: unknown = JSON.parse(readFileSync(join(root, "docs.json"), "utf8"));
  const languages = parseDocLanguages(rawConfig);
  expect(source).toContain(`(${languages.toSorted().join("|")})`);
  const pages = new Set<string>();
  for (const [from, to] of Object.entries(movedTo)) {
    pages.add(from);
    for (const dest of to) pages.add(dest);
  }
  const missing = [...pages].flatMap((page) =>
    ["", ...languages.map((language) => `${language}/`)].map((prefix) => `${prefix}${page}.mdx`).filter((file) => !existsSync(join(root, file))),
  );
  expect(missing).toEqual([]);
});
