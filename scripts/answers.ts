export type Language = {
  examples: [string, string];
  empty: string;
  ignore: string;
};
export type Passage = [heading: string, text: string, command?: string];
export type Page = [route: string, title: string, ...passages: Passage[]];
export type Index = [Language, ...Page[]];

function normalize(text: string) {
  return text.toLowerCase().normalize("NFD").replaceAll(/[\u0300-\u036f\u064b-\u065f]/gu, "")
    .normalize("NFC").replaceAll(/\bcommand line(?: interface)?\b/gu, "cli")
    .replaceAll(/\b(?:set up|get started|getting started)\b/gu, "setup")
    .replaceAll(/\b(?:sign|log)[ -]in\b/gu, "login")
    .replaceAll(/\b(log|trace|issue|key|project|event|limit|span|error|plan|map|metric)s\b/gu, "$1")
    .replaceAll(/[^\p{L}\p{N}+#]+/gu, " ").trim();
}

function validIndex(data: unknown): data is Index {
  if (!Array.isArray(data) || data.length < 2) return false;
  const rows: unknown[] = data;
  const [copy, ...pages] = rows;
  if (!copy || typeof copy !== "object" || !("examples" in copy) || !Array.isArray(copy.examples) ||
      copy.examples.length !== 2 || !copy.examples.every((label) => typeof label === "string") ||
      !("ignore" in copy) || typeof copy.ignore !== "string" ||
      !("empty" in copy) || typeof copy.empty !== "string") return false;
  return pages.every((page) => Array.isArray(page) && page.length >= 3 &&
    typeof page[0] === "string" && /^\/[\w-]+(?:\/[\w-]+)*$/u.test(page[0]) &&
    typeof page[1] === "string" && page.slice(2).every((part: unknown) =>
      Array.isArray(part) && (part.length === 2 || part.length === 3) &&
      part.every((field) => typeof field === "string")));
}

export function prepare(data: unknown, locale: string) {
  if (!validIndex(data)) throw new Error("Invalid docs index");
  const [copy, ...pages] = data;
  const ignored = new Set(normalize(copy.ignore).split(" "));
  const passages = pages.flatMap(([path, title, ...sections]) => {
    const name = normalize(title);
    const slug = normalize(path.split("/").at(-1) ?? "");
    return sections.map(([heading, text, command]) => ({
      path, title, text, command, name, slug,
      section: normalize(heading), body: normalize(text), code: normalize(command ?? ""),
    }));
  });
  const segmenter = new Intl.Segmenter(locale, { granularity: "word" });
  const answer = (question: string) => {
    const query = normalize(question);
    const words = [...segmenter.segment(query)]
      .filter((part) => part.isWordLike && !ignored.has(part.segment))
      .map((part) => part.segment);
    const terms = [...new Set(words.filter((word) => word !== "logbrew" || words.length === 1))];
    if (!terms.length) return null;

    const phrase = terms.join(" ");
    const matchers = terms.map((term) => /^[a-z0-9]+$/u.test(term)
      ? (value: string) => (" " + value + " ").includes(" " + term + " ")
      : (value: string) => value.includes(term));
    let best = null;
    let highest = 0;
    for (const row of passages) {
      let score = 0;
      let hits = 0;
      let subject = false;
      for (const contains of matchers) {
        const title = contains(row.name);
        const heading = contains(row.section);
        const body = contains(row.body);
        const code = contains(row.code);
        if (title || heading || body || code) hits++;
        if (title || heading) subject = true;
        score += Number(title) * 5 + Number(heading) * 3 + Number(body) * 2 + Number(code);
      }
      // A passing mention in the body is too weak to answer a single-word question.
      if (!subject || hits < Math.ceil(terms.length * 0.8)) continue;
      if (row.section === phrase) score += 24;
      if (row.section.includes(query)) score += 20;
      if (row.section.includes(phrase)) score += 4;
      if (terms.includes(row.slug)) score += 5;
      if (row.slug && phrase.includes(row.slug)) score += 6;
      if (row.command && terms.length === 1 && !row.section.includes(phrase)) continue;
      if (row.command && !terms.some((term) => row.code.includes(term)) &&
          !row.section.includes(query) && !matchers.every((matches) => matches(row.section))) continue;
      if (row.command && row.section.includes(query)) score += 8;
      if (score > highest) {
        highest = score;
        best = row;
      }
    }
    return best;
  };
  return { copy, answer };
}
