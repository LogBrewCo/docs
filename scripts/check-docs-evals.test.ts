import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditDocsEvals, gradeAgentOutput, parseEvalSuite } from "./check-docs-evals";

function withSyntheticRepo(
  files: Readonly<Record<string, string>>,
  run: (root: string) => void,
): void {
  const dir = mkdtempSync(join(tmpdir(), "logbrew-docs-evals-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = join(dir, rel);
      mkdirSync(join(full, ".."), { recursive: true });
      writeFileSync(full, content, "utf8");
    }
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("all repository .eval.yaml suites pass against the live documentation pages", () => {
  const root = join(import.meta.dir, "..");
  const result = auditDocsEvals(root);
  expect(result.suites).toBeGreaterThanOrEqual(10);
  expect(result.cases).toBeGreaterThanOrEqual(25);
  expect(result.findings).toEqual([]);
});

test("catches broken packages, cross-page drift, missing code symbols, dead env vars, and broken anchors", () => {
  const docsJson = JSON.stringify({
    navigation: {
      languages: [
        {
          language: "en",
          tabs: [{ groups: [{ pages: ["guides/sdk-ingestion", "guides/nextjs", "guides/verify-setup"] }] }],
        },
      ],
    },
  });
  const sdkIndex = [
    "| Runtime | Install |",
    "| --- | --- |",
    "| [Next.js](/guides/nextjs) | `npm install @logbrew/sdk @logbrew/node @logbrew/next` |",
    "",
    "| SDK | Version |",
    "| --- | --- |",
    "| Next.js | 0.1.0 |",
    "",
    "Key kind: `server`.",
  ].join("\n");
  const brokenNextGuide = [
    "Use `LOGBREW_DSN` and `@logbrew/sdk`.",
    "See [Verify](/guides/verify-setup#missing-anchor).",
    "```bash",
    "npm install @logbrew/sdk @logbrew/node",
    "```",
  ].join("\n");
  const verifyGuide = '<h2 noAnchor><span id="verify-telemetry-arrival">Verify</span></h2>\n';
  const evalYaml = [
    "id: next-drift",
    "name: Next drift check",
    "kind: sdk-selection",
    "pages:",
    "  - guides/sdk-ingestion.mdx",
    "  - guides/nextjs.mdx",
    "cases:",
    "  - id: next-case",
    "    prompt: Set up Next.js",
    "    source_page: guides/sdk-ingestion.mdx",
    "    guide_page: guides/nextjs.mdx",
    "    checks:",
    "      table_row:",
    '        table_header: "Install"',
    '        match: "Next.js"',
    "        contains:",
    '          - "npm install @logbrew/sdk @logbrew/node @logbrew/next"',
    "      packages:",
    '        - "@logbrew/next"',
    "      symbols:",
    '        - "withLogBrewRouteHandler"',
    "      verify_commands:",
    '        - "logbrew read logs"',
    "      links:",
    '        - "/guides/verify-setup#missing-anchor"',
    "      forbidden:",
    '        - "LOGBREW_DSN"',
  ].join("\n");

  withSyntheticRepo(
    {
      "docs.json": docsJson,
      "guides/sdk-ingestion.mdx": sdkIndex,
      "guides/nextjs.mdx": brokenNextGuide,
      "guides/verify-setup.mdx": verifyGuide,
      "evals/next-drift.eval.yaml": evalYaml,
    },
    (root) => {
      const messages = auditDocsEvals(root).findings.map(({ message }) => message);
      expect(messages).toContain("package @logbrew/next missing from guide_page guides/nextjs.mdx (cross-page drift)");
      expect(messages).toContain("symbol missing from fenced code snippets: withLogBrewRouteHandler");
      expect(messages).toContain("verification command missing from fenced code snippets: logbrew read logs");
      expect(messages).toContain("linked anchor #missing-anchor not found in guides/verify-setup.mdx");
      expect(messages).toContain('forbidden string "LOGBREW_DSN" found in guides/nextjs.mdx');
    },
  );
});

test("grades live agent outputs deterministically against the eval contract", () => {
  const suite = parseEvalSuite(
    "evals/sample.eval.yaml",
    [
      "id: sample",
      "name: Sample",
      "kind: page-setup",
      "pages:",
      "  - guides/nextjs.mdx",
      "cases:",
      "  - id: c1",
      "    prompt: Set up Next.js",
      "    checks:",
      "      install_commands:",
      '        - "npm install @logbrew/sdk @logbrew/node @logbrew/next"',
      "      env_vars:",
      '        - "LOGBREW_SERVER_API_KEY"',
      "      verify_commands:",
      '        - "logbrew read logs"',
      "      forbidden:",
      '        - "LOGBREW_DSN"',
    ].join("\n"),
  );
  const evalCase = suite.cases[0];
  expect(evalCase).toBeDefined();
  if (!evalCase) return;

  const goodAnswer =
    "Run `npm install @logbrew/sdk @logbrew/node @logbrew/next`, export `LOGBREW_SERVER_API_KEY`, then verify with `logbrew read logs`.";
  expect(gradeAgentOutput(suite.file, evalCase, goodAnswer)).toEqual([]);

  const badAnswer = "Run `npm install @logbrew/nextjs`, set `LOGBREW_DSN`, and restart.";
  const messages = gradeAgentOutput(suite.file, evalCase, badAnswer).map(({ message }) => message);
  expect(messages).toContain(
    "agent response omitted required install command: npm install @logbrew/sdk @logbrew/node @logbrew/next",
  );
  expect(messages).toContain("agent response omitted required environment variable: LOGBREW_SERVER_API_KEY");
  expect(messages).toContain("agent response omitted required verification command: logbrew read logs");
  expect(messages).toContain("agent response included forbidden string: LOGBREW_DSN");
});
