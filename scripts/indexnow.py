#!/usr/bin/env python3
"""Tell IndexNow search engines which docs.logbrew.co pages changed.

The IndexNow workflow runs this script after a new version of docs.logbrew.co goes
live. It compares the pages of that version with the last version that IndexNow
accepted and sends IndexNow (Bing, Naver, Yandex, and other engines) the URLs of the
pages that were added, changed, renamed, or removed since then. It sends the same
requests to api.indexnow.org and to Naver's own IndexNow endpoint at the same time,
and reports each answer on its own. A version that every endpoint accepted gets a
successful "IndexNow" commit status. When no recent version has one, or that
version did not have the key file, it sends every URL in the sitemap. The key file
is the file <key>.txt (or <key>.json fallback) at the repository root, which holds
only <key> as plain text. Engines read the key at https://docs.logbrew.co/<key>.txt
when served, falling back to https://docs.logbrew.co/<key>.json.

The workflow sets GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_SERVER_URL,
GITHUB_RUN_ID, and DEPLOYMENT_SHA. An endpoint accepts a list with a 200 or 202
answer. A 429 or 5xx answer, or a network error, gets 3 tries in all at that
endpoint. Each endpoint's result goes to the job summary, and the script exits 0
whatever the endpoints answer, because the new pages are already live.
"""

import http.client
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.parse
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HOST = "docs.logbrew.co"
NON_ENGLISH_LOCALES = frozenset({
    "ar", "de", "es", "fr", "id", "it", "ja", "ko", "nl", "pl", "pt-BR", "tr", "vi", "zh-Hans",
})
KEY_NAME = re.compile(r"[A-Za-z0-9-]{8,128}")
KEY_EXTENSIONS = (".txt", ".json")
ENDPOINTS = ("https://api.indexnow.org/indexnow", "https://searchadvisor.naver.com/indexnow")
MAX_URLS = 10_000
ATTEMPTS = 3
WAITS = (10, 30)
MAX_WAIT = 60
LIVE_CHECKS = 10
LIVE_WAIT = 30
ROOT = Path(__file__).resolve().parent.parent

SubmitReply = tuple[int, str, str]
SubmitResult = tuple[bool, int, int, str]


def find_key(root: Path = ROOT) -> str | None:
    """Return the key of the root <key>.txt (or <key>.json) file holding only <key>."""
    for ext in KEY_EXTENSIONS:
        for path in sorted(root.glob(f"*{ext}")):
            if KEY_NAME.fullmatch(path.stem) and path.read_text(encoding="utf-8").strip() == path.stem:
                return path.stem
    return None


def page_url(path: str) -> str | None:
    """Return the canonical English sitemap URL of a page file, or None."""
    if not path.endswith(".mdx"):
        return None
    head, sep, _ = path.partition("/")
    if sep and head in NON_ENGLISH_LOCALES:
        return None
    return f"https://{HOST}/{path[: -len('.mdx')]}"


def changed_pages(diff: str, sitemap: set[str]) -> list[str]:
    """Return the URLs to send for `git diff --name-status -M` output.

    Added and changed pages count when the live sitemap lists them. Removed pages
    and the old path of a renamed page always count, so engines learn they moved.
    """
    urls: list[str] = []
    for line in diff.splitlines():
        status, *paths = line.split("\t")
        if not paths:
            continue
        kind = status[:1]
        if kind == "D" or (kind == "R" and len(paths) == 2):
            gone = page_url(paths[0])
            if gone:
                urls.append(gone)
        if kind != "D":
            url = page_url(paths[-1])
            if url and url in sitemap:
                urls.append(url)
    return list(dict.fromkeys(urls))


def sitemap_urls(xml: str) -> list[str]:
    """Return the URLs of this site that the sitemap lists, in order."""
    locs = (part.split("</loc>", 1)[0].strip() for part in xml.split("<loc>")[1:])
    urls = (loc.replace("&amp;", "&") for loc in locs)
    return list(dict.fromkeys(url for url in urls if url.startswith(f"https://{HOST}/")))


def build_requests(
    urls: Sequence[str],
    key: str,
    key_location: str | None = None,
) -> list[bytes]:
    """Return the IndexNow request bodies, at most MAX_URLS URLs each."""
    location = key_location or f"https://{HOST}/{key}.txt"
    return [
        json.dumps({
            "host": HOST,
            "key": key,
            "keyLocation": location,
            "urlList": list(urls[start:start + MAX_URLS]),
        }).encode()
        for start in range(0, len(urls), MAX_URLS)
    ]


def submit(
    body: bytes,
    post: Callable[[bytes], SubmitReply],
    sleep: Callable[[int], object],
) -> SubmitResult:
    """Post one request and return (accepted, status, attempts, detail)."""
    attempt = 0
    while True:
        attempt += 1
        status, retry_after, detail = post(body)
        if status in (200, 202):
            return True, status, attempt, ""
        retryable = status in (0, 429) or status >= 500
        if not retryable or attempt == ATTEMPTS:
            return False, status, attempt, detail
        if retry_after.isdigit():
            sleep(min(int(retry_after), MAX_WAIT))
        else:
            sleep(WAITS[min(attempt - 1, len(WAITS) - 1)])


def submit_everywhere(
    bodies: Sequence[bytes],
    post: Callable[[str, bytes], SubmitReply],
    sleep: Callable[[int], object],
) -> dict[str, SubmitResult]:
    """Send every body to each endpoint at the same time.

    Return {endpoint: (accepted, status, attempts, detail)}. An endpoint stops at
    its first body that it does not accept; the other endpoints carry on.
    """
    def send(endpoint: str) -> SubmitResult:
        result: SubmitResult = (True, 0, 0, "")
        for body in bodies:
            result = submit(body, lambda payload: post(endpoint, payload), sleep)
            if not result[0]:
                break
        return result

    with ThreadPoolExecutor(max_workers=len(ENDPOINTS)) as pool:
        return dict(zip(ENDPOINTS, pool.map(send, ENDPOINTS), strict=True))


def _https_request(
    method: str,
    url: str,
    headers: dict[str, str],
    body: bytes | None = None,
    max_read: int | None = None,
) -> tuple[int, str, bytes]:
    """Send one HTTPS request; return (status, Retry-After, body bytes)."""
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname:
        raise ValueError(f"expected an https URL, got {url!r}")
    target = parsed.path or "/"
    if parsed.query:
        target = f"{target}?{parsed.query}"
    conn = http.client.HTTPSConnection(parsed.hostname, parsed.port, timeout=30)
    try:
        conn.request(method, target, body=body, headers=headers)
        response = conn.getresponse()
        retry_after = response.getheader("Retry-After") or ""
        data = response.read(max_read) if max_read is not None else response.read()
        return response.status, retry_after, data
    finally:
        conn.close()


def post_indexnow(endpoint: str, body: bytes) -> SubmitReply:
    """Send one request to an IndexNow endpoint; return (status, Retry-After, detail)."""
    try:
        status, retry_after, data = _https_request(
            "POST",
            endpoint,
            headers={"Content-Type": "application/json; charset=utf-8"},
            body=body,
            max_read=200,
        )
    except (OSError, http.client.HTTPException) as error:
        return 0, "", str(error)
    if status in (200, 202):
        return status, "", ""
    text = " ".join(data.decode(errors="replace").split())
    return status, retry_after, text


def github(method: str, url: str, token: str, payload: dict[str, str] | None = None) -> tuple[int, str]:
    """Return (status, body) for a GitHub API request."""
    data = None if payload is None else json.dumps(payload).encode()
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "User-Agent": "logbrew-docs-indexnow",
    }
    if data is not None:
        headers["Content-Type"] = "application/json; charset=utf-8"
    try:
        status, _, raw = _https_request(method, url, headers=headers, body=data)
    except (OSError, http.client.HTTPException):
        return 0, ""
    if 200 <= status < 300:
        return status, raw.decode(errors="replace")
    return status, ""


def get(url: str) -> tuple[int, str]:
    """Return (status, body) for a GET request."""
    try:
        status, _, raw = _https_request("GET", url, headers={"User-Agent": "logbrew-docs-indexnow"})
    except (OSError, http.client.HTTPException):
        return 0, ""
    if 200 <= status < 300:
        return status, raw.decode(errors="replace")
    return status, ""


def url_is_live(url: str) -> bool:
    """Return True when a page returns HTTP 200 to HEAD (or GET if HEAD returns 405)."""
    headers = {"User-Agent": "logbrew-docs-indexnow"}
    try:
        status, _, _ = _https_request("HEAD", url, headers=headers, max_read=0)
        if status == 405:
            status, _, _ = _https_request("GET", url, headers=headers, max_read=0)
    except (OSError, http.client.HTTPException):
        return False
    return status == 200


def verify_live_urls(urls: set[str], probe: Callable[[str], bool]) -> set[str]:
    """Return the subset of URLs that answer HTTP 200 to a direct live check."""
    return {url for url in sorted(urls) if probe(url)}


STATUS_CONTEXT = "IndexNow"
HISTORY = 50


def last_accepted_sha(
    fetch_json: Callable[[str], list[dict[str, str]] | None],
    repository: str,
    shas: Sequence[str],
) -> str | None:
    """Return the newest of these commits that has an accepted IndexNow status."""
    for sha in shas:
        statuses = fetch_json(f"/repos/{repository}/commits/{sha}/statuses?per_page=100")
        if any(status["context"] == STATUS_CONTEXT and status["state"] == "success"
               for status in statuses or []):
            return sha
    return None


def git(*args: str) -> tuple[int, str]:
    """Run git in the repository and return (exit code, output)."""
    git_bin = shutil.which("git")
    if git_bin is None:
        raise FileNotFoundError("git executable not found on PATH")
    done = subprocess.run([git_bin, *args], cwd=ROOT, capture_output=True, text=True,
                          check=False)
    return done.returncode, done.stdout


def live_key_url(fetch: Callable[[str], tuple[int, str]], key: str) -> str | None:
    """Return the first live key URL (.txt preferred, .json fallback), or None."""
    for ext in KEY_EXTENSIONS:
        url = f"https://{HOST}/{key}{ext}"
        status, body = fetch(url)
        if status == 200 and body.strip() == key:
            return url
    return None


def wait_until_live(
    fetch: Callable[[str], tuple[int, str]],
    sleep: Callable[[int], object],
    expected: set[str],
    key: str,
) -> tuple[list[str], bool, str]:
    """Wait until the key file and the expected pages are live; return sitemap and key URL."""
    sitemap: list[str] = []
    key_url = ""
    for check in range(LIVE_CHECKS):
        if check:
            sleep(LIVE_WAIT)
        live_url = live_key_url(fetch, key)
        if live_url is None:
            continue
        key_url = live_url
        map_status, xml = fetch(f"https://{HOST}/sitemap.xml")
        sitemap = sitemap_urls(xml) if map_status == 200 else []
        if sitemap and expected <= set(sitemap):
            return sitemap, True, key_url
    return sitemap, False, key_url


def has_key_in_commit(commit: str, key: str) -> bool:
    """Return True if the commit contains <key>.txt or <key>.json at the root."""
    return any(git("cat-file", "-e", f"{commit}:{key}{ext}")[0] == 0 for ext in KEY_EXTENSIONS)


def select(previous: str | None, current: str, sitemap: Sequence[str], key: str) -> tuple[list[str], str]:
    """Return the URLs to send: all of the sitemap on the first run, else the changes."""
    if previous is None or not has_key_in_commit(previous, key):
        return list(sitemap), "every sitemap URL (no earlier accepted version)"
    code, diff = git("diff", "--name-status", "-M", previous, current, "--")
    if code != 0:
        return list(sitemap), f"every sitemap URL ({previous[:12]} is not in this history)"
    return changed_pages(diff, set(sitemap)), f"pages changed since {previous[:12]}"


def expected_pages_from_diff(diff: str) -> set[str]:
    """Return the canonical English page URLs added or changed in `git diff --name-status`."""
    urls: set[str] = set()
    for line in diff.splitlines():
        url = page_url(line.split("\t")[-1])
        if url is not None:
            urls.add(url)
    return urls


def expected_pages(previous: str | None, current: str) -> set[str]:
    """Return the canonical English page URLs that this version adds or changes."""
    if previous is None:
        return set()
    code, diff = git("diff", "--name-status", "--diff-filter=AMRC", "-M", previous,
                     current, "--")
    if code != 0:
        return set()
    return expected_pages_from_diff(diff)


def report(text: str, warning: bool = False) -> None:
    """Print the result and add it to the job summary."""
    print(f"::warning::{text}" if warning else text)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as handle:
            handle.write(f"IndexNow: {text}\n")


def sync_deployment(
    previous: str | None,
    current: str,
    key: str,
    *,
    expected: set[str],
    fetch: Callable[[str], tuple[int, str]],
    probe: Callable[[str], bool],
    select_urls: Callable[[str | None, str, Sequence[str], str], tuple[list[str], str]],
    post: Callable[[str, bytes], SubmitReply],
    sleep: Callable[[int], object],
    mark_accepted: Callable[[str], None],
    emit: Callable[[str, bool], None] = report,
) -> int:
    """Verify changed pages are live, submit them to IndexNow, and mark accepted only when complete."""
    sitemap, _, key_url = wait_until_live(fetch, sleep, expected, key)
    if not sitemap or not key_url:
        emit(f"skipped: https://{HOST}/{key}.txt or the sitemap is not live", True)
        return 0

    missing = expected - set(sitemap)
    verified = verify_live_urls(missing, probe) if missing else set()
    live_urls = list(dict.fromkeys([*sitemap, *sorted(verified)]))
    pending = missing - verified
    if pending:
        emit(f"pending: {len(pending)} changed page(s) are not live yet; leaving commit unaccepted", True)

    urls, scope = select_urls(previous, current, live_urls, key)
    if not urls:
        if pending:
            return 0
        emit(f"nothing to send: no page changed ({scope})", False)
        mark_accepted("No page changed")
        return 0

    results = submit_everywhere(build_requests(urls, key, key_url), post, sleep)
    for endpoint, (accepted, status, attempts, detail) in results.items():
        host = endpoint.split("/")[2]
        if accepted:
            emit(f"{host}: HTTP {status} accepted {len(urls)} URLs, {scope}", False)
        else:
            emit(f"{host}: HTTP {status} after {attempts} tries for {len(urls)} URLs: {detail}", True)
    if not pending and all(accepted for accepted, *_ in results.values()):
        mark_accepted(f"{len(ENDPOINTS)} endpoints accepted {len(urls)} URLs")
    return 0


def main() -> int:
    repository = os.environ["GITHUB_REPOSITORY"]
    token = os.environ["GITHUB_TOKEN"]
    current = os.environ["DEPLOYMENT_SHA"]
    run_url = (f"{os.environ['GITHUB_SERVER_URL']}/{repository}/actions/runs/"
               f"{os.environ['GITHUB_RUN_ID']}")
    key = find_key()
    if not key:
        report("skipped: the repository has no key file", warning=True)
        return 0

    def fetch_json(path: str) -> list[dict[str, str]] | None:
        status, body = github("GET", f"https://api.github.com{path}", token)
        if status != 200:
            return None
        parsed = json.loads(body)
        return parsed if isinstance(parsed, list) else None

    def mark_accepted(description: str) -> None:
        status, _ = github("POST", f"https://api.github.com/repos/{repository}/statuses/{current}",
                           token, {"state": "success", "context": STATUS_CONTEXT,
                                   "description": description[:140], "target_url": run_url})
        if status != 201:
            print(f"::warning::could not set the {STATUS_CONTEXT} status (HTTP {status})")

    shas = git("rev-list", "--first-parent", f"--max-count={HISTORY}", current)[1].split()
    previous = last_accepted_sha(fetch_json, repository, shas)
    return sync_deployment(
        previous,
        current,
        key,
        expected=expected_pages(previous, current),
        fetch=get,
        probe=url_is_live,
        select_urls=select,
        post=post_indexnow,
        sleep=time.sleep,
        mark_accepted=mark_accepted,
    )


if __name__ == "__main__":
    sys.exit(main())
