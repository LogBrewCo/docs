import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  bareUrlsInDescription,
  collapsedNavigationGroups,
  deepTabPages,
  detectedSourceLanguage,
  docsConfigDescription,
  englishProseWordCount,
  englishTitleLength,
  estimatedHtmlBytes,
  estimatedLandmarkRatio,
  estimatedVisibleTextNodes,
  findingsInRepository,
  graphemeLength,
  htmlBudget,
  literalParameterSources,
  longMetaDescription,
  lowSemanticHtml,
  markdownHeadings,
  maxDescriptionGraphemes,
  maxEnglishTitleGraphemes,
  minDescriptionGraphemes,
  minEnglishInlinks,
  minEnglishProseWords,
  minLandmarkRatio,
  nonEnglishLanguageDrift,
  oversizedPage,
  redirectLinks,
  redirectDestination,
  redirectLinksInConfig,
  shortMetaDescription,
  textNodeBudget,
  thinEnglishPage,
  tooManyTextNodes,
  trailingBrandInGuideTitle,
  underlinkedEnglishPages,
  unescapedMdxSyntax,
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

test("flags missing or over-50-grapheme English titles while allowing 50 graphemes and localized pages", () => {
  expect(englishTitleLength("guides/missing.mdx", '---\ndescription: "Body"\n---\n')).toHaveLength(1);

  const exact = "a".repeat(maxEnglishTitleGraphemes);
  expect(englishTitleLength("guides/exact.mdx", `---\ntitle: "${exact}"\n---\n`)).toEqual([]);

  const over = "a".repeat(maxEnglishTitleGraphemes + 1);
  const findings = englishTitleLength("guides/over.mdx", `---\ntitle: "${over}"\n---\n`);
  expect(findings).toHaveLength(1);
  expect(findings[0]?.line).toBe(2);

  // Localized pages stay governed by the locale check rather than the 50-grapheme English cap.
  expect(englishTitleLength("de/guides/over.mdx", `---\ntitle: "${over}"\n---\n`)).toEqual([]);
});

test("flags guide frontmatter titles ending with LogBrew across all locales while allowing mid-title mentions and non-guides", () => {
  const enDup = '---\ntitle: "dbt Core pipeline observability with LogBrew"\n---\n';
  const deDup = '---\ntitle: "Argo CD GitOps-Observability mit LogBrew"\n---\n';
  const zhDup = '---\ntitle: "将 Apache Airflow 日志与链路发送至 LogBrew"\n---\n';
  const midMention = '---\ntitle: "Install and use the LogBrew CLI"\n---\n';
  const clean = '---\ntitle: "dbt Core pipeline observability: logs and traces"\n---\n';

  const enFindings = trailingBrandInGuideTitle("guides/dbt.mdx", enDup);
  expect(enFindings).toHaveLength(1);
  expect(enFindings[0]?.line).toBe(2);
  expect(trailingBrandInGuideTitle("de/guides/argocd.mdx", deDup)).toHaveLength(1);
  expect(trailingBrandInGuideTitle("zh-Hans/guides/airflow.mdx", zhDup)).toHaveLength(1);
  expect(trailingBrandInGuideTitle("guides/cli.mdx", midMention)).toEqual([]);
  expect(trailingBrandInGuideTitle("guides/dbt.mdx", clean)).toEqual([]);
  expect(trailingBrandInGuideTitle("ar/introduction.mdx", '---\ntitle: "قابلية الملاحظة مع LogBrew"\n---\n')).toEqual([]);
});

test("flags English pages under 400 prose words excluding frontmatter and code blocks while passing at 400 and skipping localized pages", () => {
  const codeBlock = "```json\n" + '{ "field": "ignored value inside fenced code" }\n'.repeat(120) + "```\n";
  const thinBody = `${"word ".repeat(minEnglishProseWords - 1).trim()}\n\n${codeBlock}`;
  const thinPage = `---\ntitle: "Thin"\ndescription: "${"summary ".repeat(20).trim()}"\n---\n\n<h2 noAnchor>Heading</h2>\n\n${thinBody}`;
  expect(englishProseWordCount(thinPage)).toBe(minEnglishProseWords);

  const underPage = `---\ntitle: "Thin"\ndescription: "${"summary ".repeat(20).trim()}"\n---\n\n${"word ".repeat(minEnglishProseWords - 1).trim()}\n\n${codeBlock}`;
  expect(englishProseWordCount(underPage)).toBe(minEnglishProseWords - 1);
  const findings = thinEnglishPage("guides/thin.mdx", underPage);
  expect(findings).toHaveLength(1);
  expect(findings[0]?.message).toContain(`under the ${minEnglishProseWords}-word floor`);

  expect(thinEnglishPage("guides/exact.mdx", thinPage)).toEqual([]);
  expect(thinEnglishPage("de/guides/thin.mdx", underPage)).toEqual([]);
});

test("flags frontmatter and docs.json descriptions over 160 graphemes across all locales and passes at 160", () => {
  const exact = "a".repeat(maxDescriptionGraphemes);
  const over = "a".repeat(maxDescriptionGraphemes + 1);
  expect(longMetaDescription("guides/exact.mdx", `---\ntitle: "T"\ndescription: "${exact}"\n---\n`)).toEqual([]);
  expect(longMetaDescription("tr/guides/exact.mdx", `---\ntitle: "T"\ndescription: "${exact}"\n---\n`)).toEqual([]);

  // Combining marks raise UTF-16 code units above 160 while grapheme clusters stay at 160.
  const combinedExact = `${"بَ".repeat(6)}${"ا".repeat(maxDescriptionGraphemes - 6)}`;
  expect(combinedExact.length).toBeGreaterThan(maxDescriptionGraphemes);
  expect(graphemeLength(combinedExact)).toBe(maxDescriptionGraphemes);
  expect(longMetaDescription("ar/guides/exact.mdx", `---\ntitle: "T"\ndescription: "${combinedExact}"\n---\n`)).toEqual([]);

  const enFindings = longMetaDescription("guides/over.mdx", `---\ntitle: "T"\ndescription: "${over}"\n---\n`);
  expect(enFindings).toHaveLength(1);
  expect(enFindings[0]?.line).toBe(3);

  const localeFindings = longMetaDescription("tr/guides/over.mdx", `---\ntitle: "T"\ndescription: "${over}"\n---\n`);
  expect(localeFindings).toHaveLength(1);
  expect(localeFindings[0]?.line).toBe(3);

  expect(docsConfigDescription(JSON.stringify({ name: "LogBrew", description: exact }, null, 2))).toEqual([]);
  const shortConfig = docsConfigDescription(JSON.stringify({ name: "LogBrew", description: "Too short." }, null, 2));
  expect(shortConfig).toHaveLength(1);
  expect(shortConfig[0]?.line).toBe(3);

  const longConfig = docsConfigDescription(JSON.stringify({ name: "LogBrew", description: over }, null, 2));
  expect(longConfig).toHaveLength(1);
  expect(longConfig[0]?.line).toBe(3);
  expect(docsConfigDescription(JSON.stringify({ name: "LogBrew" }, null, 2))).toHaveLength(1);
});

test("flags English pages with fewer than 2 distinct incoming internal links from other English pages", () => {
  const pages = new Map<string, string>([
    ["introduction.mdx", "---\ntitle: \"Intro\"\n---\nRead [A](/guides/a) and [B](/guides/b#setup).\n"],
    [
      "guides/a.mdx",
      [
        "---",
        'title: "A"',
        "---",
        "Back to [home](/) and [B](https://docs.logbrew.co/guides/b/).",
        "Duplicate self-link [A](/guides/a) and [A](/guides/a#top).",
        "```md",
        "[Orphan](/guides/orphan)",
        "```",
      ].join("\n"),
    ],
    [
      "guides/b.mdx",
      '---\ntitle: "B"\n---\nSee <Card href="/introduction">Intro</Card>, [A](/guides/a) twice [A](/guides/a), and [One](/guides/one-link).\n',
    ],
    ["guides/orphan.mdx", '---\ntitle: "Orphan"\n---\nOnly linked from code and localized pages.\n'],
    ["guides/one-link.mdx", '---\ntitle: "One"\n---\nSee [A](/guides/a).\n'],
    ["de/guides/a.mdx", '---\ntitle: "A"\n---\nSee [Orphan](/guides/orphan) and [One](/guides/one-link).\n'],
  ]);

  expect(minEnglishInlinks).toBe(2);
  const findings = underlinkedEnglishPages(pages);
  expect(findings.map(({ file, message }) => `${file} ${message.split(";")[0]}`)).toEqual([
    "guides/one-link.mdx English page /guides/one-link has 1 incoming internal link(s) from other English pages, under the 2-link floor",
    "guides/orphan.mdx English page /guides/orphan has 0 incoming internal link(s) from other English pages, under the 2-link floor",
  ]);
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

test("flags unescaped MDX placeholders, expressions, HTML comments, and non-self-closing void tags while allowing code spans, fences, and valid Mintlify/HTML tags", () => {
  const broken = [
    "---",
    'title: "Query filters"',
    'description: "Filter telemetry by {ignored_in_frontmatter} and <ignored>."',
    "---",
    "<section>",
    '<h2 noAnchor>Filters</h2>',
    '<CardGroup cols={2}>',
    '  <Card title="API" href="/reference/telemetry-api">Read API docs</Card>',
    "</CardGroup>",
    "Assign to a user ID or team:<team_id>.",
    "Cursor mode wraps rows in {<signal>, next_cursor} or {logs, next_cursor}.",
    "Read GET /api/telemetry/issues/{issue_id} with latency < 50ms and <50ms p99.",
    "<!-- raw html comment -->",
    "Line break <br> without self-closing slash.",
    "Escaped `team:<team_id>` and `{<signal>, next_cursor}` stay valid.",
    "Backslash escaped \\<team_id> and \\{logs, next_cursor\\} stay valid.",
    "```bash",
    "curl https://api.logbrew.co/api/telemetry/issues/{issue_id} # team:<team_id>",
    "```",
    "</section>",
  ].join("\n");

  const findings = unescapedMdxSyntax("reference/sample.mdx", broken);
  expect(findings.map(({ line, message }) => `${line}: ${message}`)).toEqual([
    "10: unescaped <team_id> breaks MDX parsing; wrap it in backticks",
    "11: unescaped {<signal>, next_cursor} is parsed as an MDX expression; wrap it in backticks",
    "11: unescaped {logs, next_cursor} is parsed as an MDX expression; wrap it in backticks",
    "12: unescaped {issue_id} is parsed as an MDX expression; wrap it in backticks",
    "13: HTML comment <!-- ... --> breaks MDX parsing; remove it or move it into a fenced code block",
    "14: void HTML tag <br> must be self-closing (<br />) in MDX",
  ]);
});

test("every page and docs.json link final URLs, stay under budgets, keep semantic landmarks, locale language, and 120-160 grapheme descriptions, use HTML headings, stay within 3 clicks, match redirect sources, keep MDX syntax escaped, and index every page in docs.json", () => {
  const { pages, findings } = findingsInRepository(join(import.meta.dir, ".."));
  expect(pages).toBeGreaterThan(0);
  expect(findings.map(({ file, line, message }) => `${file}:${line} ${message}`)).toEqual([]);
}, { timeout: 15_000 });
