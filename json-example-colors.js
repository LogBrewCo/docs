// A long JSON example in a closed section is plain text. With highlighting, each token is a text
// node in the served page, and the page passes the size at which site audits call it too much
// content. When a reader opens the section, this script gives the example the theme's JSON token
// colors, as on every other JSON code block. The text, copy, and search stay the same. A block
// that is not valid JSON stays plain.
(() => {
  const TOKEN = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b|([{}[\],:])/g;

  const token = (text, kind) => {
    const span = document.createElement("span");
    const color = `var(--mint-token-${kind})`;
    span.style.color = color;
    span.style.setProperty("--shiki-dark", color);
    span.textContent = text;
    return span;
  };

  const colored = (line) => {
    const parts = [];
    let end = 0;
    for (const match of line.matchAll(TOKEN)) {
      if (match.index > end) parts.push(line.slice(end, match.index));
      const [, string, colon, number, literal] = match;
      if (string && colon) parts.push(token(string, "keyword"), token(colon, "punctuation"));
      else if (string) parts.push(token(string, "string-expression"));
      else if (number || literal) parts.push(token(match[0], "constant"));
      else parts.push(token(match[0], "punctuation"));
      end = match.index + match[0].length;
    }
    if (end < line.length) parts.push(line.slice(end));
    return parts;
  };

  const color = (section) => {
    for (const code of section.querySelectorAll('pre[language="text"] code:not([data-json-colors])')) {
      code.dataset.jsonColors = "";
      try {
        JSON.parse(code.textContent);
      } catch {
        continue;
      }
      for (const line of code.querySelectorAll(".line")) line.replaceChildren(...colored(line.textContent));
    }
  };

  document.addEventListener("toggle", (event) => event.target.open && color(event.target), true);
  for (const section of document.querySelectorAll("details[open]")) color(section);
})();
