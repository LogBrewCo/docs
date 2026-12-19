import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { prepare } from "./answers";
import { bundle, indexes, mcpIntro } from "./build-answers";

const english = prepare(JSON.parse(readFileSync("answers/en.txt", "utf8")), "en");

test("each example answers from the current docs in the reader's language", async () => {
  expect(readFileSync("ask.js", "utf8")).toBe(await bundle());
  for (const { path, text } of indexes()) {
    const locale = basename(path, ".txt");
    const prefix = locale === "en" ? "" : "/" + locale;
    expect(readFileSync(path, "utf8") === text, "Regenerate " + locale + " with bun scripts/build-answers.ts").toBe(true);
    const { answer, copy } = prepare(JSON.parse(text), locale);
    const install = answer(copy.examples[0]);
    expect(install?.path).toBe(prefix + "/guides/cli");
    expect(install?.command).toBe("npm install -g logbrew-cli@latest");
    const second = answer(copy.examples[1]);
    if (["en", "tr", "ar"].includes(locale)) {
      expect(second?.path).toBe(prefix + "/guides/rotate-ingest-key");
    } else {
      expect(second?.path).toBe(prefix + "/guides/mcp");
      expect(second?.text).toContain("https://logbrew.co/mcp");
    }
  }
});

test("the MCP introduction must name the exact endpoint in inline code", () => {
  expect(mcpIntro("서버는 `https://logbrew.co/mcp`에서 작동합니다.")).toBe("서버는 https://logbrew.co/mcp에서 작동합니다.");
  for (const url of ["https://example.org/https://logbrew.co/mcp", "https://logbrew.co/mcp-preview", "https://logbrew.co/mcp?test"]) {
    expect(mcpIntro("Connect to `" + url + "`.")).toBeUndefined();
  }
});

test("a specific runtime or package manager selects its own complete command and citation", () => {
  for (const [question, path, command] of [
    ["How do I set up Node.js?", "/quickstart", "npx logbrew-cli@latest setup"],
    ["Install the command line with Homebrew", "/guides/cli",
      "brew trust --formula LogBrewCo/tap/logbrew\nbrew install LogBrewCo/tap/logbrew"],
    ["How do I install the Rust SDK?", "/guides/sdk-ingestion", "cargo add logbrew"],
    ["How do I install the Python SDK?", "/guides/sdk-ingestion", "python3 -m pip install logbrew-sdk"],
    ["How do I connect Claude Code?", "/guides/mcp", "claude mcp add --transport http logbrew https://logbrew.co/mcp"],
  ] as const) {
    const result = english.answer(question);
    expect(result?.path).toBe(path);
    expect(result?.command).toBe(command);
    expect(readFileSync("." + path + ".mdx", "utf8")).toContain(command);
  }
});

test("definition, recovery, and limit questions return the documented passage", () => {
  expect(english.answer("What is an ingest key?")).toMatchObject({
    path: "/reference/terminology",
    text: "A project key that sends telemetry to 1 project. It cannot read telemetry.",
  });
  expect(english.answer("How do I fix HTTP 429?")?.text).toContain("Read code in the JSON body");
  expect(english.answer("How long do you keep logs on the Free plan?")?.text).toContain("Retention: 30 days");
});

test("unrelated questions and unsupported commands have no answer or citation", () => {
  for (const question of ["", "How do I?", "What is the weather?", "How do I install a toaster with the CLI?"]) {
    expect(english.answer(question)).toBeNull();
  }
});

test("a malformed index or off-site citation cannot supply an answer", () => {
  expect(() => prepare([], "en")).toThrow();
  const unsafe = [english.copy, ["//example.org", "CLI", ["install", "Install the CLI"]]];
  expect(() => prepare(unsafe, "en")).toThrow();
});
