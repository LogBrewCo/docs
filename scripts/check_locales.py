#!/usr/bin/env python3
"""Check that every translated page keeps the contract of its English page.

A translated page lives at <locale>/<page>.mdx and translates <page>.mdx.
The check fails when a locale misses or adds a page, or when a page changes
code blocks, inline code, links, anchors, components, frontmatter keys,
Markdown tables, h2/h3 headings, or navigation, or when it names the old
`otlphttp` Collector exporter outside the note for Collectors before 0.144.0.
It also checks for titles over 60 characters, Markdown backticks in frontmatter
descriptions, paragraphs that run into tables, malformed table rows, bare URLs
glued to non-ASCII text, and product terms that drifted from the approved term
in <locale>/reference/terminology.mdx. Run it with no arguments for every
locale, or name locales.
"""

import json
import re
import sys
import unicodedata
from collections import Counter
from pathlib import Path
from typing import TypedDict

LOCALES = ["tr", "de", "es", "ja", "fr", "pt-BR", "it", "nl", "vi",
           "zh-Hans", "ko", "id", "pl", "ar"]
ROOT = Path(__file__).resolve().parent.parent
FENCE = re.compile(r"^( *)(`{3,}|~{3,}).*?^\1\2[ \t]*$", re.M | re.S)
INLINE = re.compile(r"`[^`\n]+(?:\n[^`\n]+)*`")
LINK = re.compile(r"\]\(([^)\s]+)\)|href=\"([^\"]+)\"")
COMPONENT = re.compile(r"<([A-Z][A-Za-z]*)[\s>/]")
FRONTMATTER = re.compile(r"\A---\n(.*?)\n---\n", re.S)
TABLE_SEP = re.compile(r"^\|[\s:|-]+\|?$")
H2_RE = re.compile(r"<h2\b|^##(?!#)\s", re.M)
H3_RE = re.compile(r"<h3\b|^###(?!#)\s", re.M)
MD_LINK_OR_HREF = re.compile(r"\[[^\]]*\]\([^)]+\)|href=\"[^\"]+\"|<https?://[^>]+>")
BARE_URL_NONASCII = re.compile(r"https?://[A-Za-z0-9._~:/?#\[\]@!$&'*+,;=%-]+([^\x00-\x7f])")
# Simplified Chinese pages that carry extra Chinese FAQ/checklist headings so
# language detectors recognize the locale alongside English code and identifiers.
ZH_HANS_EXTRA_HEADING_PAGES = frozenset({
    "concepts/distributed-tracing",
    "concepts/structured-logging",
    "guides/android",
    "guides/express-logging",
    "guides/flask",
    "guides/github-action",
    "guides/laravel",
    "guides/mcp",
    "guides/mcp-clients",
    "guides/n8n",
    "guides/nextjs",
    "guides/node-logging",
    "guides/openrouter",
    "guides/opentelemetry",
    "guides/python-logging",
    "guides/rails",
    "guides/react-native",
    "guides/sdk-ingestion",
    "guides/send-python-logs",
    "guides/source-maps",
    "guides/strands-agents",
    "guides/supabase",
    "guides/vercel",
    "guides/vscode",
    "reference/trace-and-span-investigations",
})
EXPORTER_RENAME = ("otlphttp", "otlp_http", "0.144.0")
EXPORTER_RENAME_RE = re.compile(r"(?<!otelcol\.exporter\.)\botlphttp\b")
# The site serves "<title> - LogBrew". Search tools flag a served title over 70
# characters, so the page title keeps 10 characters for that suffix.
MAX_TITLE = 60
# Variants that drifted into translated pages, mapped to the approved term in
# each locale's reference/terminology.mdx. Code, links, anchors, API paths,
# bold UI labels, and English UI or CLI names are exempt.
TERMS: dict[str, dict[str, str]] = {
    "ar": {r"(?:مفتاح|مفاتيح)\s+(?:ال)?إدخال": "مفتاح الاستيعاب", r"آثار\s+التنقل": "Breadcrumb",
           r"التكديس": "إطار المكدّس"},
    "de": {r"Stack-Frame": "Stackframe", r"Exception-Kette": "Ausnahmekette", r"\bBreadcrumbs?\b": "vorheriger Schritt"},
    "es": {r"migas?\s+de\s+(?:rastro|pan)": "paso anterior", r"(?<!\()\bbreadcrumbs?\b(?!\))": "paso anterior"},
    "fr": {r"\bissues?\b(?!\s+d[eu'’])": "problème"},
    "id": {r"\b[Ii]ssues?\b": "masalah", r"\b[Ee]vents?\b(?!\s+(?:loop|handler|Viewer)\b)": "peristiwa"},
    "it": {r"\b[Cc]hiav[ei]\s+di\s+acquisizione": "chiave di ingestione", r"\b[Ss]tack\s+frame": "frame dello stack",
           r"\b[Ii]ssues?\b": "problema"},
    "ja": {r"イシュー": "課題", r"(?<!直前の手順（)ブレッドクラム|パンくず": "直前の手順"},
    "nl": {r"invoersleutel": "ingest-sleutel"},
    "pl": {r"\bklucz\w*\s+przesyłania": "klucz wysyłania", r"\bślad\w*\s+nawigacji": "breadcrumb"},
    "pt-BR": {r"\b[Ii]ssues?\b": "problema"},
    "tr": {r"\bveri\s+alma\s+anahtar": "alım anahtarı", r"\biz\s+kırıntı": "önceki adım", r"\b[Ee]ylem": "aksiyon",
           r"\b[Yy]apay\s+zek[aâ]\s+(?:asistan|ajan|agent)": "AI agent",
           r"\b[Kk]odlama\s+asistan": "AI agent"},
    "vi": {r"\bkhóa\s+nạp\b": "khóa gửi dữ liệu", r"\bnhật\s+ký\b(?!\s+thay\s+đổi)": "log",
           r"\b[Dd]ấu\s+vết\b(?!\s+ngăn\s+xếp)": "trace"},
    "zh-Hans": {r"采集密钥": "接入密钥", r"产品行为": "产品操作", r"面包屑": "操作记录", r"故障排查": "排查常见问题"},
}
TERM_EXEMPT = re.compile(r"\]\([^)]*\)|\b(?:id|href)=\"[^\"]*\"|\btitle=\"[a-z]+\"|\*\*[^*\n]+\*\*"
                         r"|\bNew Issue\b|\ban issue\b|\blogs, issues, actions\b|\| issues \(|/api/[^\s,\"`]+")


class ParsedPage(TypedDict):
    meta: dict[str, str]
    fences: list[str]
    inline: set[str]
    links: list[str]
    components: Counter[str]
    paragraphs: list[str]
    prose: str
    tables: list[list[int]]
    malformed_tables: list[str]
    headings: tuple[int, int]
    text: str


def table_row_columns(line: str) -> int:
    masked = INLINE.sub(lambda match: match.group(0).replace("|", "_"), line)
    stripped = masked.strip()
    if stripped.startswith("|"):
        stripped = stripped[1:]
    if stripped.endswith("|"):
        stripped = stripped[:-1]
    return len(re.split(r"(?<!\\)\|", stripped))


def extract_tables(prose: str) -> tuple[list[list[int]], list[str]]:
    tables: list[list[int]] = []
    malformed: list[str] = []
    lines = prose.splitlines()
    index = 0
    while index < len(lines):
        if lines[index].lstrip().startswith("|"):
            block: list[str] = []
            while index < len(lines) and lines[index].lstrip().startswith("|"):
                block.append(lines[index].strip())
                index += 1
            if len(block) >= 2 and TABLE_SEP.match(block[1]) and "-" in block[1]:
                cols: list[int] = []
                for row in block:
                    if not row.endswith("|"):
                        malformed.append(f"table row missing trailing `|`: {row[:80]}")
                    cols.append(table_row_columns(row))
                if len(set(cols)) > 1:
                    malformed.append(f"table row column count mismatch {cols}: {block[0][:80]}")
                tables.append(cols)
        else:
            index += 1
    return tables, malformed


def pages(nav: object) -> list[tuple[str, str | int]]:
    """Flatten tabs, groups, and pages into a list of (kind, value) items."""
    out: list[tuple[str, str | int]] = []
    items = nav if isinstance(nav, list) else [nav]
    for item in items:
        if isinstance(item, str):
            out.append(("page", item))
            continue
        if not isinstance(item, dict):
            continue
        href = item.get("href")
        if isinstance(href, str):
            out.append(("href", href))
        for key in ("tabs", "groups", "pages"):
            if key in item and isinstance(item[key], list):
                out.append((key, len(item[key])))
                out += pages(item[key])
    return out


def parse(path: Path) -> ParsedPage:
    text = path.read_text(encoding="utf-8")
    match = FRONTMATTER.match(text)
    meta: dict[str, str] = {}
    if match:
        for line in match.group(1).splitlines():
            key, _, value = line.partition(":")
            meta[key.strip()] = value.strip().strip('"')
    body = text[match.end():] if match else text
    fences = [m.group(0) for m in FENCE.finditer(body)]
    prose = FENCE.sub("", body)
    links = [a or b for a, b in LINK.findall(prose)]
    tables, malformed_tables = extract_tables(prose)
    return {
        "meta": meta,
        "fences": fences,
        "inline": {" ".join(code.split()) for code in INLINE.findall(prose)},
        "links": links,
        "components": Counter(COMPONENT.findall(INLINE.sub("", prose))),
        "paragraphs": re.split(r"\n[ \t]*\n", prose),
        "prose": prose,
        "tables": tables,
        "malformed_tables": malformed_tables,
        "headings": (len(H2_RE.findall(prose)), len(H3_RE.findall(prose))),
        "text": text,
    }


def localize(link: str, locale: str) -> str:
    if link.startswith("/") and not re.search(r"\.\w+(#|$)", link):
        return f"/{locale}{link}"
    return link


def check_content(where: str, page: ParsedPage, errors: list[str]) -> None:
    old, new, since = EXPORTER_RENAME
    if "`" in page["meta"].get("description", ""):
        errors.append(f"{where}: remove Markdown backticks from frontmatter description")
    errors.extend(f"{where}: {issue}" for issue in page["malformed_tables"])
    if any(EXPORTER_RENAME_RE.search(fence) for fence in page["fences"]):
        errors.append(f"{where}: a code block uses `{old}`; use `{new}`")
    for paragraph in page["paragraphs"]:
        if re.search(r"^\|.*\|[ \t]*\n\w[^|\n]*$", paragraph, re.M):
            errors.append(f"{where}: add a blank line after the table so the next paragraph is not a row")
        if EXPORTER_RENAME_RE.search(paragraph) and not (new in paragraph and since in paragraph):
            errors.append(f"{where}: `{old}` outside the note for Collectors before {since}; use `{new}`")
    plain_prose = MD_LINK_OR_HREF.sub("", INLINE.sub("", page["prose"]))
    errors.extend(
        f"{where}: wrap bare URL in backticks so it does not join non-ASCII text: {match.group(0)}"
        for match in BARE_URL_NONASCII.finditer(plain_prose)
        if unicodedata.category(match.group(1)).startswith(("L", "M", "N"))
    )


def check_terms(where: str, locale: str, page: ParsedPage, errors: list[str]) -> None:
    text = INLINE.sub(" ", TERM_EXEMPT.sub(" ", FENCE.sub("", page["text"])))
    for variant, term in TERMS.get(locale, {}).items():
        errors.extend(f"{where}: \"{' '.join(found.split())}\" is not the approved term; use \"{term}\""
                      for found in re.findall(variant, text))


def check_page(page: str, locale: str, errors: list[str]) -> None:
    source, target = ROOT / f"{page}.mdx", ROOT / locale / f"{page}.mdx"
    en, tr = parse(source), parse(target)
    where = f"{locale}/{page}.mdx"
    check_content(where, tr, errors)
    if page != "reference/terminology":
        check_terms(where, locale, tr, errors)
    if set(en["meta"]) != set(tr["meta"]):
        errors.append(f"{where}: frontmatter keys differ from English")
    if any(not value for value in tr["meta"].values()):
        errors.append(f"{where}: empty frontmatter value")
    if en["fences"] != tr["fences"]:
        errors.append(f"{where}: code blocks differ from English")
    errors.extend(f"{where}: inline code differs from English: {code}" for code in sorted(en["inline"] ^ tr["inline"]))
    want = Counter(localize(link, locale) for link in en["links"])
    errors.extend(f"{where}: missing link {link} (x{count})" for link, count in (want - Counter(tr["links"])).items())
    errors.extend(f"{where}: unexpected link {link} (x{count})" for link, count in (Counter(tr["links"]) - want).items())
    if en["components"] != tr["components"]:
        errors.append(f"{where}: components differ from English")
    if len(en["tables"]) != len(tr["tables"]):
        errors.append(f"{where}: table count differs from English ({len(tr['tables'])} vs {len(en['tables'])})")
    else:
        for table_index, (en_table, tr_table) in enumerate(zip(en["tables"], tr["tables"], strict=True), 1):
            if len(en_table) != len(tr_table):
                errors.append(
                    f"{where}: table {table_index} row count differs from English "
                    f"({len(tr_table) - 2} vs {len(en_table) - 2} data rows)"
                )
            elif en_table != tr_table:
                errors.append(
                    f"{where}: table {table_index} column counts differ from English ({tr_table} vs {en_table})"
                )
    en_h2, en_h3 = en["headings"]
    tr_h2, tr_h3 = tr["headings"]
    if locale == "zh-Hans" and page in ZH_HANS_EXTRA_HEADING_PAGES:
        if tr_h2 < en_h2 or tr_h3 < en_h3:
            errors.append(
                f"{where}: heading count below English (h2={tr_h2} vs {en_h2}, h3={tr_h3} vs {en_h3})"
            )
    elif (tr_h2, tr_h3) != (en_h2, en_h3):
        errors.append(
            f"{where}: heading count differs from English (h2={tr_h2} vs {en_h2}, h3={tr_h3} vs {en_h3})"
        )
    for link in set(tr["links"]):
        path, _, anchor = link.partition("#")
        if not anchor or not (path == "" or path.startswith(f"/{locale}/")):
            continue
        file = target if path == "" else ROOT / f"{path.lstrip('/')}.mdx"
        if file.exists() and f'id="{anchor}"' not in file.read_text("utf-8"):
            errors.append(f"{where}: no id=\"{anchor}\" in {file.relative_to(ROOT)}")


def check_titles(errors: list[str]) -> None:
    for path in sorted(ROOT.rglob("*.mdx")):
        if "node_modules" in path.parts:
            continue
        title = parse(path)["meta"].get("title", "")
        if len(title) > MAX_TITLE:
            errors.append(f"{path.relative_to(ROOT)}: title has {len(title)} characters, "
                          f"keep it at {MAX_TITLE} or fewer: {title}")


def main(selected: list[str]) -> int:
    errors: list[str] = []
    check_titles(errors)
    nav = json.loads((ROOT / "docs.json").read_text("utf-8"))["navigation"]
    languages = {item["language"]: item for item in nav.get("languages", [])}
    english = pages(languages.get("en", nav))
    english_pages = [value for kind, value in english if kind == "page" and isinstance(value, str)]
    for page in english_pages:
        check_content(f"{page}.mdx", parse(ROOT / f"{page}.mdx"), errors)
    for locale in selected or LOCALES:
        folder = ROOT / locale
        if not folder.is_dir() and locale not in languages:
            continue
        found = {str(p.relative_to(folder))[:-4] for p in folder.rglob("*.mdx")}
        errors.extend(f"{locale}: missing page {page}" for page in sorted(set(english_pages) - found))
        errors.extend(f"{locale}: page {page} has no English source" for page in sorted(found - set(english_pages)))
        for page in sorted(found & set(english_pages)):
            check_page(page, locale, errors)
        if locale in languages:
            expected = [(kind, f"{locale}/{value}" if kind == "page" else value)
                        for kind, value in english]
            if pages(languages[locale]) != expected:
                errors.append(f"{locale}: navigation differs from English")
    for error in errors:
        print(error)
    print(f"check_locales: {len(errors)} problem(s)")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
