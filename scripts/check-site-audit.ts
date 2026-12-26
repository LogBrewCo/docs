// Finds 16 site audit issues in the page sources before they reach the live site:
// - a link that answers with a redirect: the bare LogBrew website root (it answers 307 and sends
//   each visitor to a language page) or the source of a redirect in docs.json;
// - a redirect source that Mintlify matches only as literal text, so each old URL answers 404;
// - a page whose served HTML would be over 2 MB, the limit site audits flag as too large;
// - a page whose rendered visible text nodes exceed the 900-node budget that site audits flag
//   as too much content;
// - a page whose estimated semantic landmark ratio drops below 3.1%, which site audits flag as
//   low semantic HTML usage;
// - a non-English page whose first 10,000 characters of rendered text read as English or another
//   language instead of its declared locale, which site audits flag as hreflang language mismatch;
// - a page whose frontmatter description is missing or shorter than 120 graphemes, which search
//   audits flag as a short meta description;
// - an English page whose frontmatter title is missing or longer than 50 graphemes (over 60
//   rendered graphemes once Mintlify appends " - LogBrew");
// - a guide page in any locale whose frontmatter title ends with "LogBrew", which Mintlify renders
//   as a duplicate "... LogBrew - LogBrew" HTML title;
// - a page or docs.json whose description is longer than 160 graphemes, which search
//   engines truncate in snippets;
// - an English page with fewer than 2 incoming internal links from other English pages, which
//   weakens internal discovery;
// - an English page with fewer than 400 rendered prose words (excluding frontmatter and fenced
//   code blocks), which search audits flag as thin content;
// - a Markdown heading: the theme gives it a heading link with no text, which site audits flag as
//   a link with no anchor text. An HTML heading with noAnchor keeps the same id and outline entry;
// - a collapsed navigation group or secondary-tab page missing from introduction.mdx, which puts
//   localized copies more than 3 clicks from the website home page when JavaScript is off;
// - an .mdx page missing from docs.json navigation (or a listed page duplicated or missing on
//   disk), which causes Mintlify to omit it from llms.txt, _llms/<locale>/*.txt, and sitemap.xml;
// - unescaped MDX angle-bracket placeholders, HTML comments, or curly-brace expressions outside
//   code blocks, inline code, and valid JSX/HTML tags, which break Mintlify MDX compilation.
//
//   bun test scripts/check-site-audit.test.ts
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

export type Finding = { readonly file: string; readonly line: number; readonly message: string };

const linkPattern = /\]\(([^)\s]+)\)|\bhref="([^"]+)"/gu;
const websiteRoot = /^https?:\/\/(?:www\.)?logbrew\.co\/?(?:[?#].*)?$/u;
const docsOrigin = /^https?:\/\/docs\.logbrew\.co(?=\/|$)/u;

const lineAt = (text: string, index: number): number => text.slice(0, index).split("\n").length;

function redirectReason(link: string, redirects: ReadonlySet<string>): string | undefined {
  if (websiteRoot.test(link)) return "the website root answers 307; link the language page, such as https://logbrew.co/en";
  const path = (link.replace(docsOrigin, "").split(/[?#]/u)[0] ?? "").replace(/(.)\/$/u, "$1");
  if (path.startsWith("/") && redirects.has(path)) return `${path} redirects; link the page it redirects to`;
  return undefined;
}

export function redirectLinks(file: string, text: string, redirects: ReadonlySet<string>): Finding[] {
  return [...text.matchAll(linkPattern)].flatMap((match) => {
    const link = match[1] ?? match[2] ?? "";
    const reason = redirectReason(link, redirects);
    return reason ? [{ file, line: lineAt(text, match.index), message: `${link}: ${reason}` }] : [];
  });
}

export function redirectLinksInConfig(raw: string, redirects: ReadonlySet<string>): Finding[] {
  return [...raw.matchAll(/"href": "([^"]+)"/gu)].flatMap((match) => {
    const link = match[1] ?? "";
    const reason = redirectReason(link, redirects);
    return reason ? [{ file: "docs.json", line: lineAt(raw, match.index), message: `${link}: ${reason}` }] : [];
  });
}

export type Redirect = { readonly source: string; readonly destination: string };

// Mintlify reads `*` as the only wildcard: `/old/:slug*` matches each path under /old, but
// `/old/:slug` matches only the literal text `/old/:slug`.
export function literalParameterSources(raw: string): Finding[] {
  return [...raw.matchAll(/"source": "([^"]+)"/gu)].flatMap((match) => {
    const source = match[1] ?? "";
    if (!/\/:\w+(?![\w*])/u.test(source)) return [];
    const message = `${source}: Mintlify matches :name as literal text; write :name* to match each path`;
    return [{ file: "docs.json", line: lineAt(raw, match.index), message }];
  });
}

// Mintlify tries exact sources first, then wildcard sources, each in docs.json order. This
// follows exact sources and `/prefix/:name*` sources, the 2 forms docs.json uses.
export function redirectDestination(path: string, redirects: readonly Redirect[]): string | undefined {
  const exact = redirects.find(({ source }) => source === path);
  const wildcard = redirects.find(({ source }) => {
    const prefix = /^(.*)\/:\w+\*$/u.exec(source)?.[1];
    return prefix !== undefined && path.startsWith(`${prefix}/`);
  });
  return (exact ?? wildcard)?.destination;
}

// Served HTML grows with each page's source: every highlighted code token becomes a styled span
// in the page and again in the page data. These costs were fitted on every live docs page; the
// largest error was 18%, so the budget keeps 20% under the 2 MB limit.
export const htmlBudget = 1_600_000;
const baseBytes = 232_000;
const codeByteCost = 36;
const proseByteCost = 4.5;
const fence = /^( *)(`{3,}|~{3,})[^\n]*\n([^]*?)^\1\2[ \t]*$/gmu;

const utf8Bytes = (text: string): number => Buffer.byteLength(text, "utf8");

export function estimatedHtmlBytes(page: string): number {
  const code = [...page.matchAll(fence)].reduce((sum, match) => sum + utf8Bytes(match[3] ?? ""), 0);
  return Math.round(baseBytes + codeByteCost * code + proseByteCost * (utf8Bytes(page) - code));
}

export function oversizedPage(file: string, page: string): Finding[] {
  const estimate = estimatedHtmlBytes(page);
  if (estimate <= htmlBudget) return [];
  const megabytes = (estimate / 1_000_000).toFixed(2);
  return [{ file, line: 1, message: `served HTML near ${megabytes} MB, over the ${htmlBudget / 1_000_000} MB budget; split the page by topic` }];
}

// Rendered visible text nodes grow with prose blocks, inline markup, headings (which also render
// in the page outline), and syntax-highlighted code tokens. Fitted against live docs pages
// (R^2 = 0.99); the 900-node ceiling keeps every page under crawler content-size limits.
export const textNodeBudget = 900;
const chromeTextNodes = 111.28;
const proseNodeCost = 0.985;
const headingOutlineCost = 2.885;
const jsonTokenCost = 0.931;
const bashTokenCost = 0.769;
const codeTokenCost = 0.535;
const plainCodeLineCost = 0.969;

const fencedWithLang = /^( *)(`{3,}|~{3,})([^\n]*)\n([^]*?)^\1\2[ \t]*$/gmu;
const inlineMarkup = /`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\n]+\)/gu;
const jsonToken = /"[^"\n]*"|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?|[{}[\]:,]/gu;
const bashToken = /"[^"\n]*"|'[^'\n]*'|\\\n?|\S+/gu;
const codeToken = /"|'|\$[A-Za-z_][A-Za-z0-9_]*|[A-Za-z_][A-Za-z0-9_]*|\d+(?:\.\d+)?|->|=>|::|[{}()[\].,:;=<>/+-]/gu;
const tableSeparatorCell = /^:?-{3,}:?$/u;
const listItemPrefix = /^(?:[-*+]|\d+\.)\s+(.*)$/u;

function stripFrontmatter(page: string): string {
  if (!page.startsWith("---\n")) return page;
  const end = page.indexOf("\n---\n", 4);
  return end === -1 ? page : page.slice(end + 5);
}

// Mintlify renders only the first code block of a <CodeGroup> in static HTML.
function keepFirstCodeGroupBlock(body: string): string {
  let out = "";
  let cursor = 0;
  while (cursor < body.length) {
    const start = body.indexOf("<CodeGroup", cursor);
    if (start === -1) return out + body.slice(cursor);
    const openEnd = body.indexOf(">", start);
    const close = body.indexOf("</CodeGroup>", start);
    if (openEnd === -1 || close === -1) return out + body.slice(cursor);
    out += body.slice(cursor, start);
    const inner = body.slice(openEnd + 1, close);
    const firstFence = new RegExp(fencedWithLang.source, "mu").exec(inner);
    if (firstFence) out += firstFence[0];
    cursor = close + "</CodeGroup>".length;
  }
  return out;
}

function countInlineTextNodes(text: string): number {
  let count = 0;
  let last = 0;
  for (const match of text.matchAll(inlineMarkup)) {
    if (text.slice(last, match.index).trim() !== "") count += 1;
    count += 1;
    last = match.index + match[0].length;
  }
  if (text.slice(last).trim() !== "") count += 1;
  return count;
}

function headingInnerText(line: string): string | undefined {
  if (!line.startsWith("<h") || line.length < 9) return undefined;
  const level = line[2];
  if (level === undefined || level < "2" || level > "6") return undefined;
  const closeTag = `</h${level}>`;
  if (!line.endsWith(closeTag)) return undefined;
  const openEnd = line.indexOf(">");
  if (openEnd === -1) return undefined;
  let inner = line.slice(openEnd + 1, line.length - closeTag.length);
  if (inner.startsWith("<span ") && inner.endsWith("</span>")) {
    const spanEnd = inner.indexOf(">");
    if (spanEnd !== -1) inner = inner.slice(spanEnd + 1, inner.length - "</span>".length);
  }
  return inner;
}

export function estimatedVisibleTextNodes(page: string): number {
  const body = keepFirstCodeGroupBlock(stripFrontmatter(page));
  let jsonTokens = 0;
  let bashTokens = 0;
  let codeTokens = 0;
  let plainLines = 0;

  const prose = body.replaceAll(fencedWithLang, (_full, _indent: string, _tick: string, info: string, content: string) => {
    const lang = (info.trim().split(/\s+/u)[0] ?? "").toLowerCase();
    const lines = content.split("\n").filter((line) => line.trim() !== "");
    if (lang === "" || lang === "text" || lang === "txt") {
      plainLines += lines.length;
    } else if (lang === "json" || lang === "jsonc") {
      for (const line of lines) jsonTokens += [...line.matchAll(jsonToken)].length;
    } else if (lang === "bash" || lang === "sh" || lang === "shell" || lang === "zsh") {
      for (const line of lines) bashTokens += [...line.matchAll(bashToken)].length;
    } else {
      for (const line of lines) codeTokens += [...line.matchAll(codeToken)].length;
    }
    return "\n";
  });

  let proseNodes = 0;
  let headings = 0;
  const paragraph: string[] = [];
  const flushParagraph = (): void => {
    if (paragraph.length === 0) return;
    proseNodes += countInlineTextNodes(paragraph.join(" "));
    paragraph.length = 0;
  };

  for (const rawLine of prose.split("\n")) {
    const line = rawLine.trim();
    if (line === "") {
      flushParagraph();
      continue;
    }
    if (line.startsWith("|") && line.endsWith("|")) {
      flushParagraph();
      const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
      if (!cells.every((cell) => tableSeparatorCell.test(cell))) {
        for (const cell of cells) proseNodes += countInlineTextNodes(cell);
      }
      continue;
    }
    const headingText = headingInnerText(line);
    if (headingText !== undefined) {
      flushParagraph();
      headings += 1;
      proseNodes += countInlineTextNodes(headingText);
      continue;
    }
    if (line.startsWith("<Step ") && line.includes('title="')) {
      flushParagraph();
      proseNodes += 1;
      continue;
    }
    if (line.startsWith("<") && line.endsWith(">")) {
      flushParagraph();
      continue;
    }
    const item = listItemPrefix.exec(line);
    if (item?.[1] !== undefined) {
      flushParagraph();
      paragraph.push(item[1]);
      continue;
    }
    paragraph.push(line);
  }
  flushParagraph();

  return Math.round(
    chromeTextNodes +
      proseNodeCost * proseNodes +
      headingOutlineCost * headings +
      jsonTokenCost * jsonTokens +
      bashTokenCost * bashTokens +
      codeTokenCost * codeTokens +
      plainCodeLineCost * plainLines,
  );
}

export function tooManyTextNodes(file: string, page: string): Finding[] {
  const estimate = estimatedVisibleTextNodes(page);
  if (estimate <= textNodeBudget) return [];
  return [{ file, line: 1, message: `estimated ${estimate} visible text nodes, over the ${textNodeBudget}-node budget; split or tighten the page` }];
}

// Mintlify renders 10 chrome landmarks (header, nav, main, footer) and adds <div> wrappers for
// every code block, step, card, accordion, table, and callout. Fitted against all 74 live docs
// routes (R^2 = 0.9997, max error 3 divs). Wrapping top-level sections in <section> keeps every
// page above the 3.1% landmark-to-container floor.
export const minLandmarkRatio = 0.031;
const chromeLandmarks = 10;
const guidesBaseDivs = 177;
const referenceBaseDivs = 155;
const codeBlockDivs = 8;
const stepDivs = 7.5;
const cardDivs = 6;
const accordionDivs = 4;
const tableDivs = 4;
const calloutDivs = 3;

const codeGroupBlock = /<CodeGroup\b[\s\S]*?<\/CodeGroup>/gu;
const stepTag = /<Step\b/gu;
const cardTag = /<Card\b/gu;
const accordionTag = /<Accordion\b/gu;
const calloutTag = /<(?:Note|Warning|Tip|Info)\b/gu;
const sectionTag = /<section\b/gu;
const tableDividerLine = /^\|[\s:|-]+\|$/gmu;

function isReferencePage(file: string): boolean {
  const normalized = file.replaceAll("\\", "/");
  return normalized.startsWith("reference/") || normalized.includes("/reference/");
}

export function estimatedRenderedDivs(file: string, page: string): number {
  const body = stripFrontmatter(page);
  const withoutCodeGroups = body.replaceAll(codeGroupBlock, "");
  const codeBlocks = [...withoutCodeGroups.matchAll(fence)].length;
  const proseOnly = body.replaceAll(fence, "");
  const steps = [...proseOnly.matchAll(stepTag)].length;
  const cards = [...proseOnly.matchAll(cardTag)].length;
  const accordions = [...proseOnly.matchAll(accordionTag)].length;
  const callouts = [...proseOnly.matchAll(calloutTag)].length;
  const tables = [...proseOnly.matchAll(tableDividerLine)].length;
  const base = isReferencePage(file) ? referenceBaseDivs : guidesBaseDivs;
  return Math.round(
    base +
      codeBlockDivs * codeBlocks +
      stepDivs * steps +
      cardDivs * cards +
      accordionDivs * accordions +
      tableDivs * tables +
      calloutDivs * callouts,
  );
}

export function estimatedLandmarkRatio(file: string, page: string): number {
  const proseOnly = stripFrontmatter(page).replaceAll(fence, "");
  const landmarks = chromeLandmarks + [...proseOnly.matchAll(sectionTag)].length;
  const divs = estimatedRenderedDivs(file, page);
  return landmarks / (landmarks + divs);
}

export function lowSemanticHtml(file: string, page: string): Finding[] {
  const ratio = estimatedLandmarkRatio(file, page);
  if (ratio >= minLandmarkRatio) return [];
  const pct = (ratio * 100).toFixed(2);
  const floorPct = (minLandmarkRatio * 100).toFixed(1);
  return [{ file, line: 1, message: `estimated semantic landmark ratio ${pct}%, under the ${floorPct}% floor; wrap page sections in <section>` }];
}

// Guards non-English pages against language-detection drift when English code examples outweigh
// localized prose inside the first 10,000 visible characters that language detectors sample.
const nonEnglishLocales: ReadonlySet<string> = new Set([
  "ar", "de", "es", "fr", "id", "it", "ja", "ko", "nl", "pl", "pt-BR", "tr", "vi", "zh-Hans",
]);

const stopwords: Readonly<Record<string, ReadonlySet<string>>> = Object.fromEntries(
  Object.entries({
    en: "the and of to is for that with you your this are from when each which it on be can not or an by as how what",
    de: "der die und das ist mit für nicht auf ein eine den dem des sie wird werden oder wenn auch sich bei von zu im ihr ihre können sind",
    fr: "le les et des est pour une du dans que qui pas vous votre sur avec au aux ce cette sont par ou ne plus",
    es: "el los las y del es para que con por su sus como al lo cuando cada puede una",
    pt: "os as do dos das é para uma um que com não em na seu sua ou ao por quando cada você",
    it: "il lo gli le è per che con non del della dei delle di nel nella al alla ogni quando puoi",
    nl: "het een van op te dat niet voor met zijn je jouw wordt worden aan bij als ook naar uw elke",
    pl: "w na z się nie do jest to że dla jak lub po od są oraz przez ten ta czy każdy może",
    tr: "ve bir bu için ile olarak daha gibi ya veya her olan değil sonra kadar siz sizin nasıl",
    id: "dan yang di untuk dengan ini dari ke tidak atau dalam akan pada anda adalah bisa setiap saat jika juga",
    vi: "của và là các được cho trong với này không một những khi có để người từ bạn đến theo",
  }).map(([lang, words]) => [lang, new Set(words.split(" "))]),
);

const languageWindowChars = 10_000;
const frontmatterTitleDesc = /^(?:title|description):\s*"([^"]*)"/gmu;
const urlPattern = /https?:\/\/\S+/gu;
const htmlTagPattern = /<[^>]+>/gu;
const wordPattern = /[\p{L}]+/gu;
const arabicPattern = /\p{Script=Arabic}/gu;
const hangulPattern = /\p{Script=Hangul}/gu;
const kanaPattern = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const hanPattern = /\p{Script=Han}/gu;

function pageLocale(file: string): string | undefined {
  const first = file.replaceAll("\\", "/").split("/")[0] ?? "";
  return nonEnglishLocales.has(first) ? first : undefined;
}

export function detectedSourceLanguage(page: string): string {
  const headEnd = page.startsWith("---\n") ? page.indexOf("\n---\n", 4) : -1;
  const head = headEnd === -1 ? "" : page.slice(0, headEnd);
  const metaText = [...head.matchAll(frontmatterTitleDesc)].map((m) => m[1] ?? "").join(" ");
  const body = keepFirstCodeGroupBlock(stripFrontmatter(page))
    .replaceAll(urlPattern, " ")
    .replaceAll(htmlTagPattern, " ");
  const sample = `${metaText} ${body}`.replaceAll(/\s+/gu, " ").trim().slice(0, languageWindowChars);

  const words = [...sample.toLowerCase().matchAll(wordPattern)].map((m) => m[0]);
  const weights: [string, number][] = Object.entries(stopwords).map(([lang, set]) => {
    let hits = 0;
    for (const word of words) if (set.has(word)) hits += 1;
    return [lang, hits / 0.35];
  });
  const arabic = [...sample.matchAll(arabicPattern)].length;
  const hangul = [...sample.matchAll(hangulPattern)].length;
  const kana = [...sample.matchAll(kanaPattern)].length;
  const han = [...sample.matchAll(hanPattern)].length;
  weights.push(["ar", arabic / 4.5]);
  weights.push(["ko", hangul / 2.5]);
  if (kana >= 0.15 * (kana + han)) {
    weights.push(["ja", (kana + han) / 2.5]);
  } else {
    weights.push(["zh", han / 1.7]);
  }
  weights.sort(([, a], [, b]) => b - a);
  const top = weights[0];
  return top !== undefined && top[1] >= 20 ? top[0] : "";
}

export function nonEnglishLanguageDrift(file: string, page: string): Finding[] {
  const locale = pageLocale(file);
  if (locale === undefined) return [];
  const expected = locale.split("-")[0]?.toLowerCase() ?? locale;
  const detected = detectedSourceLanguage(page);
  if (detected === "" || detected === expected) return [];
  return [
    {
      file,
      line: 1,
      message: `declared locale ${locale} reads as ${detected} in the first ${languageWindowChars} characters; move or add localized prose above code examples`,
    },
  ];
}

export const minDescriptionGraphemes = 120;
export const maxEnglishTitleGraphemes = 50;
export const maxDescriptionGraphemes = 160;
export const minEnglishInlinks = 2;
export const minEnglishProseWords = 400;
const markdownLinkLabel = /\[([^\]]+)\]\([^)]+\)/gu;
const proseWordPattern = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/gu;
const graphemeSegmenter = new Intl.Segmenter("und", { granularity: "grapheme" });
const frontmatterBlock = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;
const frontmatterTitleLine = /^title:[ \t]*(.*)$/mu;
const frontmatterDescriptionLine = /^description:[ \t]*(.*)$/mu;

export function graphemeLength(text: string): number {
  let count = 0;
  for (const _ of graphemeSegmenter.segment(text)) count += 1;
  return count;
}

function parseYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return typeof parsed === "string" ? parsed : trimmed.slice(1, -1);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replaceAll("''", "'");
  }
  return trimmed;
}

function frontmatterField(page: string, pattern: RegExp): { readonly value: string; readonly line: number } | undefined {
  const block = frontmatterBlock.exec(page);
  if (block?.[1] === undefined) return undefined;
  const match = pattern.exec(block[1]);
  if (match?.[1] === undefined) return undefined;
  const headOffset = page.indexOf("\n") + 1;
  return { value: parseYamlScalar(match[1]), line: lineAt(page, headOffset + match.index) };
}

export function bareUrlsInDescription(file: string, page: string): Finding[] {
  const description = frontmatterField(page, frontmatterDescriptionLine);
  if (description === undefined || !/https?:\/\//iu.test(description.value)) return [];
  return [
    {
      file,
      line: description.line,
      message:
        "frontmatter description contains a bare URL; Mintlify auto-links it into an unanchored or broken page link (name the service in prose and keep the exact URL in backticks in the page body)",
    },
  ];
}

export function shortMetaDescription(file: string, page: string): Finding[] {
  const description = frontmatterField(page, frontmatterDescriptionLine);
  if (description === undefined) {
    return [{ file, line: 1, message: `missing frontmatter description; write at least ${minDescriptionGraphemes} graphemes` }];
  }
  const count = graphemeLength(description.value);
  if (count >= minDescriptionGraphemes) return [];
  return [
    {
      file,
      line: description.line,
      message: `frontmatter description has ${count} graphemes, under the ${minDescriptionGraphemes}-grapheme floor; expand it with concrete facts from the page`,
    },
  ];
}

export function englishProseWordCount(page: string): number {
  const stripped = stripFrontmatter(page)
    .replaceAll(fence, " ")
    .replaceAll(htmlTagPattern, " ")
    .replaceAll(markdownLinkLabel, "$1");
  return [...stripped.matchAll(proseWordPattern)].length;
}

export function thinEnglishPage(file: string, page: string): Finding[] {
  if (pageLocale(file) !== undefined) return [];
  const words = englishProseWordCount(page);
  if (words >= minEnglishProseWords) return [];
  return [
    {
      file,
      line: 1,
      message: `English page has ${words} prose words (excluding frontmatter and code blocks), under the ${minEnglishProseWords}-word floor; expand it with concrete guidance or consolidate thin stubs`,
    },
  ];
}

export function englishTitleLength(file: string, page: string): Finding[] {
  if (pageLocale(file) !== undefined) return [];
  const title = frontmatterField(page, frontmatterTitleLine);
  if (title === undefined || title.value === "") {
    return [{ file, line: 1, message: `missing frontmatter title; write at most ${maxEnglishTitleGraphemes} graphemes` }];
  }
  const count = graphemeLength(title.value);
  if (count <= maxEnglishTitleGraphemes) return [];
  return [
    {
      file,
      line: title.line,
      message: `English frontmatter title has ${count} graphemes, over the ${maxEnglishTitleGraphemes}-grapheme cap (rendered title with " - LogBrew" exceeds 60 graphemes)`,
    },
  ];
}

const guidePagePattern = /^(?:[^/]+\/)?guides\/[^/]+\.mdx$/u;
const trailingBrandTitle = /logbrew[\s\p{P}]*$/iu;

// Mintlify appends " - LogBrew" to every page's HTML <title>, so a guide title ending with
// "LogBrew" renders as a duplicate "... LogBrew - LogBrew" suffix in search results.
export function trailingBrandInGuideTitle(file: string, page: string): Finding[] {
  const normalized = file.replaceAll("\\", "/");
  if (!guidePagePattern.test(normalized)) return [];
  const title = frontmatterField(page, frontmatterTitleLine);
  if (title === undefined || !trailingBrandTitle.test(title.value)) return [];
  return [
    {
      file,
      line: title.line,
      message:
        'guide frontmatter title ends with "LogBrew"; Mintlify appends " - LogBrew" automatically, which produces a duplicate brand suffix',
    },
  ];
}

export function longMetaDescription(file: string, page: string): Finding[] {
  const description = frontmatterField(page, frontmatterDescriptionLine);
  if (description === undefined) return [];
  const count = graphemeLength(description.value);
  if (count <= maxDescriptionGraphemes) return [];
  return [
    {
      file,
      line: description.line,
      message: `frontmatter description has ${count} graphemes, over the ${maxDescriptionGraphemes}-grapheme cap; shorten it so search snippets stay complete`,
    },
  ];
}

export function docsConfigDescription(raw: string): Finding[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isRecord(parsed) || typeof parsed["description"] !== "string" || parsed["description"].trim() === "") {
    return [
      {
        file: "docs.json",
        line: 1,
        message: `missing docs.json description; write ${minDescriptionGraphemes}-${maxDescriptionGraphemes} graphemes`,
      },
    ];
  }
  const count = graphemeLength(parsed["description"]);
  const lineMatch = /^ {2}"description":/mu.exec(raw) ?? /"description":/u.exec(raw);
  const line = lineMatch ? lineAt(raw, lineMatch.index) : 1;
  if (count < minDescriptionGraphemes) {
    return [
      {
        file: "docs.json",
        line,
        message: `docs.json description has ${count} graphemes, under the ${minDescriptionGraphemes}-grapheme floor`,
      },
    ];
  }
  if (count > maxDescriptionGraphemes) {
    return [
      {
        file: "docs.json",
        line,
        message: `docs.json description has ${count} graphemes, over the ${maxDescriptionGraphemes}-grapheme cap`,
      },
    ];
  }
  return [];
}

export function underlinkedEnglishPages(pages: ReadonlyMap<string, string>): Finding[] {
  const english = new Map<string, { readonly file: string; readonly content: string }>();
  for (const [rawFile, content] of pages) {
    const file = rawFile.replaceAll("\\", "/");
    if (pageLocale(file) !== undefined || !file.endsWith(".mdx")) continue;
    english.set(file.replace(/\.mdx$/u, ""), { file, content });
  }
  const inlinks = new Map<string, Set<string>>();
  for (const slug of english.keys()) inlinks.set(slug, new Set());
  for (const [sourceSlug, { content }] of english) {
    const prose = stripFrontmatter(content).replaceAll(fence, "");
    for (const match of prose.matchAll(linkPattern)) {
      const rawTarget = match[1] ?? match[2] ?? "";
      const clean = (rawTarget.replace(docsOrigin, "").split(/[?#]/u)[0] ?? "").replace(/(.)\/$/u, "$1");
      if (!clean.startsWith("/")) continue;
      const targetSlug = clean === "/" ? "introduction" : clean.slice(1);
      if (targetSlug !== sourceSlug) inlinks.get(targetSlug)?.add(sourceSlug);
    }
  }
  return [...english.entries()]
    .toSorted(([, left], [, right]) => left.file.localeCompare(right.file))
    .flatMap(([slug, { file }]) => {
      const count = inlinks.get(slug)?.size ?? 0;
      if (count >= minEnglishInlinks) return [];
      return [
        {
          file,
          line: 1,
          message: `English page /${slug} has ${count} incoming internal link(s) from other English pages, under the ${minEnglishInlinks}-link floor; link it from related English pages`,
        },
      ];
    });
}

const headingOrFence = /^( *)(`{3,}|~{3,})[^\n]*\n[^]*?^\1\2[ \t]*$|^(#{1,6})[ \t]+(.*)$/gmu;

export function markdownHeadings(file: string, page: string): Finding[] {
  return [...page.matchAll(headingOrFence)].flatMap((match) => {
    const level = match[3]?.length;
    if (level === undefined) return [];
    const html = `<h${level} noAnchor>${(match[4] ?? "").trim()}</h${level}>`;
    return [{ file, line: lineAt(page, match.index), message: `Markdown heading gets a heading link with no text; write ${html}` }];
  });
}

function mdxFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith(".") || entry.name === "node_modules") return [];
    const path = join(folder, entry.name);
    return entry.isDirectory() ? mdxFiles(path) : entry.name.endsWith(".mdx") ? [path] : [];
  });
}

export function collapsedNavigationGroups(raw: string): Finding[] {
  return [...raw.matchAll(/"expanded":\s*false\b/gu)].map((match) => ({
    file: "docs.json",
    line: lineAt(raw, match.index),
    message: 'collapsed navigation group hides links from crawlers; set "expanded": true',
  }));
}

export type NavNode = string | { readonly pages?: readonly NavNode[]; readonly groups?: readonly NavNode[] };
export type LanguageNav = { readonly language: string; readonly tabs?: readonly { readonly groups?: readonly NavNode[] }[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseNavNodes(raw: unknown): readonly NavNode[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const nodes: NavNode[] = [];
  for (const item of raw) {
    if (typeof item === "string") {
      nodes.push(item);
    } else if (isRecord(item)) {
      const groups = parseNavNodes(item["groups"]);
      const pages = parseNavNodes(item["pages"]);
      nodes.push({
        ...(groups ? { groups } : {}),
        ...(pages ? { pages } : {}),
      });
    }
  }
  return nodes;
}

export function parseDocsConfig(raw: unknown): {
  readonly redirects: readonly { readonly source: string }[];
  readonly languages: readonly LanguageNav[];
} {
  if (!isRecord(raw)) return { redirects: [], languages: [] };
  const redirects: { readonly source: string }[] = [];
  if (Array.isArray(raw["redirects"])) {
    for (const item of raw["redirects"]) {
      if (isRecord(item) && typeof item["source"] === "string") {
        redirects.push({ source: item["source"] });
      }
    }
  }
  const languages: LanguageNav[] = [];
  if (isRecord(raw["navigation"]) && Array.isArray(raw["navigation"]["languages"])) {
    for (const entry of raw["navigation"]["languages"]) {
      if (!isRecord(entry) || typeof entry["language"] !== "string") continue;
      const tabs: { readonly groups?: readonly NavNode[] }[] = [];
      if (Array.isArray(entry["tabs"])) {
        for (const tab of entry["tabs"]) {
          if (!isRecord(tab)) continue;
          const groups = parseNavNodes(tab["groups"]);
          tabs.push(groups ? { groups } : {});
        }
      }
      languages.push({ language: entry["language"], tabs });
    }
  }
  return { redirects, languages };
}

export function collectPages(nodes: readonly NavNode[] | undefined): string[] {
  const collected: string[] = [];
  for (const node of nodes ?? []) {
    if (typeof node === "string") {
      collected.push(node);
    } else {
      collected.push(...collectPages(node.groups), ...collectPages(node.pages));
    }
  }
  return collected;
}

// Mintlify renders Markdown links in static HTML and hydrates <Card href> on the client, so
// secondary-tab pages need Markdown links on introduction.mdx to stay within 3 clicks.
export function deepTabPages(languages: readonly LanguageNav[] | undefined, intro: string): Finding[] {
  const english = languages?.find(({ language }) => language === "en");
  const secondaryPages = (english?.tabs ?? []).slice(1).flatMap((tab) => collectPages(tab.groups));
  const prose = intro.replaceAll(fence, "");
  const linked = new Set([...prose.matchAll(/\]\(\/([^)#?\s]+)/gu)].map((match) => match[1] ?? ""));
  return secondaryPages
    .filter((page) => !linked.has(page))
    .map((page) => ({
      file: "introduction.mdx",
      line: 1,
      message: `/${page}: secondary-tab page needs a Markdown link in introduction.mdx to stay within 3 clicks`,
    }));
}

// Mintlify builds llms.txt, _llms/<locale>/*.txt, and sitemap.xml from docs.json navigation.
// Any .mdx file absent from navigation still serves HTTP 200 but disappears from agent indexes.
export function unindexedNavigationPages(
  languages: readonly LanguageNav[] | undefined,
  files: readonly string[],
): Finding[] {
  const findings: Finding[] = [];
  const diskPages = new Set(files.map((file) => file.replaceAll("\\", "/").replace(/\.mdx$/u, "")));
  const navByLocale = new Map<string, Set<string>>();
  for (const entry of languages ?? []) {
    const seen = new Set<string>();
    const pages = (entry.tabs ?? []).flatMap((tab) => collectPages(tab.groups));
    for (const page of pages) {
      if (seen.has(page)) {
        findings.push({
          file: "docs.json",
          line: 1,
          message: `${page}: duplicate page in docs.json navigation for ${entry.language}`,
        });
      } else {
        seen.add(page);
      }
      if (!diskPages.has(page)) {
        findings.push({
          file: "docs.json",
          line: 1,
          message: `${page}: listed in docs.json navigation for ${entry.language} but ${page}.mdx does not exist`,
        });
      }
    }
    navByLocale.set(entry.language, seen);
  }
  for (const file of files) {
    const normalized = file.replaceAll("\\", "/");
    const slug = normalized.replace(/\.mdx$/u, "");
    const locale = pageLocale(normalized) ?? "en";
    if (!navByLocale.get(locale)?.has(slug)) {
      findings.push({
        file: normalized,
        line: 1,
        message: `${slug}: page is missing from docs.json navigation for ${locale}; Mintlify omits it from llms.txt and _llms/${locale}/`,
      });
    }
  }
  return findings;
}

const allowedMdxTags: ReadonlySet<string> = new Set([
  // Mintlify components
  "Accordion", "AccordionGroup", "Badge", "Callout", "Card", "CardGroup", "Check", "CodeGroup",
  "Color", "Column", "Columns", "Danger", "Expandable", "Frame", "Icon", "Info", "Note", "Panel",
  "ParamField", "RequestExample", "ResponseExample", "ResponseField", "Step", "Steps", "Tab",
  "Tabs", "Tile", "Tip", "Tooltip", "Tree", "Update", "View", "Warning",
  // Standard HTML tags
  "a", "abbr", "article", "aside", "b", "blockquote", "br", "button", "caption", "code", "col",
  "colgroup", "dd", "del", "details", "dfn", "div", "dl", "dt", "em", "figcaption", "figure",
  "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "i", "iframe", "img", "input",
  "ins", "kbd", "label", "li", "main", "mark", "nav", "ol", "p", "path", "picture", "pre", "q",
  "s", "samp", "section", "small", "source", "span", "strong", "sub", "summary", "sup", "svg",
  "table", "tbody", "td", "tfoot", "th", "thead", "time", "tr", "u", "ul", "var", "video",
]);

const mdxVoidTags: ReadonlySet<string> = new Set(["br", "col", "hr", "img", "input", "source"]);
const fenceOpenPattern = /^[ \t]*(`{3,}|~{3,})/u;
const jsxTagHeadPattern = /<\/?([A-Za-z_$][A-Za-z0-9_.:-]*)(?=[\s/>]|$)/uy;

function findClosingTicks(text: string, from: number, tickLen: number): number {
  let cursor = from;
  while (cursor < text.length) {
    const ch = text[cursor];
    if (ch === "\n" && text[cursor + 1] === "\n") return -1;
    if (ch === "`") {
      let run = 0;
      while (text[cursor + run] === "`") run += 1;
      if (run === tickLen) return cursor + run;
      cursor += run;
      continue;
    }
    cursor += 1;
  }
  return -1;
}

function scanValidJsxTagEnd(text: string, start: number): { readonly end: number; readonly lines: number; readonly selfClosing: boolean } {
  let cursor = start;
  let lines = 0;
  let quote = "";
  let braceDepth = 0;
  while (cursor < text.length) {
    const ch = text[cursor];
    if (ch === "\n") lines += 1;
    if (quote !== "") {
      if (ch === "\\" && cursor + 1 < text.length) {
        if (text[cursor + 1] === "\n") lines += 1;
        cursor += 2;
        continue;
      }
      if (ch === quote) quote = "";
      cursor += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "{") {
      braceDepth += 1;
    } else if (ch === "}" && braceDepth > 0) {
      braceDepth -= 1;
    } else if (ch === ">" && braceDepth === 0) {
      let prev = cursor - 1;
      while (prev > start && (text[prev] === " " || text[prev] === "\t")) prev -= 1;
      return { end: cursor + 1, lines, selfClosing: text[prev] === "/" };
    }
    cursor += 1;
  }
  return { end: -1, lines, selfClosing: false };
}

function countNewlines(text: string, from: number, to: number): number {
  let count = 0;
  for (let idx = from; idx < to; idx += 1) {
    if (text[idx] === "\n") count += 1;
  }
  return count;
}

// Mintlify compiles every .mdx file with MDX (acorn + JSX), so bare <placeholder> tags,
// HTML comments, void HTML tags without `/>`, and unescaped {expressions} outside code blocks,
// inline code, and valid JSX/HTML tags break deployment or fail at render time.
export function unescapedMdxSyntax(file: string, page: string): Finding[] {
  const findings: Finding[] = [];
  let cursor = 0;
  let line = 1;
  if (page.startsWith("---\n") || page.startsWith("---\r\n")) {
    const fm = frontmatterBlock.exec(page);
    if (fm !== null) {
      cursor = fm[0].length;
      line = countNewlines(page, 0, cursor) + 1;
    }
  }

  let atLineStart = true;
  while (cursor < page.length) {
    if (atLineStart) {
      const lineEnd = page.indexOf("\n", cursor);
      const lineText = lineEnd === -1 ? page.slice(cursor) : page.slice(cursor, lineEnd);
      const openFence = fenceOpenPattern.exec(lineText);
      const marker = openFence?.[1];
      if (marker !== undefined) {
        const fenceChar = marker[0] ?? "`";
        const fenceLen = marker.length;
        cursor = lineEnd === -1 ? page.length : lineEnd + 1;
        line += 1;
        while (cursor < page.length) {
          const nextEnd = page.indexOf("\n", cursor);
          const candidate = (nextEnd === -1 ? page.slice(cursor) : page.slice(cursor, nextEnd)).trim();
          cursor = nextEnd === -1 ? page.length : nextEnd + 1;
          line += 1;
          if (candidate.length >= fenceLen && candidate === fenceChar.repeat(candidate.length)) {
            break;
          }
        }
        atLineStart = true;
        continue;
      }
    }

    const ch = page[cursor];
    if (ch === "\\" && cursor + 1 < page.length) {
      if (page[cursor + 1] === "\n") {
        line += 1;
        atLineStart = true;
      } else {
        atLineStart = false;
      }
      cursor += 2;
      continue;
    }

    if (ch === "`") {
      let tickLen = 0;
      while (page[cursor + tickLen] === "`") tickLen += 1;
      const close = findClosingTicks(page, cursor + tickLen, tickLen);
      if (close !== -1) {
        line += countNewlines(page, cursor, close);
        cursor = close;
      } else {
        cursor += tickLen;
      }
      atLineStart = false;
      continue;
    }

    if (ch === "<") {
      if (page.startsWith("<!--", cursor)) {
        findings.push({
          file,
          line,
          message: "HTML comment <!-- ... --> breaks MDX parsing; remove it or move it into a fenced code block",
        });
        const commentEnd = page.indexOf("-->", cursor + 4);
        if (commentEnd !== -1) {
          line += countNewlines(page, cursor, commentEnd + 3);
          cursor = commentEnd + 3;
        } else {
          cursor += 4;
        }
        atLineStart = false;
        continue;
      }
      if (page.startsWith("<>", cursor) || page.startsWith("</>", cursor)) {
        const token = page.startsWith("</>", cursor) ? "</>" : "<>";
        findings.push({
          file,
          line,
          message: `unescaped ${token} breaks MDX parsing; wrap it in backticks`,
        });
        cursor += token.length;
        atLineStart = false;
        continue;
      }
      jsxTagHeadPattern.lastIndex = cursor;
      const tagMatch = jsxTagHeadPattern.exec(page);
      const tagName = tagMatch?.[1];
      if (tagMatch !== null && tagName !== undefined) {
        if (!allowedMdxTags.has(tagName)) {
          const closeBracket = page.indexOf(">", cursor + tagMatch[0].length);
          const lineBreak = page.indexOf("\n", cursor);
          const endIdx =
            closeBracket !== -1 && (lineBreak === -1 || closeBracket < lineBreak)
              ? closeBracket + 1
              : cursor + tagMatch[0].length;
          const token = page.slice(cursor, endIdx);
          findings.push({
            file,
            line,
            message: `unescaped ${token} breaks MDX parsing; wrap it in backticks`,
          });
          cursor = endIdx;
          atLineStart = false;
          continue;
        }
        const tagEnd = scanValidJsxTagEnd(page, cursor + tagMatch[0].length);
        if (tagEnd.end === -1) {
          findings.push({
            file,
            line,
            message: `unclosed <${tagName}> tag breaks MDX parsing`,
          });
          cursor += tagMatch[0].length;
        } else {
          const isClosing = page[cursor + 1] === "/";
          if (!isClosing && mdxVoidTags.has(tagName) && !tagEnd.selfClosing) {
            findings.push({
              file,
              line,
              message: `void HTML tag <${tagName}> must be self-closing (<${tagName} />) in MDX`,
            });
          }
          line += tagEnd.lines;
          cursor = tagEnd.end;
        }
        atLineStart = false;
        continue;
      }
    }

    if (ch === "{") {
      const lineEnd = page.indexOf("\n", cursor);
      const searchEnd = lineEnd === -1 ? page.length : lineEnd;
      let depth = 0;
      let closeBrace = -1;
      for (let idx = cursor; idx < searchEnd; idx += 1) {
        if (page[idx] === "{") depth += 1;
        else if (page[idx] === "}") {
          depth -= 1;
          if (depth === 0) {
            closeBrace = idx;
            break;
          }
        }
      }
      const endIdx = closeBrace !== -1 ? closeBrace + 1 : cursor + 1;
      const token = page.slice(cursor, endIdx);
      findings.push({
        file,
        line,
        message: `unescaped ${token} is parsed as an MDX expression; wrap it in backticks`,
      });
      cursor = endIdx;
      atLineStart = false;
      continue;
    }

    if (ch === "}") {
      findings.push({
        file,
        line,
        message: "unescaped } breaks MDX parsing; wrap it in backticks",
      });
      cursor += 1;
      atLineStart = false;
      continue;
    }

    if (ch === "\n") {
      line += 1;
      atLineStart = true;
    } else if (ch !== " " && ch !== "\t") {
      atLineStart = false;
    }
    cursor += 1;
  }
  return findings;
}

export function findingsInRepository(root: string): { pages: number; findings: Finding[] } {
  const raw = readFileSync(join(root, "docs.json"), "utf8");
  const parsed: unknown = JSON.parse(raw);
  const config = parseDocsConfig(parsed);
  const redirects = new Set(config.redirects.map(({ source }) => source));
  const files = mdxFiles(root);
  const relativeFiles = files.map((path) => relative(root, path));
  const englishPages = new Map<string, string>();
  const findings = files.flatMap((path, index) => {
    const file = relativeFiles[index] ?? relative(root, path);
    const page = readFileSync(path, "utf8");
    if (pageLocale(file) === undefined) englishPages.set(file, page);
    return [
      ...redirectLinks(file, page, redirects),
      ...oversizedPage(file, page),
      ...tooManyTextNodes(file, page),
      ...lowSemanticHtml(file, page),
      ...nonEnglishLanguageDrift(file, page),
      ...englishTitleLength(file, page),
      ...trailingBrandInGuideTitle(file, page),
      ...thinEnglishPage(file, page),
      ...shortMetaDescription(file, page),
      ...longMetaDescription(file, page),
      ...bareUrlsInDescription(file, page),
      ...markdownHeadings(file, page),
      ...unescapedMdxSyntax(file, page),
    ];
  });
  const intro = readFileSync(join(root, "introduction.mdx"), "utf8");
  const configFindings = [
    ...redirectLinksInConfig(raw, redirects),
    ...literalParameterSources(raw),
    ...collapsedNavigationGroups(raw),
    ...docsConfigDescription(raw),
    ...deepTabPages(config.languages, intro),
    ...unindexedNavigationPages(config.languages, relativeFiles),
    ...underlinkedEnglishPages(englishPages),
  ];
  return { pages: files.length, findings: [...configFindings, ...findings] };
}

if (import.meta.main) {
  const { pages, findings } = findingsInRepository(join(import.meta.dir, ".."));
  if (findings.length > 0) {
    console.error(
      [
        `Site audit found ${findings.length} problem(s).`,
        ...findings.map(({ file, line, message }) => `${file}:${line} ${message}`),
      ].join("\n"),
    );
    process.exit(1);
  }
  console.log(`site audit ok (${pages} pages and docs.json)`);
}

