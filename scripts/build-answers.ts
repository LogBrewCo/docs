import type { Language, Page } from "./answers";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { collectPages, parseDocsConfig } from "./check-site-audit";
import config from "../docs.json";

const root = join(import.meta.dir, "..");
const folder = join(root, "answers");

const languages: Record<string, Language> = {
  en: {
    examples: ["How do I install the CLI?", "How do I rotate an ingest key?"],
    empty: "The docs don’t cover that question. Try a product name or a command.",
    ignore: "a an and are at be can could do does for from get give how i if in is it me my of on or please show should the to use using want what when where which why with would you your there app",
  },
  tr: {
    examples: ["CLI nasıl kurulur?", "Alım anahtarını nasıl yenilerim?"],
    empty: "Belgelerde bu sorunun yanıtı yok. Bir ürün adı veya komut deneyin.",
    ignore: "bir bu ve ne nedir nasıl nerede için ile yaparım mi mu",
  },
  de: {
    examples: ["Wie installiere ich die CLI?", "Wie richte ich MCP ein?"],
    empty: "Die Dokumentation beantwortet diese Frage nicht. Versuche es mit einem Produktnamen oder Befehl.",
    ignore: "wie kann ich die der das einen ein eine den für in mit ist zu was wo richte",
  },
  es: {
    examples: ["¿Cómo instalo la CLI?", "¿Cómo conecto un cliente MCP?"],
    empty: "La documentación no responde a esta pregunta. Prueba con un producto o un comando.",
    ignore: "como puedo el la los las un una de del en para que es con donde",
  },
  ja: {
    examples: ["CLI をインストールするには？", "MCP に接続するには？"],
    empty: "ドキュメントに回答がありません。製品名やコマンドでお試しください。",
    ignore: "を は で が に の と する し ます か どう です 方法 たい",
  },
  fr: {
    examples: ["Comment installer la CLI ?", "Comment connecter un client MCP ?"],
    empty: "La documentation ne répond pas à cette question. Essayez un nom de produit ou une commande.",
    ignore: "comment puis je le la les l un une des du de a avec pour sur est que en ou",
  },
  "pt-BR": {
    examples: ["Como instalar a CLI?", "Como conectar um cliente MCP?"],
    empty: "A documentação não responde a essa pergunta. Tente um nome de produto ou um comando.",
    ignore: "como posso o a os as de do da no na um uma com para que e em onde",
  },
  it: {
    examples: ["Come si installa la CLI?", "Come si collega un client MCP?"],
    empty: "La documentazione non risponde a questa domanda. Prova con il nome di un prodotto o un comando.",
    ignore: "come posso si il lo la gli le i un una di del della e per da in con che dove",
  },
  nl: {
    examples: ["Hoe installeer ik de CLI?", "Hoe verbind ik een MCP-client?"],
    empty: "De documentatie geeft hier geen antwoord op. Probeer een productnaam of opdracht.",
    ignore: "hoe kan ik de het een met voor op van naar in is wat waar",
  },
  vi: {
    examples: ["Cài đặt CLI như thế nào?", "Làm sao để kết nối với MCP?"],
    empty: "Tài liệu chưa trả lời câu hỏi này. Hãy thử tên sản phẩm hoặc lệnh.",
    ignore: "lam sao de nhu the nao toi co the voi la gi o dau",
  },
  "zh-Hans": {
    examples: ["如何安装 CLI？", "如何连接 MCP 客户端？"],
    empty: "文档未涵盖这个问题。请试试产品名称或命令。",
    ignore: "如何 怎么 怎样 我 可以 在 的 是 什么 使用 吗 要",
  },
  ko: {
    examples: ["CLI 설치 방법은?", "MCP 연결 방법은?"],
    empty: "문서에 답변이 없습니다. 제품 이름이나 명령어로 다시 시도하세요.",
    ignore: "어떻게 방법은 방법 알려 주세요 하나요",
  },
  id: {
    examples: ["Bagaimana cara menginstal CLI?", "Bagaimana cara menghubungkan klien MCP?"],
    empty: "Dokumentasi belum membahas pertanyaan ini. Coba nama produk atau perintah.",
    ignore: "bagaimana cara untuk dari ke di apa itu dengan saya bisa yang",
  },
  pl: {
    examples: ["Jak zainstalować CLI?", "Jak połączyć klienta MCP?"],
    empty: "W dokumentacji nie ma odpowiedzi na to pytanie. Spróbuj podać nazwę produktu lub polecenie.",
    ignore: "jak moge do z w na i co to jest gdzie",
  },
  ar: {
    examples: ["كيف أثبّت CLI؟", "كيف أدوّر مفتاح الاستيعاب؟"],
    empty: "لا تتناول الوثائق هذا السؤال. جرّب اسم منتج أو أمرًا.",
    ignore: "كيف يمكنني ما هو هي من في على الى عن مع هل اين اريد ان",
  },
};

function plain(text: string): string {
  return text.replaceAll(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
    .replaceAll(/<\/?(?:span|strong|em|code)\b[^>]*>|`|\*\*/gu, "")
    .replaceAll(/\s+/gu, " ").trim();
}

export function mcpIntro(body: string) {
  const first = body.trim().split(/\n\s*\n/u, 1)[0] ?? "";
  for (const [, value] of first.matchAll(/`([^`\n]+)`/gu)) {
    if (value === "https://logbrew.co/mcp") return plain(first);
  }
  return undefined;
}

const cjkPattern = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

function stripSection(text: string): string {
  return text.replaceAll(/<\/?section>/gu, "").trim();
}

export function extractPage(route: string, mdx: string, copy: Language): Page {
  const frontmatter = mdx.match(/^---\r?\n([^]*?)\r?\n---\r?\n([^]*)$/u);
  const metadata = frontmatter?.[1];
  const body = frontmatter?.[2];
  const title = metadata?.match(/^title: "(.+)"$/mu)?.[1];
  const summary = metadata?.match(/^description: "(.+)"$/mu)?.[1];
  if (!title || !summary || !body) throw new Error("Missing page metadata for " + route);

  const page: Page = ["/" + route, plain(title)];
  const slug = route.split("/").at(-1);
  const intro = (text: string) => plain(text.split(/\n\s*\n/u)[0] ?? "");

  if (slug === "terminology") {
    for (const block of body.split(/\n\s*\n/u)) {
      const lines = block.trim().split("\n");
      if (lines.length < 3 || !/^\|[\s:|-]+\|$/u.test(lines[1] ?? "")) continue;
      for (const row of lines.slice(2)) {
        const match = row.match(/^\| ([^|\n]+) \| ([^|\n]+) \|$/u);
        if (match?.[1] && match[2]) page.push([plain(match[1]), plain(match[2])]);
      }
    }
    for (const [, term, meaning] of body.matchAll(/<Accordion title="([^"]+)">([^]*?)<\/Accordion>/gu)) {
      if (term && meaning) page.push([term, intro(meaning.trim())]);
    }
  }
  if (slug === "sdk-ingestion") {
    const instructions = body.match(/(?:^\d+\. .+(?:\n[ \t]+\S.*)*\n){4,}^\d+\. .+(?:\n[ \t]+\S.*)*/mu)?.[0];
    if (instructions) page.push(["send logs", plain(instructions)], ["install SDK", plain(instructions)]);
    for (const [, name, command] of body.matchAll(/^\| \[([^\]]+)\]\([^)]+\) \| `([^`\n]+)` \|$/gmu)) {
      if (name && command) page.push(["setup install " + name + " SDK", plain(summary), command]);
    }
  }
  if (slug === "usage-history-and-plans") {
    for (const table of body.split(/\n\s*\n/u)) {
      if (!table.startsWith("|") || !table.includes("`developer`")) continue;
      const [header, , ...rows] = table.split("\n");
      const fields = plain(header ?? "").split("|");
      for (const row of rows) {
        const cells = plain(row).split("|");
        const text = cells.slice(1, -1).map((cell, i) => fields[i + 1]?.trim() + ": " + cell.trim()).join(" · ");
        page.push([(cells[1] ?? "") + " plan retention how long keep logs " + fields.join(" "), text]);
      }
    }
  }
  if (slug === "rotate-ingest-key") {
    const warning = body.match(/<Warning>([^]*?)<\/Warning>/u)?.[1];
    if (warning) page.push(["leaked exposed compromised key", plain(warning)]);
    const create = body.match(/<Step title="[^"]+">\s*([^]*?)\n\s*\n/u)?.[1];
    if (create) page.push(["create API key", plain(create)]);
    const step = body.split("<Warning>")[0]?.trim().split(/\n\s*\n/u).at(-1);
    if (step) page.push([(copy.examples[1].includes("MCP") ? "" : copy.examples[1]) + " rotate ingest key", plain(step)]);
  }
  if (slug === "mcp") {
    const lead = mcpIntro(body);
    if (lead) {
      page.push(["setup MCP", lead]);
      page.push(["MCP URL setup connect client " + (copy.examples[1].includes("MCP") ? copy.examples[1] : ""), lead]);
    }
  }
  let introDefinition: string | undefined;
  if (slug === "introduction") {
    const firstSection = body.split("</section>", 1)[0] ?? body;
    const definition = firstSection.split(/\n\s*\n/u).find((paragraph) =>
      paragraph.includes("LogBrew") && paragraph.includes("`logbrew`"));
    if (definition) {
      introDefinition = plain(definition);
      page.push(["LogBrew", introDefinition]);
    }
  }
  if (slug === "troubleshooting") page.push(["missing logs", intro(stripSection(body))]);
  if (slug === "projects") {
    const step = body.match(/<Step title="[^"]+">\s*([^]*?)\n\s*\n/u)?.[1];
    if (step) page.push(["create project", plain(step)]);
  }
  if (slug === "cli") page.push(["CLI", intro(stripSection(body))]);
  page.push([slug === "source-maps" ? "upload source maps" : "", plain(summary)]);
  // Keep whole paragraphs. Never split an example or stitch together unrelated steps.
  const sections = body.split(/^<h[23][^>]*>(.+)<\/h[23]>\s*$/gmu);
  for (let i = 0; i < sections.length; i += 2) {
    const section = sections[i] ?? "";
    const heading = plain(sections[i - 1] ?? "");
    const paragraphs = section.replaceAll(/```[^]*?```/gu, "").split(/\n\s*\n/u);
    const lead = paragraphs
      .filter((value) => !/^(?:\[[^\]]+\]\([^)]+\)\s*)+$/u.test(value.trim()))
      .map((value) => plain(value))
      .find((text) => {
        const minLength = cjkPattern.test(text) ? 18 : 45;
        return text !== introDefinition && text.length >= minLength && text.length <= 360 &&
          !/[<>|{}]|^[-#*\d]|[:：]$/u.test(text);
      });
    if (lead && (page.length < 9 || section.includes("retry_after_seconds"))) {
      page.push([heading + (heading.includes("429") ? " fix error" : ""), lead]);
    }

    for (const match of section.matchAll(/```(?:bash|sh|shell) *([^\n]*)\n([^]*?)\n\s*```/gu)) {
      const command = match[2]?.trim();
      if (!command || command.length > 140 || /[<$\\]|&&/u.test(command)) continue;
      if (!/^(?:npx logbrew-cli@latest setup$|brew tap |brew trust |npm install |cargo install |docker run --rm logbrew\/cli --version$|(?:python3 -m )?pip install |(?:claude|codex) mcp add |logbrew (?:login|status|mcp install)\b)/u.test(command)) continue;
      const topic = [heading, match[1] ?? ""];
      if (command.startsWith("docker run") && slug === "cli") topic[0] = "Docker";
      if (slug === "cli" && command === "npm install -g logbrew-cli@latest") {
        topic.push(copy.examples[0], "install CLI");
      }
      if (slug === "quickstart" && command === "npx logbrew-cli@latest setup") {
        page.push(["setup", plain(summary), command], ["send first log", plain(summary), command]);
      }
      if (command.startsWith("logbrew login")) topic.push("login");
      const label = slug === "cli" && heading ? [heading, match[1]].filter(Boolean).join(" · ") : plain(summary);
      page.push([plain(topic.join(" ")), label, command]);
    }
  }
  return page;
}

function extract(route: string, copy: Language): Page {
  return extractPage(route, readFileSync(join(root, route + ".mdx"), "utf8"), copy);
}

export function* indexes() {
  for (const { language, tabs } of parseDocsConfig(config).languages) {
    const copy = languages[language];
    if (!copy) throw new Error("Missing answer labels for " + language);
    const pages = (tabs ?? []).flatMap((tab) => collectPages(tab.groups)).map((route) => extract(route, copy));
    const text = "[" + JSON.stringify(copy) + ",\n" + pages.map((page) => JSON.stringify(page)).join(",\n") + "\n]\n";
    yield { path: join(folder, language + ".json"), text, pages };
  }
}

export async function bundle() {
  const build = await Bun.build({
    entrypoints: [join(import.meta.dir, "ask.ts")],
    target: "browser",
    format: "iife",
    minify: true,
  });
  if (!build.success || !build.outputs[0]) throw new AggregateError(build.logs);
  return build.outputs[0].text();
}

function publish(file: string, content: string) {
  if (existsSync(file) && readFileSync(file, "utf8") === content) return;
  writeFileSync(file + ".new", content);
  renameSync(file + ".new", file);
}

if (import.meta.main) {
  publish(join(root, "ask.js"), await bundle());
  mkdirSync(folder, { recursive: true });
  for (const { path, text } of indexes()) publish(path, text);
}
