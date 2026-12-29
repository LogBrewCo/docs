#!/usr/bin/env python3
"""Test the page selection, request bodies, and retries of scripts/indexnow.py."""

import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SPEC = importlib.util.spec_from_file_location(
    "indexnow", Path(__file__).resolve().parent / "indexnow.py")
if SPEC is None or SPEC.loader is None:
    raise RuntimeError("could not load scripts/indexnow.py")
indexnow = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(indexnow)

SITE = "https://docs.logbrew.co"
KEY = "example-indexnow-key"


class KeyFileTest(unittest.TestCase):
    def test_repository_has_a_key_file(self):
        key = indexnow.find_key()
        self.assertIsNotNone(key)

    def test_key_file_is_the_root_txt_file_that_holds_its_own_name(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "notes.txt").write_text("notes\n", encoding="utf-8")
            (root / "short.txt").write_text("short\n", encoding="utf-8")
            (root / "example-other-key.txt").write_text("different\n", encoding="utf-8")
            self.assertIsNone(indexnow.find_key(root))
            (root / f"{KEY}.json").write_text(f"{KEY}\n", encoding="utf-8")
            self.assertEqual(indexnow.find_key(root), KEY)
            (root / f"{KEY}.txt").write_text(f"{KEY}\n", encoding="utf-8")
            self.assertEqual(indexnow.find_key(root), KEY)


class SelectionTest(unittest.TestCase):
    def test_changed_pages(self):
        sitemap = {f"{SITE}/quickstart", f"{SITE}/guides/new", f"{SITE}/guides/renamed"}
        diff = "\n".join([
            "M\tquickstart.mdx",
            "A\tguides/new.mdx",
            "A\tguides/unlisted.mdx",
            "D\tguides/old.mdx",
            "D\tde/guides/old.mdx",
            "M\ttr/quickstart.mdx",
            "R095\tguides/moved.mdx\tguides/renamed.mdx",
            "M\tdocs.json",
            "M\tquickstart.mdx",
        ])
        self.assertEqual(indexnow.changed_pages(diff, sitemap), [
            f"{SITE}/quickstart",
            f"{SITE}/guides/new",
            f"{SITE}/guides/old",
            f"{SITE}/guides/moved",
            f"{SITE}/guides/renamed",
        ])

    def test_expected_pages_includes_only_english_mdx_pages(self):
        diff = "\n".join([
            "M\tquickstart.mdx",
            "A\tguides/docker.mdx",
            "R095\tguides/old.mdx\tguides/new.mdx",
            "M\tdocs.json",
            *(f"M\t{locale}/quickstart.mdx" for locale in sorted(indexnow.NON_ENGLISH_LOCALES)),
        ])
        with mock.patch.object(indexnow, "git", return_value=(0, diff)) as git_mock:
            self.assertEqual(
                indexnow.expected_pages("prev", "curr"),
                {f"{SITE}/quickstart", f"{SITE}/guides/docker", f"{SITE}/guides/new"},
            )
            git_mock.assert_called_once()

        localized_only = "\n".join([
            "M\tar/introduction.mdx",
            "A\tpt-BR/guides/docker.mdx",
            "M\tzh-Hans/reference/cli.mdx",
        ])
        with mock.patch.object(indexnow, "git", return_value=(0, localized_only)):
            self.assertEqual(indexnow.expected_pages("prev", "curr"), set())

        self.assertEqual(indexnow.expected_pages(None, "curr"), set())
        with mock.patch.object(indexnow, "git", return_value=(1, diff)):
            self.assertEqual(indexnow.expected_pages("prev", "curr"), set())

    def test_sitemap_urls(self):
        xml = (
            "<urlset><url>\n  <loc>https://docs.logbrew.co/introduction</loc>\n</url>"
            "<url><loc>https://docs.logbrew.co/a?x=1&amp;y=2</loc></url>"
            "<url><loc>https://logbrew.co/en</loc></url>"
            "<url><loc>https://docs.logbrew.co/introduction</loc></url></urlset>"
        )
        self.assertEqual(indexnow.sitemap_urls(xml),
                         [f"{SITE}/introduction", f"{SITE}/a?x=1&y=2"])


class RequestTest(unittest.TestCase):
    def test_builds_bodies_of_at_most_10000_urls(self):
        urls = [f"{SITE}/p{n}" for n in range(indexnow.MAX_URLS + 1)]
        first, second = [json.loads(body) for body in indexnow.build_requests(urls, KEY)]
        self.assertEqual(len(first["urlList"]), 10_000)
        self.assertEqual(second, {
            "host": "docs.logbrew.co",
            "key": KEY,
            "keyLocation": f"{SITE}/{KEY}.txt",
            "urlList": [f"{SITE}/p{indexnow.MAX_URLS}"],
        })


def run_submit(*replies):
    replies, waits, bodies = list(replies), [], []

    def post(body):
        bodies.append(body)
        return replies.pop(0)

    return indexnow.submit(b"{}", post, waits.append), waits, len(bodies)


class SubmitTest(unittest.TestCase):
    def test_429_5xx_and_network_errors_are_tried_3_times(self):
        result = run_submit((429, "5", ""), (0, "", "timed out"), (202, "", ""))
        self.assertEqual(result, ((True, 202, 3, ""), [5, 30], 3))
        result = run_submit((429, "3600", ""), (200, "", ""))
        self.assertEqual(result, ((True, 200, 2, ""), [60], 2))
        result = run_submit((500, "", ""), (503, "", ""), (502, "", "down"))
        self.assertEqual(result, ((False, 502, 3, "down"), [10, 30], 3))

    def test_other_answers_are_not_tried_again(self):
        for status in (400, 403, 422):
            self.assertEqual(run_submit((status, "", "no")), ((False, status, 1, "no"), [], 1))

    def test_rejects_non_https_urls(self):
        for bad_url in ("file:///etc/passwd", "http://docs.logbrew.co/sitemap.xml"):
            with self.assertRaises(ValueError):
                indexnow.post_indexnow(bad_url, b"{}")


INDEXNOW = "https://api.indexnow.org/indexnow"
NAVER = "https://searchadvisor.naver.com/indexnow"


def run_everywhere(bodies, replies):
    """Send bodies to every endpoint; each answers from its own list, else with 202."""
    sent, waits = {}, []

    def post(endpoint, body):
        sent.setdefault(endpoint, []).append(body)
        queue = replies.get(endpoint, [])
        return queue.pop(0) if queue else (202, "", "")

    return indexnow.submit_everywhere(bodies, post, waits.append), sent, waits


class EndpointTest(unittest.TestCase):
    def test_every_endpoint_gets_the_same_bodies_and_failures_stay_isolated(self):
        replies = {NAVER: [(202, "", ""), (429, "", "busy"), (429, "", "busy"), (429, "", "busy")]}
        results, sent, waits = run_everywhere([b"first", b"second", b"third"], replies)
        self.assertEqual(results, {INDEXNOW: (True, 202, 1, ""), NAVER: (False, 429, 3, "busy")})
        self.assertEqual(sent[INDEXNOW], [b"first", b"second", b"third"])
        self.assertEqual(sent[NAVER], [b"first", b"second", b"second", b"second"])
        self.assertEqual(waits, [10, 30])


class LiveTest(unittest.TestCase):
    def site(self, answers):
        calls = []

        def fetch(url):
            calls.append(url)
            return answers[url].pop(0) if len(answers[url]) > 1 else answers[url][0]

        return fetch, calls

    def test_waits_for_the_key_file_and_new_pages(self):
        txt_url = f"{SITE}/{KEY}.txt"
        json_url = f"{SITE}/{KEY}.json"
        old = "<loc>https://docs.logbrew.co/quickstart</loc>"
        fetch, _ = self.site({
            txt_url: [(404, ""), (200, KEY + "\n")],
            json_url: [(404, "")],
            f"{SITE}/sitemap.xml": [(200, old), (200, old + old.replace("quickstart", "new"))],
        })
        waits = []
        sitemap, live, key_url = indexnow.wait_until_live(fetch, waits.append, {f"{SITE}/new"}, KEY)
        self.assertEqual((sitemap, live, key_url), ([f"{SITE}/quickstart", f"{SITE}/new"], True, txt_url))
        self.assertEqual(waits, [30, 30])

    def test_falls_back_to_json_key_file_when_txt_is_not_served(self):
        txt_url = f"{SITE}/{KEY}.txt"
        json_url = f"{SITE}/{KEY}.json"
        sitemap_xml = "<loc>https://docs.logbrew.co/quickstart</loc>"
        fetch, _ = self.site({
            txt_url: [(404, "")],
            json_url: [(200, KEY + "\n")],
            f"{SITE}/sitemap.xml": [(200, sitemap_xml)],
        })
        waits = []
        sitemap, live, key_url = indexnow.wait_until_live(fetch, waits.append, {f"{SITE}/quickstart"}, KEY)
        self.assertEqual((sitemap, live, key_url), ([f"{SITE}/quickstart"], True, json_url))
        self.assertEqual(waits, [])

    def test_gives_up_after_bounded_checks(self):
        fetch, calls = self.site({f"{SITE}/{KEY}.txt": [(404, "")], f"{SITE}/{KEY}.json": [(404, "")]})
        waits = []
        self.assertEqual(indexnow.wait_until_live(fetch, waits.append, set(), KEY), ([], False, ""))
        self.assertEqual((len(calls), len(waits)), (indexnow.LIVE_CHECKS * 2, indexnow.LIVE_CHECKS - 1))


class PreviousVersionTest(unittest.TestCase):
    def test_newest_commit_with_an_accepted_status(self):
        api = {
            "/repos/o/r/commits/c3/statuses?per_page=100": [
                {"context": "Public guard", "state": "success"}],
            "/repos/o/r/commits/c2/statuses?per_page=100": [
                {"context": "IndexNow", "state": "failure"}],
            "/repos/o/r/commits/c1/statuses?per_page=100": [
                {"context": "IndexNow", "state": "success"}],
            "/repos/o/r/commits/c0/statuses?per_page=100": [
                {"context": "IndexNow", "state": "success"}],
        }
        self.assertEqual(indexnow.last_accepted_sha(api.get, "o/r", ["c3", "c2", "c1", "c0"]),
                         "c1")

    def test_none_when_no_commit_was_accepted(self):
        self.assertIsNone(indexnow.last_accepted_sha({}.get, "o/r", ["c1", "c0"]))


class SyncDeploymentTest(unittest.TestCase):
    def run_sync(self, diff, sitemap_urls, live_probe, previous="prev"):
        sitemap_xml = "".join(f"<loc>{url}</loc>" for url in sitemap_urls)
        answers = {
            f"{SITE}/{KEY}.txt": (200, f"{KEY}\n"),
            f"{SITE}/sitemap.xml": (200, sitemap_xml),
        }
        posted = []
        accepted = []
        messages = []

        def fetch(url):
            return answers.get(url, (404, ""))

        def select_urls(prev, curr, live_urls, key):
            return indexnow.changed_pages(diff, set(live_urls)), f"pages changed since {prev}"

        def post(endpoint, body):
            posted.append((endpoint, json.loads(body)["urlList"]))
            return 202, "", ""

        code = indexnow.sync_deployment(
            previous,
            "curr",
            KEY,
            expected=indexnow.expected_pages_from_diff(diff),
            fetch=fetch,
            probe=lambda url: url in live_probe,
            select_urls=select_urls,
            post=post,
            sleep=lambda _seconds: None,
            mark_accepted=accepted.append,
            emit=lambda text, warning: messages.append((text, warning)),
        )
        return code, posted, accepted, messages

    def test_lagging_sitemap_url_not_live_is_not_marked_accepted(self):
        diff = "A\tguides/new-guide.mdx"
        code, posted, accepted, messages = self.run_sync(
            diff,
            [f"{SITE}/quickstart"],
            live_probe=set(),
        )
        self.assertEqual(code, 0)
        self.assertEqual(posted, [])
        self.assertEqual(accepted, [])
        self.assertTrue(any(warning and "pending:" in text for text, warning in messages))

    def test_partial_live_batch_submits_live_urls_without_marking_commit_accepted(self):
        diff = "M\tquickstart.mdx\nA\tguides/new-guide.mdx"
        code, posted, accepted, _ = self.run_sync(
            diff,
            [f"{SITE}/quickstart"],
            live_probe=set(),
        )
        self.assertEqual(code, 0)
        self.assertEqual(len(posted), len(indexnow.ENDPOINTS))
        for _, url_list in posted:
            self.assertEqual(url_list, [f"{SITE}/quickstart"])
        self.assertEqual(accepted, [])

    def test_lagging_sitemap_url_verified_live_is_submitted_and_marked_accepted(self):
        diff = "A\tguides/new-guide.mdx"
        new_url = f"{SITE}/guides/new-guide"
        code, posted, accepted, _ = self.run_sync(
            diff,
            [f"{SITE}/quickstart"],
            live_probe={new_url},
        )
        self.assertEqual(code, 0)
        self.assertEqual(len(posted), len(indexnow.ENDPOINTS))
        for _, url_list in posted:
            self.assertEqual(url_list, [new_url])
        self.assertEqual(accepted, [f"{len(indexnow.ENDPOINTS)} endpoints accepted 1 URLs"])

    def test_non_page_change_marks_accepted_with_no_submission(self):
        code, posted, accepted, _ = self.run_sync(
            "M\tstyle.css",
            [f"{SITE}/quickstart"],
            live_probe=set(),
        )
        self.assertEqual(code, 0)
        self.assertEqual(posted, [])
        self.assertEqual(accepted, ["No page changed"])


class WorkflowTest(unittest.TestCase):
    def test_ping_runs_only_after_a_live_main_version(self):
        workflow = (indexnow.ROOT / ".github/workflows/indexnow.yml").read_text(encoding="utf-8")
        for condition in (
            "github.event_name == 'deployment_status'",
            "github.event.deployment_status.state == 'success'",
            "github.event.deployment.ref == 'main'",
            "github.event.deployment_status.environment_url == 'https://docs.logbrew.co'",
        ):
            self.assertIn(condition, workflow)


if __name__ == "__main__":
    unittest.main()
