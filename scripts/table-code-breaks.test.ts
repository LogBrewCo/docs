import { expect, test } from "bun:test";
import fc from "fast-check";
import { readFileSync } from "node:fs";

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
  new Function("document", "MutationObserver", "requestAnimationFrame", "NodeFilter", source)(
    document,
    observer,
    () => 0,
    { SHOW_TEXT: 4 },
  );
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

const codeValue = fc.oneof(
  fc.string({ unit: fc.constantFrom("a", "z", "Q", "7", "/", ".", "_", "-", "{", "}", '"', " ", ":") }),
  fc.string({ unit: "binary" }),
);

test("keeps every character of the value, so a copy, a search, and a screen reader read it unchanged", () => {
  fc.assert(fc.property(codeValue, (value) => textOf(render(value)) === value), { numRuns: 2000 });
});

test("breaks only before a slash, a dot, an underscore, or an opening brace, or inside a camelCase name", () => {
  fc.assert(
    fc.property(codeValue, (value) =>
      breakOffsets(render(value)).every((at) => {
        const [before, after] = [value[at - 1] ?? "", value[at] ?? ""];
        return (/[/._{]/.test(after) && !/[/._{]/.test(before)) || (/[a-z0-9]/.test(before) && /[A-Z]/.test(after));
      }),
    ),
    { numRuns: 2000 },
  );
});

test("never breaks inside a placeholder in braces", () => {
  fc.assert(
    fc.property(codeValue, (value) => {
      const breaks = breakOffsets(render(value));
      return [...value.matchAll(/\{[^{}]*\}/g)].every(
        ({ index, 0: placeholder }) => !breaks.some((at) => at > index && at < index + placeholder.length),
      );
    }),
    { numRuns: 2000 },
  );
  expect(render('{a_ "}')).toEqual([
    { kind: "text", text: "{a_ " },
    { kind: "nowrap", text: '"}' },
  ]);
});

test("keeps an opening quote on the same line as the character after it", () => {
  fc.assert(
    fc.property(codeValue, (value) =>
      render(value)
        .filter((piece) => piece.kind === "nowrap")
        .every((piece) => "text" in piece && /^"\S$/.test(piece.text)),
    ),
    { numRuns: 2000 },
  );
  expect(render('run "logbrew.read"')).toEqual([
    { kind: "text", text: "run " },
    { kind: "nowrap", text: '"l' },
    { kind: "text", text: "ogbrew" },
    { kind: "break" },
    { kind: "text", text: ".read\"" },
  ]);
  expect(render("/v1/issues/{issue_id}/eventCount")).toEqual([
    { kind: "text", text: "/v1" },
    { kind: "break" },
    { kind: "text", text: "/issues" },
    { kind: "break" },
    { kind: "text", text: "/{issue_id}" },
    { kind: "break" },
    { kind: "text", text: "/event" },
    { kind: "break" },
    { kind: "text", text: "Count" },
  ]);
});
