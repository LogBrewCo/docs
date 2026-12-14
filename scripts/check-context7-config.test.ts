import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ALLOWED_KEYS = new Set([
  "$schema",
  "projectTitle",
  "description",
  "branch",
  "folders",
  "excludeFolders",
  "excludeFiles",
  "includeExtensions",
  "rules",
  "disallow",
  "redirect",
  "previousVersions",
  "url",
  "public_key",
]);

const ENGLISH_DOC_FOLDERS = new Set(["concepts", "guides", "reference"]);
const ENGLISH_ROOT_DOCS = new Set(["introduction.mdx", "quickstart.mdx", "skill.md"]);
const DEFAULT_EXCLUDED_FILES = ["CHANGELOG.md", "CODE_OF_CONDUCT.md", "LICENSE.md", "NEWS.md"];
const FILENAME_ONLY_RE = /^[^/\\]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringArray(obj: Record<string, unknown>, key: string): string[] {
  const value = obj[key];
  expect(Array.isArray(value)).toBe(true);
  if (!Array.isArray(value)) {
    return [];
  }
  const result: string[] = [];
  for (const item of value) {
    expect(typeof item).toBe("string");
    if (typeof item === "string") {
      result.push(item);
    }
  }
  return result;
}

test("context7.json matches schema rules and excludes every non-documentation path", () => {
  const repoRoot = resolve(import.meta.dir, "..");
  const parsed: unknown = JSON.parse(readFileSync(resolve(repoRoot, "context7.json"), "utf8"));
  expect(isRecord(parsed)).toBe(true);
  if (!isRecord(parsed)) {
    return;
  }

  for (const key of Object.keys(parsed)) {
    expect(ALLOWED_KEYS.has(key)).toBe(true);
  }

  expect(parsed["$schema"]).toBe("https://context7.com/schema/context7.json");
  expect(parsed["url"]).toBe("https://context7.com/logbrewco/docs");
  expect(typeof parsed["public_key"]).toBe("string");
  expect(parsed["projectTitle"]).toBe("LogBrew");
  expect(parsed["branch"]).toBe("main");
  expect(parsed["folders"]).toBeUndefined();

  const description = parsed["description"];
  expect(typeof description).toBe("string");
  if (typeof description === "string") {
    expect(description.length).toBeGreaterThanOrEqual(10);
    expect(description.length).toBeLessThanOrEqual(500);
  }

  const excludeFolders = readStringArray(parsed, "excludeFolders");
  expect(excludeFolders.length).toBeLessThanOrEqual(50);
  expect(new Set(excludeFolders).size).toBe(excludeFolders.length);
  for (const folder of excludeFolders) {
    expect(folder.length).toBeGreaterThan(0);
    expect(folder.length).toBeLessThanOrEqual(255);
    expect(ENGLISH_DOC_FOLDERS.has(folder)).toBe(false);
  }

  const excludeFiles = readStringArray(parsed, "excludeFiles");
  expect(excludeFiles.length).toBeLessThanOrEqual(100);
  expect(new Set(excludeFiles).size).toBe(excludeFiles.length);
  for (const file of excludeFiles) {
    expect(file.length).toBeGreaterThan(0);
    expect(file.length).toBeLessThanOrEqual(255);
    expect(FILENAME_ONLY_RE.test(file)).toBe(true);
    expect(ENGLISH_ROOT_DOCS.has(file)).toBe(false);
  }
  for (const defaultFile of DEFAULT_EXCLUDED_FILES) {
    expect(excludeFiles).toContain(defaultFile);
  }

  const rules = readStringArray(parsed, "rules");
  expect(rules.length).toBeGreaterThan(0);
  expect(rules.length).toBeLessThanOrEqual(50);
  for (const rule of rules) {
    expect(rule.length).toBeGreaterThan(0);
    expect(rule.length).toBeLessThanOrEqual(255);
  }

  const trackedPaths = execFileSync("git", ["ls-files"], { cwd: repoRoot, encoding: "utf8" })
    .split("\n")
    .filter((entry) => entry.length > 0);
  const excludedFolderSet = new Set(excludeFolders);
  const excludedFileSet = new Set(excludeFiles);

  for (const trackedPath of trackedPaths) {
    const slashIndex = trackedPath.indexOf("/");
    if (slashIndex === -1) {
      if (!ENGLISH_ROOT_DOCS.has(trackedPath)) {
        expect(excludedFileSet.has(trackedPath)).toBe(true);
      }
    } else {
      const topFolder = trackedPath.slice(0, slashIndex);
      if (!ENGLISH_DOC_FOLDERS.has(topFolder)) {
        expect(excludedFolderSet.has(topFolder)).toBe(true);
      }
    }
  }
});
