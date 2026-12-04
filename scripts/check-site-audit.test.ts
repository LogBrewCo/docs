import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  estimatedHtmlBytes,
  findingsInRepository,
  htmlBudget,
  markdownHeadings,
  oversizedPage,
  redirectLinks,
  redirectLinksInConfig,
} from "./check-site-audit";

const redirects = new Set(["/concepts/logs"]);

test("flags links to the website root and to redirect sources", () => {
  const page = [
    "See [LogBrew](https://logbrew.co).",
    'Open <a href="https://logbrew.co/">the site</a>.',
    "Read [logs](/concepts/logs#levels) and [old logs](https://docs.logbrew.co/concepts/logs/).",
  ].join("\n");
  expect(redirectLinks("page.mdx", page, redirects).map(({ line }) => line)).toEqual([1, 2, 3, 3]);
});

test("passes links to final pages", () => {
  const page = [
    "See [LogBrew](https://logbrew.co/en) and [pricing](https://logbrew.co/en/pricing).",
    "Read [telemetry](/concepts/telemetry), [logs](/concepts/logs-and-errors), and [llms.txt](https://logbrew.co/llms.txt).",
  ].join("\n");
  expect(redirectLinks("page.mdx", page, redirects)).toEqual([]);
});

test("flags the website root in docs.json links", () => {
  const raw = JSON.stringify({ logo: { href: "https://logbrew.co" }, navbar: { links: [{ href: "https://logbrew.co/de" }] } }, null, 2);
  const findings = redirectLinksInConfig(raw, redirects);
  expect(findings).toHaveLength(1);
  expect(findings[0]?.message).toStartWith("https://logbrew.co: the website root answers 307");
});

test("estimates served HTML from code and prose bytes", () => {
  const code = "```json\n" + '{ "a": 1 }\n'.repeat(1000) + "```\n";
  const prose = "Read the response.\n";
  expect(estimatedHtmlBytes(prose)).toBeLessThan(estimatedHtmlBytes(prose + code));
  expect(estimatedHtmlBytes(prose + code) - estimatedHtmlBytes(prose)).toBeGreaterThan(30 * 11_000);
});

test("flags a page over the HTML budget and passes one under it", () => {
  const block = "```json\n" + '{ "key": "value" }\n'.repeat(500) + "```\n\n";
  const small = "# Page\n\n" + block;
  const large = "# Page\n\n" + block.repeat(10);
  expect(estimatedHtmlBytes(small)).toBeLessThan(htmlBudget);
  expect(oversizedPage("small.mdx", small)).toEqual([]);
  expect(oversizedPage("large.mdx", large)).toHaveLength(1);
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

test("every page and docs.json link final URLs, stay under the HTML budget, and use HTML headings", () => {
  const { pages, findings } = findingsInRepository(join(import.meta.dir, ".."));
  expect(pages).toBeGreaterThan(0);
  expect(findings.map(({ file, line, message }) => `${file}:${line} ${message}`)).toEqual([]);
});
