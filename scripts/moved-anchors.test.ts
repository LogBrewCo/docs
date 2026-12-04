import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const source = readFileSync(join(root, "moved-anchors.js"), "utf8");

type Site = Record<string, readonly string[]>;

// Runs the page script at one URL. The site maps each page path to the ids on that page.
async function open(url: string, site: Site): Promise<{ opened?: string; fetched: string[] }> {
  const { pathname, search, hash } = new URL(url, "https://docs.logbrew.co");
  const fetched: string[] = [];
  let opened: string | undefined;
  let done: Promise<unknown> = Promise.resolve();
  const ids = (path: string) => ({ getElementById: (id: string) => (site[path]?.includes(id) ? {} : null) });
  new Function("location", "document", "fetch", "DOMParser", "addEventListener", source)(
    { pathname, search, hash, replace: (to: string) => (opened = to) },
    ids(pathname),
    (path: string) => {
      fetched.push(path);
      const ok = path in site;
      done = Promise.resolve({ ok, text: async () => path });
      return done;
    },
    class {
      parseFromString(path: string) {
        return ids(path);
      }
    },
    () => {},
  );
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
  await done;
  return { opened, fetched };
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
  for (const url of ["/reference/account-api#api-tokens", "/reference/account-api", "/reference/account-api#%E0", "/reference/account-api#gone", "/guides/go#gone"]) {
    expect((await open(url, site)).opened).toBeUndefined();
  }
  expect((await open("/reference/account-api#api-tokens", site)).fetched).toEqual([]);
});

test("names pages that exist in every language and every docs language", () => {
  const movedTo = new Function(`return ${source.match(/const movedTo = (\{[^]*?\n {2}\});/u)?.[1]}`)() as Site;
  const config = JSON.parse(readFileSync(join(root, "docs.json"), "utf8")) as { navigation: { languages: { language: string }[] } };
  const languages = config.navigation.languages.map(({ language }) => language).filter((language) => language !== "en");
  expect(source).toContain(`(${[...languages].sort().join("|")})`);
  const pages = new Set(Object.entries(movedTo).flatMap(([from, to]) => [from, ...to]));
  const missing = [...pages].flatMap((page) =>
    ["", ...languages.map((language) => `${language}/`)].map((prefix) => `${prefix}${page}.mdx`).filter((file) => !existsSync(join(root, file))),
  );
  expect(missing).toEqual([]);
});
