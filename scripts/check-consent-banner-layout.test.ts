// The consent card is fixed to the bottom of the window, so on a phone it can cover the first
// paragraph, a focused link, or a copy control. This test reads the stylesheet and the script and
// checks the contract that keeps the card out of the way at 320 px and 375 px, and that a choice
// gives the reading area back.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const style = readFileSync(join(root, "style.css"), "utf8");
const script = readFileSync(join(root, "analytics-consent.js"), "utf8");

// The body of the first `@media` block whose query matches `query`, braces balanced.
const mediaBlock = (query: string): string => {
  const at = style.indexOf(`@media ${query}`);
  if (at < 0) return "";
  const open = style.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < style.length; i += 1) {
    if (style[i] === "{") depth += 1;
    if (style[i] === "}") {
      depth -= 1;
      if (depth === 0) return style.slice(open + 1, i);
    }
  }
  return "";
};

// The declarations of the first rule whose selector is exactly `selector`, inside `css`.
const rule = (css: string, selector: string): string => {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) return "";
  const end = css.indexOf("}", at);
  return css.slice(at, end);
};

test("the consent card keeps to the lower part of a phone screen", () => {
  const phone = mediaBlock("(width < 27rem)");
  expect(phone).toContain(".lb-consent {");
  const card = rule(phone, ".lb-consent");
  expect(card).toContain("max-height: 45dvh");
  expect(card).toContain("inset-inline: 0");
  expect(card).toContain("width: auto");
});

test("the consent text scrolls inside the card when it does not fit", () => {
  const phone = mediaBlock("(width < 27rem)");
  const text = rule(phone, ".lb-consent p");
  expect(text).toContain("overflow-y: auto");
  expect(text).toContain("max-height: 30dvh");
});

test("focused links and anchors stop above the consent card", () => {
  expect(style).toContain("scroll-padding-bottom: var(--lb-consent-space, 0px)");
  expect(script).toContain('setProperty("--lb-consent-space"');
  // The reserved space follows the card's measured height, not a fixed guess.
  expect(script).toContain("banner.offsetHeight");
});

test("either consent choice gives the reading area back", () => {
  const close = script.slice(script.indexOf("const closeBanner"), script.indexOf("const decide"));
  expect(close).toContain('removeProperty("--lb-consent-space")');
  const decide = script.slice(script.indexOf("const decide"), script.indexOf("const button"));
  expect(decide).toContain("closeBanner()");
  expect(decide).toContain('choice === "denied"');
  expect(decide).toContain('choice === "granted"');
});
