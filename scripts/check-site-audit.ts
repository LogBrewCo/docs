// Finds 6 site audit issues in the page sources before they reach the live site:
// - a link that answers with a redirect: the bare LogBrew website root (it answers 307 and sends
//   each visitor to a language page) or the source of a redirect in docs.json;
// - a redirect source that Mintlify matches only as literal text, so each old URL answers 404;
// - a page whose served HTML would be over 2 MB, the limit site audits flag as too large;
// - a page whose rendered visible text nodes exceed the 900-node budget that site audits flag
//   as too much content;
// - a Markdown heading: the theme gives it a heading link with no text, which site audits flag as
//   a link with no anchor text. An HTML heading with noAnchor keeps the same id and outline entry;
// - a collapsed navigation group or secondary-tab page missing from introduction.mdx, which puts
//   localized copies more than 3 clicks from the website home page when JavaScript is off.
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

export function estimatedHtmlBytes(page: string): number {
  const bytes = (text: string): number => Buffer.byteLength(text, "utf8");
  const code = [...page.matchAll(fence)].reduce((sum, match) => sum + bytes(match[3] ?? ""), 0);
  return Math.round(baseBytes + codeByteCost * code + proseByteCost * (bytes(page) - code));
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
const jsonToken = /"[^"\n]*"|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?|[{}\[\]:,]/gu;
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

function collectPages(nodes: readonly NavNode[] | undefined): string[] {
  return (nodes ?? []).flatMap((node) =>
    typeof node === "string" ? [node] : [...collectPages(node.groups), ...collectPages(node.pages)],
  );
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

export function findingsInRepository(root: string): { pages: number; findings: Finding[] } {
  const raw = readFileSync(join(root, "docs.json"), "utf8");
  const config = JSON.parse(raw) as {
    redirects?: { source: string }[];
    navigation?: { languages?: readonly LanguageNav[] };
  };
  const redirects = new Set((config.redirects ?? []).map(({ source }) => source));
  const files = mdxFiles(root);
  const findings = files.flatMap((path) => {
    const file = relative(root, path);
    const page = readFileSync(path, "utf8");
    return [
      ...redirectLinks(file, page, redirects),
      ...oversizedPage(file, page),
      ...tooManyTextNodes(file, page),
      ...markdownHeadings(file, page),
    ];
  });
  const intro = readFileSync(join(root, "introduction.mdx"), "utf8");
  const configFindings = [
    ...redirectLinksInConfig(raw, redirects),
    ...literalParameterSources(raw),
    ...collapsedNavigationGroups(raw),
    ...deepTabPages(config.navigation?.languages, intro),
  ];
  return { pages: files.length, findings: [...configFindings, ...findings] };
}

