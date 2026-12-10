// A section that moved to a page of its own keeps its anchor, but an old link still names the
// page it left, such as /reference/account-api#plans-and-allowances, or the same link in another
// language. A fragment never reaches the server, so a redirect in docs.json cannot send it on.
// When the anchor is not on the page, this script looks for it on the pages that took sections
// from this page, and then from those pages, in the same language, and opens the first one that
// has it. The script runs when a page loads and when its fragment changes.
(() => {
  const movedTo = {
    "guides/mcp": ["guides/mcp-clients"],
    "guides/node-logging": ["guides/express-logging"],
    "guides/python-logging": ["guides/send-python-logs"],
    "guides/sdk-ingestion": ["reference/native-envelope"],
    "reference/account-api": ["reference/account-usage", "reference/usage-history-and-plans"],
    "reference/analytics-responses": [
      "reference/analytics-overview-response",
      "reference/retention-responses",
      "reference/lifecycle-responses",
      "reference/path-analysis-response",
    ],
    "reference/api-errors": ["reference/api-error-examples"],
    "reference/cli": ["reference/cli-issue-commands"],
    "reference/investigation-responses": [
      "reference/issue-investigation-response",
      "reference/trace-and-span-investigations",
    ],
    "reference/log-action-metric-investigations": [
      "reference/action-investigation-response",
      "reference/metric-investigation-response",
    ],
    "reference/metric-and-segment-responses": [
      "reference/property-catalog-response",
      "reference/segment-comparison-response",
      "reference/signal-volume-response",
    ],
    "reference/telemetry-api-filters": ["reference/filter-details"],
    "reference/telemetry-response-shapes": [
      "reference/list-responses",
      "reference/release-and-trace-list-responses",
      "reference/trace-and-live-event-responses",
      "reference/issue-history-and-severity-responses",
      "reference/analytics-responses",
      "reference/metric-and-segment-responses",
      "reference/investigation-responses",
      "reference/log-action-metric-investigations",
    ],
  };
  const language = /^\/(ar|de|es|fr|id|it|ja|ko|nl|pl|pt-BR|tr|vi|zh-Hans)(?=\/)/u;

  const follow = async () => {
    let anchor;
    try {
      anchor = decodeURIComponent(location.hash.slice(1));
    } catch {
      return;
    }
    if (!anchor || document.getElementById(anchor)) return;
    const prefix = location.pathname.match(language)?.[0] ?? "";
    const page = location.pathname.slice(prefix.length).replace(/^\/|\/$/gu, "");
    const targets = [...(movedTo[page] ?? [])];
    for (const target of targets) {
      const path = `${prefix}/${target}`;
      const response = await fetch(path).catch(() => undefined);
      if (!response?.ok) continue;
      const html = new DOMParser().parseFromString(await response.text(), "text/html");
      if (html.getElementById(anchor)) return location.replace(`${path}${location.search}${location.hash}`);
      targets.push(...(movedTo[target] ?? []));
    }
  };

  addEventListener("hashchange", follow);
  follow();
})();
