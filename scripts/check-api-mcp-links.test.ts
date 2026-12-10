import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  auditApiMcpLinks,
  catalogDriftFindings,
  parseOperationMap,
  type OperationMap,
} from "./check-api-mcp-links";

const MINI_MAP: OperationMap = parseOperationMap({
  format_version: 1,
  tools: [
    {
      tool: "issues_ownership",
      operation: "issues.ownership.v1",
      permission: "read",
      method: "GET",
      path: "/api/telemetry/issues/ownership",
      page: "reference/telemetry-api.mdx",
    },
    {
      tool: "logs_list",
      operation: "logs.list.v1",
      permission: "read",
      method: "GET",
      path: "/api/logs",
      page: "reference/telemetry-api.mdx",
    },
    {
      tool: "projects_list",
      operation: "projects.list.v2",
      permission: "read",
      method: "GET",
      path: "/api/projects",
      page: "reference/account-api.mdx",
    },
  ],
});

function withSyntheticRepo(
  files: Readonly<Record<string, string>>,
  run: (root: string) => void,
): void {
  const dir = mkdtempSync(join(tmpdir(), "logbrew-api-mcp-"));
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

test("repository API reference pages cross-link all 40 MCP tools across all 15 locales", () => {
  const root = join(import.meta.dir, "..");
  const map = parseOperationMap(
    JSON.parse(readFileSync(join(root, "scripts/mcp-operation-map.json"), "utf8")) as unknown,
  );
  expect(map.tools).toHaveLength(40);
  const result = auditApiMcpLinks(root, map);
  expect(result.locales).toBe(15);
  expect(result.toolsVerified).toBe(40);
  expect(result.findings).toEqual([]);
});

test("flags invented, missing, misplaced, unlisted, and unqualified MCP tool references across locales", () => {
  const docsJson = JSON.stringify({
    navigation: { languages: [{ language: "en" }, { language: "de" }] },
  });
  const brokenEnTelemetry = [
    "| Method | Path | Purpose | MCP tool |",
    "| --- | --- | --- | --- |",
    "| `GET` | `/api/logs` | List logs. | `logs_bogus`, `search` |",
    "| `GET`, `PUT` | `/api/telemetry/issues/ownership` | Ownership. | `issues_ownership` |",
  ].join("\n");
  const cleanEnAccount = [
    "| Task | Endpoint | MCP tool |",
    "| --- | --- | --- |",
    "| List projects | `GET /api/projects` | `projects_list` |",
  ].join("\n");
  const brokenDeTelemetry = [
    "| Methode | Pfad | Zweck | MCP-Tool |",
    "| --- | --- | --- | --- |",
    "| `GET` | `/api/logs` | Logs. | `projects_list` |",
    "| `GET`, `PUT` | `/api/telemetry/issues/ownership` | Regeln. | `issues_ownership` (`GET`) |",
  ].join("\n");
  const missingDeAccount = [
    "| Aufgabe | Endpunkt | MCP-Tool |",
    "| --- | --- | --- |",
    "| Projekte | `GET /api/projects` | Keines |",
  ].join("\n");

  withSyntheticRepo(
    {
      "docs.json": docsJson,
      "reference/telemetry-api.mdx": brokenEnTelemetry,
      "reference/account-api.mdx": cleanEnAccount,
      "de/reference/telemetry-api.mdx": brokenDeTelemetry,
      "de/reference/account-api.mdx": missingDeAccount,
    },
    (root) => {
      const messages = auditApiMcpLinks(root, MINI_MAP).findings.map(
        ({ file, message }) => `${file}: ${message}`,
      );
      expect(messages).toContain("reference/telemetry-api.mdx: unknown or unlisted MCP tool logs_bogus on /api/logs");
      expect(messages).toContain("reference/telemetry-api.mdx: unknown or unlisted MCP tool search on /api/logs");
      expect(messages).toContain("reference/telemetry-api.mdx: missing MCP tool logs_list for GET /api/logs");
      expect(messages).toContain(
        "reference/telemetry-api.mdx: MCP tool issues_ownership is on a multi-method row (GET, PUT) and must qualify (GET)",
      );
      expect(messages).toContain(
        "de/reference/telemetry-api.mdx: MCP tool projects_list belongs to reference/account-api.mdx GET /api/projects, not reference/telemetry-api.mdx /api/logs",
      );
      expect(messages).toContain("de/reference/account-api.mdx: missing MCP tool projects_list for GET /api/projects");
    },
  );
});

test("detects catalog drift when operations.json adds, removes, upgrades, or changes permissions", () => {
  const matchingCatalog = {
    format_version: 1,
    operations: [
      { id: "logs.list.v1", info: { permission: "read" } },
      { id: "issues.ownership.v1", info: { permission: "read" } },
      { id: "projects.list.v1", info: { permission: "read" } },
      { id: "projects.list.v2", info: { permission: "read" } },
    ],
  };
  expect(catalogDriftFindings(MINI_MAP, matchingCatalog)).toEqual([]);

  const driftedCatalog = {
    format_version: 1,
    operations: [
      { id: "logs.list.v2", info: { permission: "read" } },
      { id: "issues.ownership.v1", info: { permission: "write" } },
      { id: "traces.list.v1", info: { permission: "read" } },
    ],
  };
  const messages = catalogDriftFindings(MINI_MAP, driftedCatalog).map(({ message }) => message);
  expect(messages).toContain("logs_list: map pins logs.list.v1, catalog newest is logs.list.v2");
  expect(messages).toContain("issues_ownership: map has permission read, catalog has write");
  expect(messages).toContain("catalog tool traces_list (traces.list.v1) is missing from mcp-operation-map.json");
  expect(messages).toContain("mapped tool projects_list is not in catalog operations.json");
});
