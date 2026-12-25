import { expect, test } from "bun:test";
import { assert, boolean, jsonValue, property } from "fast-check";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../json-example-colors.js", import.meta.url), "utf8");

type Piece = { text: string; color?: string };
type FakeSpan = { style: { color: string; dark?: string; setProperty: (name: string, value: string) => void }; textContent: string };

// Runs the page script on one plain-text code block in a section and returns each line as pieces.
// `open` says whether the section is open when the page loads; else the reader opens it later.
function render(text: string, open = false): Piece[][] {
  const lines = text.split("\n").map((line) => ({ textContent: line, parts: [line] as (string | FakeSpan)[] }));
  const code = {
    dataset: {} as Record<string, string>,
    textContent: text,
    querySelectorAll: () =>
      lines.map((line) => ({
        textContent: line.textContent,
        replaceChildren: (...parts: (string | FakeSpan)[]) => (line.parts = parts),
      })),
  };
  const section = { open, querySelectorAll: () => (code.dataset["jsonColors"] === undefined ? [code] : []) };
  let onToggle: ((event: { target: unknown }) => void) | undefined;
  const document = {
    querySelectorAll: () => (section.open ? [section] : []),
    addEventListener: (_type: string, listener: (event: { target: unknown }) => void) => {
      onToggle = listener;
    },
    createElement: (): FakeSpan => {
      const span: FakeSpan = {
        textContent: "",
        style: {
          color: "",
          setProperty: (name, value) => {
            if (name === "--shiki-dark") span.style.dark = value;
          },
        },
      };
      return span;
    },
  };
  runInNewContext(source, { document });
  if (!onToggle) throw new Error("json-example-colors.js did not register a toggle listener");
  if (!open) {
    expect(lines.every((line) => line.parts.length === 1)).toBe(true);
    section.open = true;
    onToggle({ target: section });
  }
  onToggle({ target: section });
  return lines.map((line) =>
    line.parts.map((part) => {
      if (typeof part === "string") return { text: part };
      expect(part.style.dark).toBe(part.style.color);
      return { text: part.textContent, color: part.style.color.replace(/^var\(--mint-token-(.*)\)$/, "$1") };
    }),
  );
}

const lineText = (pieces: Piece[]) => pieces.map((piece) => piece.text).join("");

test("keeps every character of the example, so a copy, a search, and a screen reader read it unchanged", async () => {
  await assert(
    property(jsonValue(), boolean(), (value, open) => {
      const text = JSON.stringify(value, null, 2);
      return render(text, open).map((pieces) => lineText(pieces)).join("\n") === text;
    }),
    { numRuns: 1000 },
  );
});

test("colors keys, strings, numbers, literals, and punctuation with the theme's JSON token colors", () => {
  expect(render('{\n  "id": "a:b", "count": -1.5e3,\n  "ok": [true, null]\n}')).toEqual([
    [{ text: "{", color: "punctuation" }],
    [
      { text: "  " },
      { text: '"id"', color: "keyword" },
      { text: ":", color: "punctuation" },
      { text: " " },
      { text: '"a:b"', color: "string-expression" },
      { text: ",", color: "punctuation" },
      { text: " " },
      { text: '"count"', color: "keyword" },
      { text: ":", color: "punctuation" },
      { text: " " },
      { text: "-1.5e3", color: "constant" },
      { text: ",", color: "punctuation" },
    ],
    [
      { text: "  " },
      { text: '"ok"', color: "keyword" },
      { text: ":", color: "punctuation" },
      { text: " " },
      { text: "[", color: "punctuation" },
      { text: "true", color: "constant" },
      { text: ",", color: "punctuation" },
      { text: " " },
      { text: "null", color: "constant" },
      { text: "]", color: "punctuation" },
    ],
    [{ text: "}", color: "punctuation" }],
  ]);
  expect(render('{"say \\"hi\\"": "\\\\"}')[0]?.flatMap((piece) => piece.color ?? [])).toEqual([
    "punctuation",
    "keyword",
    "punctuation",
    "string-expression",
    "punctuation",
  ]);
});

test("leaves a block that is not valid JSON plain", () => {
  const text = "GET /api/telemetry/issues\n{ not json }";
  expect(render(text)).toEqual([[{ text: "GET /api/telemetry/issues" }], [{ text: "{ not json }" }]]);
});
