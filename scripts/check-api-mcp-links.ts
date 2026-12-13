// Verifies that every REST-to-MCP cross-link in reference/telemetry-api.mdx and
// reference/account-api.mdx matches the canonical MCP tool map across all 15 locales,
// and optionally checks the map against the MCP server's catalog/operations.json.
//
//   bun scripts/check-api-mcp-links.ts [--catalog PATH_TO_OPERATIONS_JSON]
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
export type Permission = "read" | "write";
export type ApiReferencePage = "reference/telemetry-api.mdx" | "reference/account-api.mdx";

export type MappedTool = {
  readonly tool: string;
  readonly operation: string;
  readonly permission: Permission;
  readonly method: HttpMethod;
  readonly path: string;
  readonly page: ApiReferencePage;
};

export type OperationMap = {
  readonly format_version: 1;
  readonly tools: readonly MappedTool[];
};

export type CatalogTool = {
  readonly tool: string;
  readonly operation: string;
  readonly permission: Permission;
};

export type EndpointRow = {
  readonly line: number;
  readonly methods: readonly HttpMethod[];
  readonly path: string;
  readonly tools: readonly { readonly name: string; readonly methodQualifier?: HttpMethod }[];
};

export type Finding = {
  readonly file: string;
  readonly line: number;
  readonly message: string;
};

const HTTP_METHODS: ReadonlySet<string> = new Set(["GET", "POST", "PATCH", "PUT", "DELETE"]);
const PERMISSIONS: ReadonlySet<string> = new Set(["read", "write"]);
const API_PAGES: ReadonlySet<string> = new Set([
  "reference/telemetry-api.mdx",
  "reference/account-api.mdx",
]);
const OPERATION_ID = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+\.v([1-9]\d*)$/u;
const INLINE_CODE = /`([^`\n]+)`/gu;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHttpMethod(value: string): value is HttpMethod {
  return HTTP_METHODS.has(value);
}

function isPermission(value: string): value is Permission {
  return PERMISSIONS.has(value);
}

function isApiPage(value: string): value is ApiReferencePage {
  return API_PAGES.has(value);
}

export function toolNameFromOperation(operationId: string): string {
  const withoutVersion = operationId.replace(/\.v\d+$/u, "");
  return withoutVersion.replaceAll(".", "_");
}

export function parseOperationMap(raw: unknown): OperationMap {
  if (!isRecord(raw) || raw["format_version"] !== 1 || !Array.isArray(raw["tools"])) {
    throw new Error("mcp-operation-map.json must have format_version 1 and a tools array");
  }
  const seen = new Set<string>();
  const tools: MappedTool[] = [];
  let previousTool = "";
  for (const item of raw["tools"]) {
    if (!isRecord(item)) throw new Error("each tool entry must be an object");
    const tool = item["tool"];
    const operation = item["operation"];
    const permission = item["permission"];
    const method = item["method"];
    const path = item["path"];
    const page = item["page"];
    if (
      typeof tool !== "string" ||
      typeof operation !== "string" ||
      typeof permission !== "string" ||
      typeof method !== "string" ||
      typeof path !== "string" ||
      typeof page !== "string"
    ) {
      throw new Error("each tool entry must contain string fields: tool, operation, permission, method, path, page");
    }
    if (!OPERATION_ID.test(operation)) {
      throw new Error(`invalid operation id: ${operation}`);
    }
    const derived = toolNameFromOperation(operation);
    if (tool !== derived) {
      throw new Error(`tool ${tool} does not match operation ${operation} (expected ${derived})`);
    }
    if (seen.has(tool)) {
      throw new Error(`duplicate tool in map: ${tool}`);
    }
    if (previousTool !== "" && tool < previousTool) {
      throw new Error(`tools must be sorted alphabetically: ${tool} after ${previousTool}`);
    }
    if (!isPermission(permission)) {
      throw new Error(`invalid permission for ${tool}: ${permission}`);
    }
    if (!isHttpMethod(method)) {
      throw new Error(`invalid HTTP method for ${tool}: ${method}`);
    }
    if (!path.startsWith("/api/")) {
      throw new Error(`invalid API path for ${tool}: ${path}`);
    }
    if (!isApiPage(page)) {
      throw new Error(`invalid reference page for ${tool}: ${page}`);
    }
    seen.add(tool);
    previousTool = tool;
    tools.push({ tool, operation, permission, method, path, page });
  }
  if (tools.length === 0) {
    throw new Error("mcp-operation-map.json must list at least one tool");
  }
  return { format_version: 1, tools };
}

export function catalogToolsFromOperations(raw: unknown): CatalogTool[] {
  if (!isRecord(raw) || raw["format_version"] !== 1 || !Array.isArray(raw["operations"])) {
    throw new Error("operations.json must have format_version 1 and an operations array");
  }
  const newest = new Map<string, { version: number; operation: string; permission: Permission }>();
  for (const item of raw["operations"]) {
    if (!isRecord(item) || typeof item["id"] !== "string" || !isRecord(item["info"])) {
      throw new Error("each operation in operations.json must have id and info");
    }
    const id = item["id"];
    const match = OPERATION_ID.exec(id);
    if (match?.[1] === undefined) {
      throw new Error(`invalid operation id in operations.json: ${id}`);
    }
    const permission = item["info"]["permission"];
    if (typeof permission !== "string" || !isPermission(permission)) {
      throw new Error(`invalid permission for ${id} in operations.json`);
    }
    const version = Number.parseInt(match[1], 10);
    const tool = toolNameFromOperation(id);
    const existing = newest.get(tool);
    if (!existing || version > existing.version) {
      newest.set(tool, { version, operation: id, permission });
    }
  }
  return [...newest.entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([tool, entry]) => ({ tool, operation: entry.operation, permission: entry.permission }));
}

export function catalogDriftFindings(map: OperationMap, catalogRaw: unknown): Finding[] {
  const catalog = catalogToolsFromOperations(catalogRaw);
  const byMap = new Map(map.tools.map((entry) => [entry.tool, entry]));
  const byCatalog = new Map(catalog.map((entry) => [entry.tool, entry]));
  const findings: Finding[] = [];
  for (const entry of catalog) {
    const mapped = byMap.get(entry.tool);
    if (!mapped) {
      findings.push({
        file: "scripts/mcp-operation-map.json",
        line: 1,
        message: `catalog tool ${entry.tool} (${entry.operation}) is missing from mcp-operation-map.json`,
      });
      continue;
    }
    if (mapped.operation !== entry.operation) {
      findings.push({
        file: "scripts/mcp-operation-map.json",
        line: 1,
        message: `${entry.tool}: map pins ${mapped.operation}, catalog newest is ${entry.operation}`,
      });
    }
    if (mapped.permission !== entry.permission) {
      findings.push({
        file: "scripts/mcp-operation-map.json",
        line: 1,
        message: `${entry.tool}: map has permission ${mapped.permission}, catalog has ${entry.permission}`,
      });
    }
  }
  for (const mapped of map.tools) {
    if (!byCatalog.has(mapped.tool)) {
      findings.push({
        file: "scripts/mcp-operation-map.json",
        line: 1,
        message: `mapped tool ${mapped.tool} is not in catalog operations.json`,
      });
    }
  }
  return findings;
}

function splitCells(line: string): string[] {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return [];
  return trimmed
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
}

function isSeparatorRow(cells: readonly string[]): boolean {
  return cells.length >= 2 && cells.every((cell) => /^:?-{3,}:?$/u.test(cell));
}

function inlineTokens(cell: string): string[] {
  return [...cell.matchAll(INLINE_CODE)].map((match) => match[1] ?? "");
}

function parseMcpToolCell(
  cell: string,
): readonly { readonly name: string; readonly methodQualifier?: HttpMethod }[] {
  const results: { readonly name: string; readonly methodQualifier?: HttpMethod }[] = [];
  const matches = [...cell.matchAll(INLINE_CODE)];
  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i];
    if (match?.[1] === undefined) continue;
    const token = match[1].trim();
    const after = cell.slice(match.index + match[0].length);
    const before = cell.slice(0, match.index);
    // Skip method qualifiers such as `(`GET`)` that annotate the preceding tool.
    if (isHttpMethod(token) && before.trimEnd().endsWith("(") && after.trimStart().startsWith(")")) {
      continue;
    }
    const nextMatch = matches[i + 1];
    let methodQualifier: HttpMethod | undefined;
    if (nextMatch?.[1] !== undefined) {
      const between = cell.slice(match.index + match[0].length, nextMatch.index).trim();
      const nextToken = nextMatch[1].trim();
      const afterNext = cell.slice(nextMatch.index + nextMatch[0].length).trimStart();
      if (between === "(" && isHttpMethod(nextToken) && afterNext.startsWith(")")) {
        methodQualifier = nextToken;
      }
    }
    results.push(methodQualifier ? { name: token, methodQualifier } : { name: token });
  }
  return results;
}

function parseEndpointSpec(
  cells: readonly string[],
  layout: "method-path" | "task-endpoint",
): { methods: HttpMethod[]; path: string } | undefined {
  if (layout === "method-path") {
    const methods = inlineTokens(cells[0] ?? "").filter((token): token is HttpMethod => isHttpMethod(token));
    const pathToken = inlineTokens(cells[1] ?? "")[0];
    if (methods.length === 0 || !pathToken || !pathToken.startsWith("/")) return undefined;
    return { methods, path: pathToken };
  }
  const endpointToken = inlineTokens(cells[1] ?? "")[0];
  if (!endpointToken) return undefined;
  const parts = endpointToken.trim().split(/\s+/u);
  const [first, second] = parts;
  if (parts.length === 2 && first !== undefined && second !== undefined && isHttpMethod(first) && second.startsWith("/")) {
    return { methods: [first], path: second };
  }
  if (parts.length === 1 && first?.startsWith("/")) {
    return { methods: [], path: first };
  }
  return undefined;
}

export function extractEndpointRows(pageContent: string): {
  readonly rows: readonly EndpointRow[];
  readonly missingMcpColumnLines: readonly number[];
} {
  const lines = pageContent.split("\n");
  const rows: EndpointRow[] = [];
  const missingMcpColumnLines: number[] = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (/^\s*(?:```|~~~)/u.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const header = splitCells(line);
    const separator = i + 1 < lines.length ? splitCells(lines[i + 1] ?? "") : [];
    if (header.length < 3 || !isSeparatorRow(separator) || separator.length !== header.length) {
      continue;
    }
    const lastHeader = header[header.length - 1] ?? "";
    const hasMcpColumn = /\bMCP\b/u.test(lastHeader);
    let j = i + 2;
    const bodyRows: { line: number; cells: string[] }[] = [];
    while (j < lines.length) {
      const cells = splitCells(lines[j] ?? "");
      if (cells.length !== header.length) break;
      bodyRows.push({ line: j + 1, cells });
      j += 1;
    }
    if (bodyRows.length === 0) continue;

    // Detect endpoint tables even if the MCP column was removed.
    const firstCells = bodyRows[0]?.cells ?? [];
    const looksMethodPath =
      header.length >= 3 &&
      inlineTokens(firstCells[0] ?? "").some((token) => isHttpMethod(token)) &&
      (inlineTokens(firstCells[1] ?? "")[0] ?? "").startsWith("/");
    const looksTaskEndpoint =
      !looksMethodPath &&
      header.length >= 3 &&
      Boolean(parseEndpointSpec(firstCells, "task-endpoint")) &&
      hasMcpColumn;

    if (looksMethodPath && !hasMcpColumn) {
      missingMcpColumnLines.push(i + 1);
      i = j - 1;
      continue;
    }
    if (!hasMcpColumn || (!looksMethodPath && !looksTaskEndpoint)) {
      i = j - 1;
      continue;
    }
    const layout = looksMethodPath ? "method-path" : "task-endpoint";
    for (const row of bodyRows) {
      const spec = parseEndpointSpec(row.cells, layout);
      if (!spec) continue;
      const toolCell = row.cells[row.cells.length - 1] ?? "";
      rows.push({
        line: row.line,
        methods: spec.methods,
        path: spec.path,
        tools: parseMcpToolCell(toolCell),
      });
    }
    i = j - 1;
  }
  return { rows, missingMcpColumnLines };
}

function readLocales(root: string): string[] {
  const raw = JSON.parse(readFileSync(join(root, "docs.json"), "utf8")) as unknown;
  if (!isRecord(raw) || !isRecord(raw["navigation"]) || !Array.isArray(raw["navigation"]["languages"])) {
    throw new Error("docs.json must define navigation.languages");
  }
  const locales: string[] = [];
  for (const item of raw["navigation"]["languages"]) {
    if (isRecord(item) && typeof item["language"] === "string") {
      locales.push(item["language"]);
    }
  }
  return locales;
}

export function auditApiMcpLinks(
  root: string,
  map: OperationMap,
): {
  readonly locales: number;
  readonly endpointsChecked: number;
  readonly toolsVerified: number;
  readonly findings: readonly Finding[];
} {
  const locales = readLocales(root);
  const byTool = new Map(map.tools.map((entry) => [entry.tool, entry]));
  const pages: readonly ApiReferencePage[] = [
    "reference/telemetry-api.mdx",
    "reference/account-api.mdx",
  ];
  const findings: Finding[] = [];
  let endpointsChecked = 0;

  for (const locale of locales) {
    for (const page of pages) {
      const rel = locale === "en" ? page : `${locale}/${page}`;
      const content = readFileSync(join(root, rel), "utf8");
      const { rows, missingMcpColumnLines } = extractEndpointRows(content);
      for (const line of missingMcpColumnLines) {
        findings.push({
          file: rel,
          line,
          message: "endpoint table is missing an MCP tool column",
        });
      }
      if (locale === "en") endpointsChecked += rows.length;

      // Validate every documented tool in every row.
      const observedTools = new Map<string, { line: number; methods: readonly HttpMethod[]; path: string }>();
      for (const row of rows) {
        const seenInRow = new Set<string>();
        for (const entry of row.tools) {
          if (seenInRow.has(entry.name)) {
            findings.push({
              file: rel,
              line: row.line,
              message: `duplicate MCP tool ${entry.name} in row for ${row.path}`,
            });
            continue;
          }
          seenInRow.add(entry.name);
          const expected = byTool.get(entry.name);
          if (!expected) {
            findings.push({
              file: rel,
              line: row.line,
              message: `unknown or unlisted MCP tool ${entry.name} on ${row.path}`,
            });
            continue;
          }
          if (expected.page !== page || expected.path !== row.path) {
            findings.push({
              file: rel,
              line: row.line,
              message: `MCP tool ${entry.name} belongs to ${expected.page} ${expected.method} ${expected.path}, not ${page} ${row.path}`,
            });
            continue;
          }
          if (!row.methods.includes(expected.method)) {
            findings.push({
              file: rel,
              line: row.line,
              message: `MCP tool ${entry.name} requires HTTP ${expected.method}, but row lists ${row.methods.join(", ") || "none"}`,
            });
            continue;
          }
          if (entry.methodQualifier && entry.methodQualifier !== expected.method) {
            findings.push({
              file: rel,
              line: row.line,
              message: `MCP tool ${entry.name} has method qualifier ${entry.methodQualifier}, expected ${expected.method}`,
            });
            continue;
          }
          if (row.methods.length > 1 && entry.methodQualifier !== expected.method) {
            findings.push({
              file: rel,
              line: row.line,
              message: `MCP tool ${entry.name} is on a multi-method row (${row.methods.join(", ")}) and must qualify (${expected.method})`,
            });
            continue;
          }
          observedTools.set(entry.name, { line: row.line, methods: row.methods, path: row.path });
        }
      }

      // Ensure every tool owned by this page is documented on the exact route.
      for (const expected of map.tools) {
        if (expected.page !== page) continue;
        if (!observedTools.has(expected.tool)) {
          findings.push({
            file: rel,
            line: 1,
            message: `missing MCP tool ${expected.tool} for ${expected.method} ${expected.path}`,
          });
        }
      }
    }
  }

  return {
    locales: locales.length,
    endpointsChecked,
    toolsVerified: map.tools.length,
    findings,
  };
}

function catalogArg(argv: readonly string[]): string | undefined {
  const index = argv.indexOf("--catalog");
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (!value) throw new Error("--catalog requires a path to operations.json");
  return value;
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const map = parseOperationMap(
    JSON.parse(readFileSync(join(root, "scripts/mcp-operation-map.json"), "utf8")) as unknown,
  );
  const findings: Finding[] = [];
  const catalogPath = catalogArg(process.argv.slice(2));
  if (catalogPath) {
    const catalogRaw = JSON.parse(readFileSync(catalogPath, "utf8")) as unknown;
    findings.push(...catalogDriftFindings(map, catalogRaw));
  }
  const result = auditApiMcpLinks(root, map);
  findings.push(...result.findings);
  if (findings.length > 0) {
    console.error(
      [
        `API-to-MCP check found ${findings.length} problem(s):`,
        ...findings.map(({ file, line, message }) => `${file}:${line} ${message}`),
      ].join("\n"),
    );
    process.exit(1);
  }
  const mappedEndpoints = new Set(map.tools.map(({ method, path }) => `${method} ${path}`)).size;
  const catalogNote = catalogPath ? " and matches catalog/operations.json" : "";
  console.log(
    `api-mcp-links ok (${result.toolsVerified} MCP tools across ${mappedEndpoints} mapped endpoints and ${result.endpointsChecked} total API endpoints in ${result.locales} locales${catalogNote})`,
  );
}
