import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

test("root skill.md satisfies the Agent Skills frontmatter contract", () => {
  const skillPath = resolve(import.meta.dir, "..", "skill.md");
  const raw = readFileSync(skillPath, "utf8");
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(raw);
  expect(match).not.toBeNull();
  const frontmatter = match?.[1] ?? "";
  const body = match?.[2] ?? "";

  const nameMatch = /^name:\s*(.+)$/m.exec(frontmatter);
  const name = nameMatch?.[1]?.trim() ?? "";
  expect(name).toBe("log-brew-co");
  expect(name.length).toBeGreaterThan(0);
  expect(name.length).toBeLessThanOrEqual(64);
  expect(SKILL_NAME_RE.test(name)).toBe(true);

  const descMatch = /^description:\s*(.+)$/m.exec(frontmatter);
  const description = descMatch?.[1]?.trim() ?? "";
  expect(description.length).toBeGreaterThan(20);
  expect(description.length).toBeLessThanOrEqual(1024);

  expect(body).not.toContain("\u2014");
  expect(body).not.toContain("\u2013");
  expect(body).toContain("https://docs.logbrew.co/llms.txt");
  expect(body).toContain("https://logbrew.co/mcp");

  for (const line of body.split("\n")) {
    if (/^\s*\|/.test(line)) {
      const codeSpans = line.match(/`[^`]*`/g) ?? [];
      for (const span of codeSpans) {
        expect(span).not.toContain("|");
      }
    }
    const outsideCode = line.replace(/`[^`]*`/g, "");
    expect(outsideCode).not.toMatch(/<[a-zA-Z_][a-zA-Z0-9_-]*>/);
  }
});
