import { expect, test } from "bun:test";
import { assert, constantFrom, oneof, property, string } from "fast-check";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../table-code-breaks.js", import.meta.url), "utf8");

type Piece = { kind: "text" | "nowrap"; text: string } | { kind: "break" };
type FakeElement = { tagName: string; style: { whiteSpace?: string }; textContent: string };

// Runs the page script on one table code value and returns what replaces its text node.
function render(value: string): Piece[] {
  let replaced: (string | FakeElement)[] = [value];
  const node = { data: value, replaceWith: (...parts: (string | FakeElement)[]) => (replaced = parts) };
  let walked = false;
  const document = {
    body: {},
    querySelectorAll: () => [{ dataset: {} }],
    createTreeWalker: () => ({ nextNode: () => (walked ? null : ((walked = true), node)) }),
    createElement: (tagName: string): FakeElement => ({ tagName, style: {}, textContent: "" }),
  };
  const observer = class {
    observe() {}
  };
  runInNewContext(source, {
    document,
    MutationObserver: observer,
    requestAnimationFrame: () => 0,
    NodeFilter: { SHOW_TEXT: 4 },
  });
  return replaced.map((part) => {
    if (typeof part === "string") return { kind: "text", text: part };
    if (part.tagName === "wbr") return { kind: "break" };
    expect(part).toMatchObject({ tagName: "span", style: { whiteSpace: "nowrap" } });
    return { kind: "nowrap", text: part.textContent };
  });
}

const textOf = (pieces: Piece[]) => pieces.map((piece) => ("text" in piece ? piece.text : "")).join("");

function breakOffsets(pieces: Piece[]): number[] {
  const offsets: number[] = [];
  let offset = 0;
  for (const piece of pieces) {
    if ("text" in piece) offset += piece.text.length;
    else offsets.push(offset);
  }
  return offsets;
}

const codeValue = oneof(
  string({ unit: constantFrom("a", "z", "Q", "7", "/", ".", "_", "-", "{", "}", '"', " ", ":") }),
  string({ unit: "binary" }),
);

test("keeps every character unchanged, breaks only at valid boundaries outside placeholders, and keeps opening quotes attached", async () => {
  await assert(
    property(codeValue, (value) => {
      const pieces = render(value);
      if (textOf(pieces) !== value) return false;
      const breaks = breakOffsets(pieces);
      const validBoundaries = breaks.every((at) => {
        const [before, after] = [value[at - 1] ?? "", value[at] ?? ""];
        return (/[/._{]/.test(after) && !/[/._{]/.test(before)) || (/[a-z0-9]/.test(before) && /[A-Z]/.test(after));
      });
      if (!validBoundaries) return false;
      const outsidePlaceholders = [...value.matchAll(/\{[^{}]*\}/g)].every(
        ({ index, 0: placeholder }) => !breaks.some((at) => at > index && at < index + placeholder.length),
      );
      if (!outsidePlaceholders) return false;
      return pieces
        .filter((piece) => piece.kind === "nowrap")
        .every((piece) => "text" in piece && /^"\S$/.test(piece.text));
    }),
    { numRuns: 2000 },
  );
});

test("inserts breaks and nowrap spans for quotes, placeholders, paths, and camelCase", () => {
  const cases: readonly [string, readonly Piece[]][] = [
    [
      '{a_ "}',
      [
        { kind: "text", text: "{a_ " },
        { kind: "nowrap", text: '"}' },
      ],
    ],
    [
      'run "logbrew.read"',
      [
        { kind: "text", text: "run " },
        { kind: "nowrap", text: '"l' },
        { kind: "text", text: "ogbrew" },
        { kind: "break" },
        { kind: "text", text: '.read"' },
      ],
    ],
    [
      "/v1/issues/{issue_id}/eventCount",
      [
        { kind: "text", text: "/v1" },
        { kind: "break" },
        { kind: "text", text: "/issues" },
        { kind: "break" },
        { kind: "text", text: "/{issue_id}" },
        { kind: "break" },
        { kind: "text", text: "/event" },
        { kind: "break" },
        { kind: "text", text: "Count" },
      ],
    ],
  ];
  for (const [input, expected] of cases) {
    expect(render(input)).toEqual([...expected]);
  }
});
