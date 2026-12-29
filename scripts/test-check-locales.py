#!/usr/bin/env python3
"""Unit tests for structural regression guards in scripts/check_locales.py."""

import tempfile
import unittest
from pathlib import Path

import check_locales


def write_page(root: Path, rel: str, content: str) -> Path:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")
    return path


class CheckLocalesGuardsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.orig_root = check_locales.ROOT
        check_locales.ROOT = self.root

    def tearDown(self) -> None:
        check_locales.ROOT = self.orig_root
        self.tmp.cleanup()

    def test_catches_malformed_table_row_missing_trailing_pipe(self) -> None:
        en = (
            '---\ntitle: "MCP"\ndescription: "Clean."\n---\n\n'
            "| A | B | C |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n"
        )
        tr = (
            '---\ntitle: "MCP"\ndescription: "Sauber."\n---\n\n'
            "| A | B | C |\n| --- | --- | --- |\n| 1 | 2 | 3 | Glued prose.\n"
        )
        write_page(self.root, "guides/mcp.mdx", en)
        write_page(self.root, "de/guides/mcp.mdx", tr)
        errors: list[str] = []
        check_locales.check_page("guides/mcp", "de", errors)
        self.assertTrue(any("missing trailing `|`" in e for e in errors), errors)
        self.assertTrue(any("column count" in e for e in errors), errors)

    def test_catches_table_row_count_drift_vs_english(self) -> None:
        en = (
            '---\ntitle: "Workers"\ndescription: "Clean."\n---\n\n'
            "| S | C | F |\n| --- | --- | --- |\n| a | b | c |\n| d | e | f |\n"
        )
        tr = (
            '---\ntitle: "Workers"\ndescription: "Sauber."\n---\n\n'
            "| S | C | F |\n| --- | --- | --- |\n| a | b | c |\n"
        )
        write_page(self.root, "guides/workers.mdx", en)
        write_page(self.root, "de/guides/workers.mdx", tr)
        errors: list[str] = []
        check_locales.check_page("guides/workers", "de", errors)
        self.assertTrue(any("row count differs from English (1 vs 2 data rows)" in e for e in errors), errors)

    def test_catches_heading_count_drift_and_allows_zh_hans_additions(self) -> None:
        en = (
            '---\ntitle: "Guide"\ndescription: "Clean."\n---\n\n'
            "<h2 noAnchor>One</h2>\n\n<h3 noAnchor>Sub</h3>\n"
        )
        tr_missing = '---\ntitle: "Guide"\ndescription: "Sauber."\n---\n\n<h2 noAnchor>Eins</h2>\n'
        write_page(self.root, "guides/ollama.mdx", en)
        write_page(self.root, "de/guides/ollama.mdx", tr_missing)
        errors: list[str] = []
        check_locales.check_page("guides/ollama", "de", errors)
        self.assertTrue(any("heading count differs from English" in e for e in errors), errors)

        zh_extra = (
            '---\ntitle: "MCP"\ndescription: "说明"\n---\n\n'
            "<h2 noAnchor>一</h2>\n\n<h2 noAnchor>常见问答</h2>\n\n<h3 noAnchor>子项</h3>\n"
        )
        write_page(self.root, "guides/mcp.mdx", en)
        write_page(self.root, "zh-Hans/guides/mcp.mdx", zh_extra)
        zh_errors: list[str] = []
        check_locales.check_page("guides/mcp", "zh-Hans", zh_errors)
        self.assertEqual(zh_errors, [])

    def test_catches_frontmatter_description_backticks(self) -> None:
        page = '---\ntitle: "CLI"\ndescription: "Read logs with `--json`."\n---\n\nBody.\n'
        path = write_page(self.root, "quickstart.mdx", page)
        errors: list[str] = []
        check_locales.check_content("quickstart.mdx", check_locales.parse(path), errors)
        self.assertTrue(any("Markdown backticks from frontmatter description" in e for e in errors), errors)

    def test_catches_bare_url_glued_to_non_ascii_text(self) -> None:
        bad = (
            '---\ntitle: "Fly"\ndescription: "Clean."\n---\n\n'
            "| A | B |\n| --- | --- |\n| 404 | https://api.logbrew.co/v1/logs로 설정하세요. |\n"
        )
        good = (
            '---\ntitle: "Fly"\ndescription: "Clean."\n---\n\n'
            "| A | B |\n| --- | --- |\n| 404 | `https://api.logbrew.co/v1/logs`로 설정하세요. |\n"
        )
        bad_path = write_page(self.root, "ko/guides/fly-io.mdx", bad)
        good_path = write_page(self.root, "ko/guides/fly-io-ok.mdx", good)
        bad_errors: list[str] = []
        good_errors: list[str] = []
        check_locales.check_content("ko/guides/fly-io.mdx", check_locales.parse(bad_path), bad_errors)
        check_locales.check_content("ko/guides/fly-io-ok.mdx", check_locales.parse(good_path), good_errors)
        self.assertTrue(any("wrap bare URL in backticks" in e for e in bad_errors), bad_errors)
        self.assertEqual(good_errors, [])


if __name__ == "__main__":
    unittest.main()
