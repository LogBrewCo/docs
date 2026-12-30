import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { prepare } from "./answers";
import { bundle, extractPage, indexes, mcpIntro } from "./build-answers";

const english = prepare(JSON.parse(readFileSync("answers/en.json", "utf8")), "en");

test("each example answers from the current docs in the reader's language", async () => {
  expect(readFileSync("ask.js", "utf8")).toBe(await bundle());
  const built = [...indexes()];
  expect(readdirSync("answers").toSorted()).toEqual(built.map(({ path }) => basename(path)).toSorted());
  for (const { path, text } of built) {
    expect(path.endsWith(".json")).toBe(true);
    const locale = basename(path, ".json");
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
      "brew tap LogBrewCo/tap\nbrew trust --formula LogBrewCo/tap/logbrew\nbrew install LogBrewCo/tap/logbrew"],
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

test("extractPage handles section wrappers, mid-file separators, CJK terms, wrapped steps, and localized intros", () => {
  const troubleshooting = extractPage("guides/troubleshooting", [
    "---",
    'title: "Troubleshoot"',
    'description: "Fix missing telemetry."',
    "---",
    "",
    "<section>",
    "",
    "Use this page when telemetry is missing or incomplete.",
    "",
    "</section>",
  ].join("\n"), english.copy);
  expect(troubleshooting[2]).toEqual(["missing logs", "Use this page when telemetry is missing or incomplete."]);

  const k8s = extractPage("guides/kubernetes", [
    "---",
    'title: "Kubernetes"',
    'description: "Deploy OpenTelemetry Collector on Kubernetes."',
    "---",
    "",
    "<section>",
    "",
    "<h2 noAnchor>Deploy</h2>",
    "",
    "```yaml",
    "apiVersion: v1",
    "kind: ServiceAccount",
    "---",
    "apiVersion: v1",
    "kind: ConfigMap",
    "```",
    "",
    "<h2 noAnchor>Verify</h2>",
    "",
    "Check that pods are running and exporting metrics and logs to LogBrew without errors.",
    "",
    "</section>",
  ].join("\n"), english.copy);
  const k8sText = k8s.slice(2).map(([, text]) => text).join("\n");
  expect(k8sText).not.toContain("apiVersion: v1");
  expect(k8sText).toContain("Check that pods are running");

  const terms = extractPage("zh-Hans/reference/terminology", [
    "---",
    'title: "术语表"',
    'description: "可观测性术语定义。"',
    "---",
    "",
    "| 术语 | 含义 |",
    "| --- | --- |",
    "| 可观测性 | 通过应用产生的证据理解它的行为。 |",
    "| 遥测 | 应用上报的信号，例如日志、链路和指标。 |",
  ].join("\n"), english.copy);
  expect(terms.slice(2)).toContainEqual(["可观测性", "通过应用产生的证据理解它的行为。"]);
  expect(terms.slice(2)).toContainEqual(["遥测", "应用上报的信号，例如日志、链路和指标。"]);

  const sdk = extractPage("de/guides/sdk-ingestion", [
    "---",
    'title: "SDK"',
    'description: "SDK einrichten."',
    "---",
    "",
    "1. Installieren Sie das SDK-Paket für Ihre Laufzeit.",
    "2. Halten Sie den Ingest-Schlüssel aus der",
    "   Versionsverwaltung heraus.",
    "3. Legen Sie stabile Werte fest.",
    "4. Senden Sie ein sicheres Testereignis.",
    "5. Lesen Sie das Ergebnis der Zustellung und suchen Sie es in",
    "   LogBrew.",
  ].join("\n"), english.copy);
  const sdkTopics = sdk.slice(2).map(([heading]) => heading);
  expect(sdkTopics).toContain("send logs");
  expect(sdkTopics).toContain("install SDK");

  const zhIntro = extractPage("zh-Hans/introduction", [
    "---",
    'title: "概述"',
    'description: "排查版本发布后的结账失败与生产错误。"',
    "---",
    "",
    "<section>",
    "",
    "[快速开始](/zh-Hans/quickstart) [验证配置](/zh-Hans/guides/verify-setup)",
    "",
    '<h2 noAnchor><span id="a-practical-investigation">排查一次失败的结账</span></h2>',
    "",
    "同一问题的不同发生记录，可能带有不同的证据。",
    "",
    "LogBrew 是面向开发者和编码智能体的可观测性平台。使用原生 `logbrew` CLI 读取证据。",
    "",
    "</section>",
  ].join("\n"), english.copy);
  expect(zhIntro[2]).toEqual(["LogBrew", "LogBrew 是面向开发者和编码智能体的可观测性平台。使用原生 logbrew CLI 读取证据。"]);
  expect(zhIntro.slice(2)).toContainEqual(["排查一次失败的结账", "同一问题的不同发生记录，可能带有不同的证据。"]);
});

test("every locale index preserves clean troubleshooting, kubernetes, intro, terminology, and sdk answers", () => {
  for (const { path, pages } of indexes()) {
    const locale = basename(path, ".json");
    const prefix = locale === "en" ? "" : "/" + locale;
    const byRoute = new Map(pages.map((page) => [page[0], page]));
    for (const page of pages) {
      for (const [, passage] of page.slice(2)) {
        expect(passage, `${locale} ${page[0]} leaked <section>`).not.toMatch(/<\/?section>/u);
        expect(passage, `${locale} ${page[0]} leaked raw YAML`).not.toContain("apiVersion: v1");
      }
    }
    const intro = byRoute.get(prefix + "/introduction");
    expect(intro?.slice(2).some(([heading]) => heading === "LogBrew"), `${locale} missing LogBrew intro`).toBe(true);
    const terminology = byRoute.get(prefix + "/reference/terminology");
    expect((terminology?.length ?? 0) - 2, `${locale} dropped terminology entries`).toBe(80);
    const sdk = byRoute.get(prefix + "/guides/sdk-ingestion");
    const sdkHeadings = new Set(sdk?.slice(2).map(([heading]) => heading));
    expect(sdkHeadings.has("send logs") && sdkHeadings.has("install SDK"), `${locale} missing sdk steps`).toBe(true);
  }
});
