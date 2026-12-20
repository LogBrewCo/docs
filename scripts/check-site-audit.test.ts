import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  bareUrlsInDescription,
  collapsedNavigationGroups,
  deepTabPages,
  detectedSourceLanguage,
  estimatedHtmlBytes,
  estimatedLandmarkRatio,
  estimatedVisibleTextNodes,
  findingsInRepository,
  graphemeLength,
  htmlBudget,
  literalParameterSources,
  lowSemanticHtml,
  markdownHeadings,
  minDescriptionGraphemes,
  minLandmarkRatio,
  nonEnglishLanguageDrift,
  oversizedPage,
  redirectLinks,
  redirectDestination,
  redirectLinksInConfig,
  shortMetaDescription,
  textNodeBudget,
  tooManyTextNodes,
  unindexedNavigationPages,
  type Redirect,
} from "./check-site-audit";

const redirects = new Set(["/concepts/logs"]);

test("flags bare URLs in frontmatter descriptions", () => {
  const withUrl = [
    "---",
    'title: "Cline setup"',
    'description: "Connect Cline to https://logbrew.co/mcp and export telemetry over OTLP/HTTP with environment variables and CLI verification."',
    "---",
  ].join("\n");
  const clean = [
    "---",
    'title: "Cline setup"',
    'description: "Connect Cline to the hosted LogBrew MCP server and export telemetry over OTLP/HTTP with environment variables and CLI verification."',
    "---",
  ].join("\n");
  expect(bareUrlsInDescription("guides/cline.mdx", withUrl)).toHaveLength(1);
  expect(bareUrlsInDescription("guides/cline.mdx", clean)).toEqual([]);
});

test("flags links to the website root and to redirect sources", () => {
  const page = [
    "See [LogBrew](https://logbrew.co).",
    'Open <a href="https://logbrew.co/">the site</a>.',
    "Read [logs](/concepts/logs#levels) and [old logs](https://docs.logbrew.co/concepts/logs/).",
  ].join("\n");
  expect(redirectLinks("page.mdx", page, redirects).map(({ line }) => line)).toEqual([1, 2, 3, 3]);
});

test("flags the website root in docs.json links", () => {
  const raw = JSON.stringify({ logo: { href: "https://logbrew.co" }, navbar: { links: [{ href: "https://logbrew.co/de" }] } }, null, 2);
  const findings = redirectLinksInConfig(raw, redirects);
  expect(findings).toHaveLength(1);
  expect(findings[0]?.message).toStartWith("https://logbrew.co: the website root answers 307");
});

test("flags a redirect source with a parameter and no wildcard", () => {
  const raw = JSON.stringify({ redirects: [{ source: "/old/:provider" }, { source: "/old/:slug*" }, { source: "/old/page" }] }, null, 2);
  const findings = literalParameterSources(raw);
  expect(findings).toHaveLength(1);
  expect(findings[0]?.message).toStartWith("/old/:provider: Mintlify matches :name as literal text");
});

test("follows exact redirect sources before wildcard sources", () => {
  const rules: Redirect[] = [
    { source: "/old/:slug*", destination: "/new" },
    { source: "/old/page", destination: "/page" },
  ];
  expect(redirectDestination("/old/page", rules)).toBe("/page");
  expect(redirectDestination("/old/other/deep", rules)).toBe("/new");
  expect(redirectDestination("/older/page", rules)).toBeUndefined();
});

// Old URLs that search engines still crawl. Each must redirect to a page that exists.
const retiredUrls = [
  "/integrations/overview",
  "/integrations/railway",
  "/integrations/vercel",
  "/integrations/stripe",
  "/integrations/linear",
  "/integrations/request",
  "/integrations/sentry",
  "/integrations/posthog",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseRedirects(raw: unknown): Redirect[] {
  if (!isRecord(raw) || !Array.isArray(raw["redirects"])) {
    throw new Error("docs.json must contain a redirects array");
  }
  const items: unknown[] = raw["redirects"];
  const result: Redirect[] = [];
  for (const item of items) {
    if (isRecord(item) && typeof item["source"] === "string" && typeof item["destination"] === "string") {
      result.push({ source: item["source"], destination: item["destination"] });
    }
  }
  return result;
}

test("every retired URL redirects to a page that exists", () => {
  const root = join(import.meta.dir, "..");
  const parsed: unknown = JSON.parse(readFileSync(join(root, "docs.json"), "utf8"));
  const docRedirects = parseRedirects(parsed);
  const missing = retiredUrls.filter((url) => {
    const destination = redirectDestination(url, docRedirects);
    return destination === undefined || !existsSync(join(root, `${destination}.mdx`));
  });
  expect(missing).toEqual([]);
});

test("flags a page over the HTML budget and passes one under it", () => {
  const block = "```json\n" + '{ "key": "value" }\n'.repeat(500) + "```\n\n";
  const small = "# Page\n\n" + block;
  const large = "# Page\n\n" + block.repeat(10);
  expect(estimatedHtmlBytes(small)).toBeLessThan(htmlBudget);
  expect(oversizedPage("small.mdx", small)).toEqual([]);
  expect(oversizedPage("large.mdx", large)).toHaveLength(1);
});

test("flags a page over the visible text-node budget and counts only the first CodeGroup block", () => {
  const jsonBlock = "```json\n" + '{ "key": "value" }\n'.repeat(200) + "```\n";
  const grouped = [
    "---",
    'title: "Grouped"',
    "---",
    '<h2 noAnchor><span id="s">Section</span></h2>',
    "Run `cmd` with **flag** and [docs](/guides/cli).",
    "| Col | Val |",
    "| --- | --- |",
    "| `a` | `b` |",
    "<CodeGroup>",
    "```bash",
    "echo ok",
    "```",
    jsonBlock,
    "</CodeGroup>",
  ].join("\n");
  expect(estimatedVisibleTextNodes(grouped)).toBeLessThan(textNodeBudget);
  expect(tooManyTextNodes("grouped.mdx", grouped)).toEqual([]);

  const oversized = `${grouped}\n\n${jsonBlock}`;
  expect(estimatedVisibleTextNodes(oversized)).toBeGreaterThan(textNodeBudget);
  expect(tooManyTextNodes("oversized.mdx", oversized)).toHaveLength(1);
});

test("flags Markdown headings and skips code blocks and HTML headings", () => {
  const page = [
    "## Read logs",
    '<h2 noAnchor><span id="old-id">Read traces</span></h2>',
    "```bash",
    "# a shell comment",
    "```",
    "~~~~md",
    "## A heading in an example",
    "~~~~",
    "### Filter by release",
  ].join("\n");
  const findings = markdownHeadings("page.mdx", page);
  expect(findings.map(({ line }) => line)).toEqual([1, 9]);
  expect(findings[1]?.message).toEndWith("write <h3 noAnchor>Filter by release</h3>");
});

test("flags collapsed navigation groups and secondary-tab pages without Markdown links on introduction.mdx", () => {
  const raw = JSON.stringify({ groups: [{ group: "Responses", expanded: false }, { group: "Account", expanded: true }] }, null, 2);
  expect(collapsedNavigationGroups(raw)).toHaveLength(1);
  const languages = [
    {
      language: "en",
      tabs: [
        { groups: [{ pages: ["introduction"] }] },
        { groups: [{ pages: ["reference/cli", { pages: ["reference/account-api", "reference/telemetry-api"] }] }] },
      ],
    },
  ];
  const intro = 'See [CLI](/reference/cli) and <Card href="/reference/telemetry-api">API</Card>.';
  expect(deepTabPages(languages, intro).map(({ message }) => message.split(":")[0])).toEqual([
    "/reference/account-api",
    "/reference/telemetry-api",
  ]);
});

test("flags a code-heavy page below the semantic landmark ratio floor and passes when wrapped in section tags", () => {
  const block = "```bash\necho ok\n```\n\n";
  const bare = "---\ntitle: \"CLI\"\n---\n\n" + block.repeat(25);
  expect(estimatedLandmarkRatio("guides/cli.mdx", bare)).toBeLessThan(minLandmarkRatio);
  expect(lowSemanticHtml("guides/cli.mdx", bare)).toHaveLength(1);

  const wrapped = "---\ntitle: \"CLI\"\n---\n\n" + `<section>\n\n${block.repeat(5)}</section>\n\n`.repeat(5);
  expect(estimatedLandmarkRatio("guides/cli.mdx", wrapped)).toBeGreaterThanOrEqual(minLandmarkRatio);
  expect(lowSemanticHtml("guides/cli.mdx", wrapped)).toEqual([]);
});

test("flags a non-English page whose first 10,000 characters read as English and passes localized prose", () => {
  const englishHeavy = [
    "---",
    'title: "Beispiele"',
    'description: "Antworten"',
    "---",
    "```json",
    '{ "error": "The request failed and the server can not accept this payload from the client when the key is not valid for that project or environment." }',
    '{ "next": "Check the query parameters and retry the request with the correct token for your account when you are ready to send the batch again." }',
    "```",
  ].join("\n");
  expect(detectedSourceLanguage(englishHeavy)).toBe("en");
  expect(nonEnglishLanguageDrift("de/reference/sample.mdx", englishHeavy)).toHaveLength(1);
  expect(nonEnglishLanguageDrift("reference/sample.mdx", englishHeavy)).toEqual([]);

  const germanProse = [
    "---",
    'title: "Beispiele für Fehler"',
    'description: "Antworten der API für den Client."',
    "---",
    "Jede Antwort der API liefert ein einheitliches Objekt mit einer Meldung und einem Code für den Client. Prüfen Sie den Code und das Ziel, wenn eine Anfrage nicht angenommen wird oder das Limit erreicht ist. Mit den Angaben aus dem Protokoll können Sie den Fehler schnell finden und beheben.",
    "```json",
    '{ "code": "validation_failed" }',
    "```",
  ].join("\n");
  expect(detectedSourceLanguage(germanProse)).toBe("de");
  expect(nonEnglishLanguageDrift("de/reference/sample.mdx", germanProse)).toEqual([]);
});

test("flags missing and short frontmatter descriptions by grapheme count and passes at the 120-grapheme floor", () => {
  expect(shortMetaDescription("missing.mdx", "---\ntitle: \"Guide\"\n---\nBody\n")).toHaveLength(1);

  const shortPage = '---\ntitle: "Guide"\ndescription: "Short summary."\n---\nBody\n';
  const shortFindings = shortMetaDescription("short.mdx", shortPage);
  expect(shortFindings).toHaveLength(1);
  expect(shortFindings[0]?.line).toBe(3);

  // Combining marks raise UTF-16 code units above 120 while grapheme clusters stay below 120.
  const combined = `${"بَ".repeat(6)}${"ا".repeat(113)}`;
  expect(combined.length).toBeGreaterThanOrEqual(minDescriptionGraphemes);
  expect(graphemeLength(combined)).toBe(119);
  expect(shortMetaDescription("ar/sample.mdx", `---\ntitle: "T"\ndescription: "${combined}"\n---\n`)).toHaveLength(1);

  const exact = "a".repeat(minDescriptionGraphemes);
  expect(shortMetaDescription("exact.mdx", `---\ntitle: "T"\ndescription: "${exact}"\n---\n`)).toEqual([]);
});

test("flags .mdx pages omitted from docs.json navigation, duplicate entries, and missing files so llms.txt never drifts", () => {
  const languages = [
    {
      language: "en",
      tabs: [{ groups: [{ pages: ["introduction", "guides/docker", "guides/docker", "guides/ghost"] }] }],
    },
    {
      language: "tr",
      tabs: [{ groups: [{ pages: ["tr/introduction"] }] }],
    },
  ];
  const files = [
    "introduction.mdx",
    "guides/docker.mdx",
    "guides/kubernetes.mdx",
    "tr/introduction.mdx",
    "tr/guides/docker.mdx",
  ];
  const findings = unindexedNavigationPages(languages, files);
  expect(findings.map(({ file, message }) => `${file} ${message}`)).toEqual([
    "docs.json guides/docker: duplicate page in docs.json navigation for en",
    "docs.json guides/ghost: listed in docs.json navigation for en but guides/ghost.mdx does not exist",
    "guides/kubernetes.mdx guides/kubernetes: page is missing from docs.json navigation for en; Mintlify omits it from llms.txt and _llms/en/",
    "tr/guides/docker.mdx tr/guides/docker: page is missing from docs.json navigation for tr; Mintlify omits it from llms.txt and _llms/tr/",
  ]);

  const synced = [
    {
      language: "en",
      tabs: [{ groups: [{ pages: ["introduction", "guides/docker", "guides/kubernetes"] }] }],
    },
    {
      language: "tr",
      tabs: [{ groups: [{ pages: ["tr/introduction", "tr/guides/docker"] }] }],
    },
  ];
  expect(unindexedNavigationPages(synced, files)).toEqual([]);
});

test("every page and docs.json link final URLs, stay under budgets, keep semantic landmarks, locale language, and 120+ grapheme descriptions, use HTML headings, stay within 3 clicks, match redirect sources, and index every page in docs.json", () => {
  const { pages, findings } = findingsInRepository(join(import.meta.dir, ".."));
  expect(pages).toBeGreaterThan(0);
  expect(findings.map(({ file, line, message }) => `${file}:${line} ${message}`)).toEqual([]);
});
