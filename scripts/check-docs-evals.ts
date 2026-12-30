// Runs declarative per-page agent setup evals (evals/*.eval.yaml) against the
// documentation pages offline in CI, and supports an optional --live mode that
// prompts a coding agent CLI or LLM API using only the scoped documentation pages.
//
//   bun scripts/check-docs-evals.ts [--eval ID]
//   bun scripts/check-docs-evals.ts --live --runner-cmd "claude -p" [--eval ID]
//   OPENAI_API_KEY=... bun scripts/check-docs-evals.ts --live [--model MODEL] [--eval ID]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type EvalKind = "page-setup" | "sdk-selection";

export type TableRowCheck = {
  readonly table_header?: string;
  readonly match: string;
  readonly contains: readonly string[];
};

export type EvalChecks = {
  readonly install_commands: readonly string[];
  readonly packages: readonly string[];
  readonly imports: readonly string[];
  readonly symbols: readonly string[];
  readonly env_vars: readonly string[];
  readonly verify_commands: readonly string[];
  readonly routes: readonly string[];
  readonly links: readonly string[];
  readonly key_kinds: readonly string[];
  readonly forbidden: readonly string[];
  readonly forbidden_code: readonly string[];
  readonly table_row?: TableRowCheck;
};

export type EvalCase = {
  readonly id: string;
  readonly prompt: string;
  readonly stack?: string;
  readonly pages?: readonly string[];
  readonly source_page?: string;
  readonly guide_page?: string;
  readonly checks: EvalChecks;
};

export type EvalSuite = {
  readonly file: string;
  readonly id: string;
  readonly name: string;
  readonly kind: EvalKind;
  readonly pages: readonly string[];
  readonly cases: readonly EvalCase[];
};

export type Finding = {
  readonly file: string;
  readonly caseId: string;
  readonly message: string;
};

type ParsedTable = {
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
};

type ParsedPage = {
  readonly raw: string;
  readonly fencedText: string;
  readonly codeText: string;
  readonly inlineSet: ReadonlySet<string>;
  readonly links: ReadonlySet<string>;
  readonly tables: readonly ParsedTable[];
  readonly anchors: ReadonlySet<string>;
};

const GLOBAL_PAGE_SETUP_FORBIDDEN: readonly string[] = ["ingest.logbrew.co", "2026-08-10"];

const FENCE_RE = /^( *)(`{3,}|~{3,})[^\n]*\n([^]*?)^\1\2[ \t]*$/gmu;
const INLINE_RE = /`([^`\n]+)`/gu;
const LINK_RE = /\]\(([^)\s]+)\)|\bhref="([^"]+)"/gu;
const ID_ATTR_RE = /\bid="([^"]+)"/gu;
const HTML_HEADING_RE = /<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gu;
const MD_LINK_TEXT_RE = /\[([^\]]+)\]\([^)]+\)/gu;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown, field: string, context: string): readonly string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || item.length === 0)) {
    throw new Error(`${context}: ${field} must be an array of non-empty strings`);
  }
  return value.filter((item): item is string => typeof item === "string");
}

function optionalString(value: unknown, field: string, context: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${context}: ${field} must be a non-empty string`);
  }
  return value;
}

function requiredString(value: unknown, field: string, context: string): string {
  const parsed = optionalString(value, field, context);
  if (parsed === undefined) throw new Error(`${context}: missing required field ${field}`);
  return parsed;
}

function parseTableRowCheck(value: unknown, context: string): TableRowCheck | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error(`${context}: table_row must be an object`);
  const tableHeader = optionalString(value["table_header"], "table_row.table_header", context);
  const match = requiredString(value["match"], "table_row.match", context);
  const contains = stringArray(value["contains"], "table_row.contains", context);
  if (contains.length === 0) {
    throw new Error(`${context}: table_row.contains must list at least one string`);
  }
  return { ...(tableHeader ? { table_header: tableHeader } : {}), match, contains };
}

function parseChecks(value: unknown, context: string): EvalChecks {
  if (!isRecord(value)) throw new Error(`${context}: checks must be an object`);
  const tableRow = parseTableRowCheck(value["table_row"], context);
  const checks: EvalChecks = {
    install_commands: stringArray(value["install_commands"], "checks.install_commands", context),
    packages: stringArray(value["packages"], "checks.packages", context),
    imports: stringArray(value["imports"], "checks.imports", context),
    symbols: stringArray(value["symbols"], "checks.symbols", context),
    env_vars: stringArray(value["env_vars"], "checks.env_vars", context),
    verify_commands: stringArray(value["verify_commands"], "checks.verify_commands", context),
    routes: stringArray(value["routes"], "checks.routes", context),
    links: stringArray(value["links"], "checks.links", context),
    key_kinds: stringArray(value["key_kinds"], "checks.key_kinds", context),
    forbidden: stringArray(value["forbidden"], "checks.forbidden", context),
    forbidden_code: stringArray(value["forbidden_code"], "checks.forbidden_code", context),
    ...(tableRow ? { table_row: tableRow } : {}),
  };
  const totalChecks =
    checks.install_commands.length +
    checks.packages.length +
    checks.imports.length +
    checks.symbols.length +
    checks.env_vars.length +
    checks.verify_commands.length +
    checks.routes.length +
    checks.links.length +
    checks.key_kinds.length +
    checks.forbidden.length +
    checks.forbidden_code.length +
    (checks.table_row ? 1 : 0);
  if (totalChecks === 0) {
    throw new Error(`${context}: checks must declare at least one assertion`);
  }
  return checks;
}

export function parseEvalSuite(file: string, yamlText: string): EvalSuite {
  const parsed: unknown = Bun.YAML.parse(yamlText);
  if (!isRecord(parsed)) throw new Error(`${file}: eval file must parse to a YAML mapping`);
  const id = requiredString(parsed["id"], "id", file);
  const name = requiredString(parsed["name"], "name", file);
  const rawKind = requiredString(parsed["kind"], "kind", file);
  if (rawKind !== "page-setup" && rawKind !== "sdk-selection") {
    throw new Error(`${file}: kind must be "page-setup" or "sdk-selection", got ${rawKind}`);
  }
  const pages = stringArray(parsed["pages"], "pages", file);
  if (pages.length === 0) throw new Error(`${file}: pages must list at least one .mdx file`);
  if (!Array.isArray(parsed["cases"]) || parsed["cases"].length === 0) {
    throw new Error(`${file}: cases must be a non-empty array`);
  }
  const caseIds = new Set<string>();
  const cases: EvalCase[] = [];
  for (const rawCase of parsed["cases"]) {
    if (!isRecord(rawCase)) throw new Error(`${file}: each case must be an object`);
    const caseId = requiredString(rawCase["id"], "id", file);
    if (caseIds.has(caseId)) throw new Error(`${file}: duplicate case id ${caseId}`);
    caseIds.add(caseId);
    const context = `${file}#${caseId}`;
    const prompt = requiredString(rawCase["prompt"], "prompt", context);
    const stack = optionalString(rawCase["stack"], "stack", context);
    const casePages = rawCase["pages"] === undefined ? undefined : stringArray(rawCase["pages"], "pages", context);
    const sourcePage = optionalString(rawCase["source_page"], "source_page", context);
    const guidePage = optionalString(rawCase["guide_page"], "guide_page", context);
    const checks = parseChecks(rawCase["checks"], context);
    cases.push({
      id: caseId,
      prompt,
      ...(stack ? { stack } : {}),
      ...(casePages ? { pages: casePages } : {}),
      ...(sourcePage ? { source_page: sourcePage } : {}),
      ...(guidePage ? { guide_page: guidePage } : {}),
      checks,
    });
  }
  return { file, id, name, kind: rawKind, pages, cases };
}

function stripAngleBracketTags(text: string): string {
  let out = "";
  let depth = 0;
  for (const ch of text) {
    if (ch === "<") {
      depth += 1;
      continue;
    }
    if (ch === ">") {
      if (depth > 0) depth -= 1;
      continue;
    }
    if (depth === 0) out += ch;
  }
  return out;
}

function slugifyHeading(text: string): string {
  return stripAngleBracketTags(text)
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9\s-]/gu, "")
    .replaceAll(/\s+/gu, "-");
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return [];
  return trimmed
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
}

function normalizeLabel(cell: string): string {
  return cell.replaceAll(MD_LINK_TEXT_RE, "$1").replaceAll("`", "").trim();
}

function parsePage(raw: string): ParsedPage {
  const fences: string[] = [];
  const prose = raw.replaceAll(FENCE_RE, (_full, _indent: string, _tick: string, body: string) => {
    fences.push(body);
    return "\n";
  });
  const inlineTokens = [...prose.matchAll(INLINE_RE)].map((match) => match[1] ?? "");
  const links = new Set<string>();
  for (const match of prose.matchAll(LINK_RE)) {
    const target = match[1] ?? match[2];
    if (target) links.add(target);
  }
  const anchors = new Set<string>();
  for (const match of prose.matchAll(ID_ATTR_RE)) {
    if (match[1]) anchors.add(match[1]);
  }
  for (const match of prose.matchAll(HTML_HEADING_RE)) {
    if (match[1]) anchors.add(slugifyHeading(match[1]));
  }
  const tables: ParsedTable[] = [];
  const lines = prose.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const header = splitTableRow(lines[i] ?? "");
    const sep = i + 1 < lines.length ? splitTableRow(lines[i + 1] ?? "") : [];
    if (header.length < 2 || sep.length !== header.length || !sep.every((cell) => /^:?-{3,}:?$/u.test(cell))) {
      continue;
    }
    const rows: string[][] = [];
    let j = i + 2;
    while (j < lines.length) {
      const cells = splitTableRow(lines[j] ?? "");
      if (cells.length !== header.length) break;
      rows.push(cells);
      j += 1;
    }
    if (rows.length > 0) {
      tables.push({ headers: header, rows });
    }
    i = j - 1;
  }
  const fencedText = fences.join("\n");
  const codeText = [fencedText, ...inlineTokens].join("\n");
  return {
    raw,
    fencedText,
    codeText,
    inlineSet: new Set(inlineTokens),
    links,
    tables,
    anchors,
  };
}

function englishNavPages(root: string): ReadonlySet<string> {
  const docsPath = join(root, "docs.json");
  if (!existsSync(docsPath)) return new Set();
  const raw: unknown = JSON.parse(readFileSync(docsPath, "utf8"));
  if (!isRecord(raw) || !isRecord(raw["navigation"])) return new Set();
  const nav = raw["navigation"];
  const languages: unknown[] = Array.isArray(nav["languages"]) ? nav["languages"] : [];
  const english = languages.find((entry) => isRecord(entry) && entry["language"] === "en");
  const collected = new Set<string>();
  const walk = (node: unknown): void => {
    if (typeof node === "string") {
      collected.add(`${node}.mdx`);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (!isRecord(node)) return;
    for (const key of ["tabs", "groups", "pages"]) {
      if (key in node) walk(node[key]);
    }
  };
  walk(english ?? nav);
  return collected;
}

function resolveCasePages(suite: EvalSuite, evalCase: EvalCase): readonly string[] {
  const set = new Set<string>();
  if (evalCase.pages) {
    for (const page of evalCase.pages) set.add(page);
  } else if (evalCase.source_page || evalCase.guide_page) {
    if (evalCase.source_page) set.add(evalCase.source_page);
    if (evalCase.guide_page) set.add(evalCase.guide_page);
  } else {
    for (const page of suite.pages) set.add(page);
  }
  return [...set];
}

export function evaluateSuiteOffline(
  root: string,
  suite: EvalSuite,
  navPages: ReadonlySet<string>,
): readonly Finding[] {
  const findings: Finding[] = [];
  const pageCache = new Map<string, ParsedPage>();

  const loadPage = (rel: string, caseId: string): ParsedPage | undefined => {
    const cached = pageCache.get(rel);
    if (cached) return cached;
    const full = join(root, rel);
    if (!existsSync(full)) {
      findings.push({ file: suite.file, caseId, message: `page does not exist: ${rel}` });
      return undefined;
    }
    if (navPages.size > 0 && !navPages.has(rel)) {
      findings.push({ file: suite.file, caseId, message: `page is not in English docs.json navigation: ${rel}` });
    }
    const parsed = parsePage(readFileSync(full, "utf8"));
    pageCache.set(rel, parsed);
    return parsed;
  };

  for (const page of suite.pages) loadPage(page, "(suite)");

  for (const evalCase of suite.cases) {
    const scopedPaths = resolveCasePages(suite, evalCase);
    const scoped: { readonly path: string; readonly parsed: ParsedPage }[] = [];
    for (const rel of scopedPaths) {
      const parsed = loadPage(rel, evalCase.id);
      if (parsed) scoped.push({ path: rel, parsed });
    }
    if (scoped.length === 0) continue;

    const combinedFenced = scoped.map(({ parsed }) => parsed.fencedText).join("\n");
    const combinedCode = scoped.map(({ parsed }) => parsed.codeText).join("\n");
    const combinedLinks = new Set(scoped.flatMap(({ parsed }) => [...parsed.links]));
    const combinedInline = new Set(scoped.flatMap(({ parsed }) => [...parsed.inlineSet]));
    const { checks } = evalCase;

    for (const cmd of checks.install_commands) {
      if (!combinedCode.includes(cmd)) {
        findings.push({
          file: suite.file,
          caseId: evalCase.id,
          message: `install command missing from code blocks or tables: ${cmd}`,
        });
      }
    }

    for (const pkg of checks.packages) {
      if (!combinedCode.includes(pkg)) {
        findings.push({
          file: suite.file,
          caseId: evalCase.id,
          message: `package missing from scoped docs code: ${pkg}`,
        });
      }
      if (evalCase.source_page && evalCase.guide_page) {
        const sourceParsed = pageCache.get(evalCase.source_page);
        const guideParsed = pageCache.get(evalCase.guide_page);
        if (sourceParsed && !sourceParsed.codeText.includes(pkg)) {
          findings.push({
            file: suite.file,
            caseId: evalCase.id,
            message: `package ${pkg} missing from source_page ${evalCase.source_page}`,
          });
        }
        if (guideParsed && !guideParsed.codeText.includes(pkg)) {
          findings.push({
            file: suite.file,
            caseId: evalCase.id,
            message: `package ${pkg} missing from guide_page ${evalCase.guide_page} (cross-page drift)`,
          });
        }
      }
    }

    for (const imp of checks.imports) {
      if (!combinedFenced.includes(imp)) {
        findings.push({
          file: suite.file,
          caseId: evalCase.id,
          message: `import missing from fenced code snippets: ${imp}`,
        });
      }
    }

    for (const symbol of checks.symbols) {
      if (!combinedFenced.includes(symbol)) {
        findings.push({
          file: suite.file,
          caseId: evalCase.id,
          message: `symbol missing from fenced code snippets: ${symbol}`,
        });
      }
    }

    for (const envVar of checks.env_vars) {
      if (!combinedCode.includes(envVar)) {
        findings.push({
          file: suite.file,
          caseId: evalCase.id,
          message: `environment variable missing from scoped docs code: ${envVar}`,
        });
      }
    }

    for (const verifyCmd of checks.verify_commands) {
      if (!combinedFenced.includes(verifyCmd)) {
        findings.push({
          file: suite.file,
          caseId: evalCase.id,
          message: `verification command missing from fenced code snippets: ${verifyCmd}`,
        });
      }
    }

    for (const route of checks.routes) {
      if (!combinedCode.includes(route)) {
        findings.push({
          file: suite.file,
          caseId: evalCase.id,
          message: `route missing from scoped docs code: ${route}`,
        });
      }
    }

    for (const keyKind of checks.key_kinds) {
      if (!combinedInline.has(keyKind) && !combinedFenced.includes(`--kind ${keyKind}`)) {
        findings.push({
          file: suite.file,
          caseId: evalCase.id,
          message: `key kind ${keyKind} missing from scoped docs`,
        });
      }
    }

    for (const link of checks.links) {
      if (!combinedLinks.has(link)) {
        findings.push({
          file: suite.file,
          caseId: evalCase.id,
          message: `required internal link missing from scoped docs: ${link}`,
        });
        continue;
      }
      if (link.startsWith("/")) {
        const [pathPart, anchor] = link.split("#");
        const targetRel = `${(pathPart ?? "").replace(/^\//u, "")}.mdx`;
        const targetFull = join(root, targetRel);
        if (!existsSync(targetFull)) {
          findings.push({
            file: suite.file,
            caseId: evalCase.id,
            message: `linked page does not exist: ${link} -> ${targetRel}`,
          });
        } else if (anchor) {
          const targetParsed = parsePage(readFileSync(targetFull, "utf8"));
          if (!targetParsed.anchors.has(anchor)) {
            findings.push({
              file: suite.file,
              caseId: evalCase.id,
              message: `linked anchor #${anchor} not found in ${targetRel}`,
            });
          }
        }
      }
    }

    if (checks.table_row) {
      const tablePagePath = evalCase.source_page ?? scopedPaths[0];
      const tablePage = tablePagePath ? pageCache.get(tablePagePath) : undefined;
      if (tablePage) {
        const headerFilter = checks.table_row.table_header;
        const candidateTables = headerFilter
          ? tablePage.tables.filter((table) => table.headers.includes(headerFilter))
          : tablePage.tables;
        const matches = candidateTables
          .flatMap((table) => table.rows)
          .filter((row) => normalizeLabel(row[0] ?? "") === checks.table_row?.match);
        if (matches.length === 0) {
          findings.push({
            file: suite.file,
            caseId: evalCase.id,
            message: `table row for "${checks.table_row.match}" not found in ${tablePagePath}`,
          });
        } else if (matches.length > 1) {
          findings.push({
            file: suite.file,
            caseId: evalCase.id,
            message: `ambiguous: ${matches.length} table rows match "${checks.table_row.match}" in ${tablePagePath}`,
          });
        } else {
          const rowText = (matches[0] ?? []).join(" | ");
          for (const required of checks.table_row.contains) {
            if (!rowText.includes(required)) {
              findings.push({
                file: suite.file,
                caseId: evalCase.id,
                message: `table row "${checks.table_row.match}" in ${tablePagePath} is missing "${required}"`,
              });
            }
          }
        }
      }
    }

    const forbidden =
      suite.kind === "page-setup"
        ? [...new Set([...GLOBAL_PAGE_SETUP_FORBIDDEN, ...checks.forbidden])]
        : checks.forbidden;
    for (const banned of forbidden) {
      for (const { path, parsed } of scoped) {
        if (parsed.raw.includes(banned)) {
          findings.push({
            file: suite.file,
            caseId: evalCase.id,
            message: `forbidden string "${banned}" found in ${path}`,
          });
        }
      }
    }

    for (const banned of checks.forbidden_code) {
      for (const { path, parsed } of scoped) {
        if (parsed.fencedText.includes(banned)) {
          findings.push({
            file: suite.file,
            caseId: evalCase.id,
            message: `forbidden code string "${banned}" found in ${path}`,
          });
        }
      }
    }
  }

  return findings;
}

export function loadEvalSuites(root: string, filterId?: string): readonly EvalSuite[] {
  const evalsDir = join(root, "evals");
  if (!existsSync(evalsDir)) {
    throw new Error(`evals directory is missing at ${evalsDir}`);
  }
  const files = readdirSync(evalsDir)
    .filter((name) => name.endsWith(".eval.yaml"))
    .toSorted((left, right) => left.localeCompare(right));
  if (files.length === 0) {
    throw new Error("evals/ must contain at least one .eval.yaml file");
  }
  const suiteIds = new Set<string>();
  const suites: EvalSuite[] = [];
  for (const name of files) {
    const rel = `evals/${name}`;
    const suite = parseEvalSuite(rel, readFileSync(join(evalsDir, name), "utf8"));
    if (suiteIds.has(suite.id)) {
      throw new Error(`duplicate eval suite id ${suite.id} in ${rel}`);
    }
    suiteIds.add(suite.id);
    if (!filterId || suite.id === filterId) {
      suites.push(suite);
    }
  }
  if (filterId && suites.length === 0) {
    throw new Error(`no eval suite matches --eval ${filterId}`);
  }
  return suites;
}

export function auditDocsEvals(
  root: string,
  filterId?: string,
): {
  readonly suites: number;
  readonly cases: number;
  readonly findings: readonly Finding[];
} {
  const suites = loadEvalSuites(root, filterId);
  const navPages = englishNavPages(root);
  const findings: Finding[] = [];
  let caseCount = 0;
  for (const suite of suites) {
    caseCount += suite.cases.length;
    findings.push(...evaluateSuiteOffline(root, suite, navPages));
  }
  return { suites: suites.length, cases: caseCount, findings };
}

// Grades an actual coding agent's text response against the same declarative eval contract.
export function gradeAgentOutput(
  suiteFile: string,
  evalCase: EvalCase,
  output: string,
  suiteKind: EvalKind = "page-setup",
): readonly Finding[] {
  const findings: Finding[] = [];
  const { checks } = evalCase;
  const requiredBuckets: readonly [string, readonly string[]][] = [
    ["install command", checks.install_commands],
    ["package", checks.packages],
    ["import", checks.imports],
    ["symbol", checks.symbols],
    ["environment variable", checks.env_vars],
    ["verification command", checks.verify_commands],
    ["route", checks.routes],
    ["table selection detail", checks.table_row?.contains ?? []],
  ];
  for (const [label, expectedItems] of requiredBuckets) {
    for (const item of expectedItems) {
      if (!output.includes(item)) {
        findings.push({
          file: suiteFile,
          caseId: evalCase.id,
          message: `agent response omitted required ${label}: ${item}`,
        });
      }
    }
  }
  for (const keyKind of checks.key_kinds) {
    const pattern = new RegExp(`\\b${keyKind}\\b`, "iu");
    if (!pattern.test(output)) {
      findings.push({
        file: suiteFile,
        caseId: evalCase.id,
        message: `agent response omitted required key kind: ${keyKind}`,
      });
    }
  }
  const forbidden =
    suiteKind === "page-setup"
      ? [...new Set([...GLOBAL_PAGE_SETUP_FORBIDDEN, ...checks.forbidden, ...checks.forbidden_code])]
      : [...new Set([...checks.forbidden, ...checks.forbidden_code])];
  for (const banned of forbidden) {
    if (output.includes(banned)) {
      findings.push({
        file: suiteFile,
        caseId: evalCase.id,
        message: `agent response included forbidden string: ${banned}`,
      });
    }
  }
  return findings;
}

function buildLivePrompt(root: string, suite: EvalSuite, evalCase: EvalCase): string {
  const pages = resolveCasePages(suite, evalCase);
  const docsBundle = pages
    .map((rel) => `--- FILE: ${rel} ---\n${readFileSync(join(root, rel), "utf8")}`)
    .join("\n\n");
  return [
    "Answer the setup request using ONLY the LogBrew documentation pages provided below.",
    "Include exact install commands, package names, imports, initialization code, environment variables, key kinds, and CLI verification commands from the docs.",
    "",
    `Task: ${evalCase.prompt}`,
    "",
    docsBundle,
  ].join("\n");
}

async function runWithCli(runnerCmd: string, prompt: string): Promise<string> {
  const parts = runnerCmd.trim().split(/\s+/u).filter(Boolean);
  const [executable, ...args] = parts;
  if (!executable) throw new Error("--runner-cmd must specify an executable");
  const proc = Bun.spawn([executable, ...args], {
    stdin: new TextEncoder().encode(prompt),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    throw new Error(`runner command exited with ${code}: ${stderr.trim()}`);
  }
  return stdout;
}

async function runWithOpenAiApi(prompt: string, model: string): Promise<string> {
  const apiKey = process.env["OPENAI_API_KEY"];
  if (!apiKey) {
    throw new Error("--live requires either --runner-cmd <command> or OPENAI_API_KEY in the environment");
  }
  const baseUrl = (process.env["OPENAI_BASE_URL"] ?? "https://api.openai.com/v1").replace(/\/$/u, "");
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      messages: [{ role: "user", content: prompt }],
    }),
  });
  if (!response.ok) {
    throw new Error(`live eval API request failed with HTTP ${response.status}`);
  }
  const body: unknown = await response.json();
  if (!isRecord(body) || !Array.isArray(body["choices"])) {
    throw new Error("unexpected live eval API response shape");
  }
  const firstChoice: unknown = body["choices"][0];
  if (!isRecord(firstChoice) || !isRecord(firstChoice["message"]) || typeof firstChoice["message"]["content"] !== "string") {
    throw new Error("live eval API response did not contain message content");
  }
  return firstChoice["message"]["content"];
}

async function runLiveEvals(
  root: string,
  filterId: string | undefined,
  runnerCmd: string | undefined,
  model: string,
): Promise<{ readonly suites: number; readonly cases: number; readonly findings: readonly Finding[] }> {
  const suites = loadEvalSuites(root, filterId);
  const caseJobs = suites.flatMap((suite) => suite.cases.map((evalCase) => ({ suite, evalCase })));
  const findings = await caseJobs.reduce<Promise<Finding[]>>(async (accPromise, { suite, evalCase }) => {
    const acc = await accPromise;
    const prompt = buildLivePrompt(root, suite, evalCase);
    const output = runnerCmd ? await runWithCli(runnerCmd, prompt) : await runWithOpenAiApi(prompt, model);
    acc.push(...gradeAgentOutput(suite.file, evalCase, output, suite.kind));
    return acc;
  }, Promise.resolve([]));
  return { suites: suites.length, cases: caseJobs.length, findings };
}

function readFlag(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${name} requires a value`);
  }
  return value;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const root = join(import.meta.dir, "..");
  const filterId = readFlag(argv, "--eval");
  const live = argv.includes("--live");
  const runnerCmd = readFlag(argv, "--runner-cmd");
  const model = readFlag(argv, "--model") ?? process.env["EVAL_MODEL"] ?? "gpt-4.1-mini";

  const result = live
    ? await runLiveEvals(root, filterId, runnerCmd, model)
    : auditDocsEvals(root, filterId);

  if (result.findings.length > 0) {
    console.error(
      [
        `Docs evals (${live ? "live" : "offline"}) failed with ${result.findings.length} finding(s):`,
        ...result.findings.map(({ file, caseId, message }) => `${file} [${caseId}] ${message}`),
      ].join("\n"),
    );
    process.exit(1);
  }
  console.log(
    `docs-evals ok (${live ? "live" : "offline"}: ${result.suites} suites, ${result.cases} cases passed)`,
  );
}
