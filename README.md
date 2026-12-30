# LogBrew Docs

<p align="center">
  <img src="logo/logbrew-logo-transparent-512.png" alt="LogBrew pixel-art beer mug" width="96" height="96">
</p>

LogBrew is agent-first observability for developers and any AI agent. Collect
errors, logs, distributed traces, app metrics, and product analytics across
releases, projects, and environments. Read production evidence through the
[web app](https://logbrew.co/en), the native `logbrew` CLI, the REST API, or
the hosted MCP server at `https://logbrew.co/mcp`. Send telemetry with 49
official SDK packages or OpenTelemetry (OTLP/HTTP).

Start with a generous free tier, no card needed: 100,000 errors, 50 GB of logs
and actions, 50 GB of app metrics, 50 million trace spans, up to 5 GB of
release artifacts, 30-day retention, and unlimited team members and projects.
Every feature is included on every plan. See [LogBrew pricing](https://logbrew.co/en/pricing).

## What LogBrew helps with

- Read production errors, logs, traces, metrics, and product analytics from the
  terminal, web app, REST API, or hosted MCP server.
- Use stable `--json` CLI output and machine-readable Markdown docs for AI
  coding agents and local scripts.
- Connect logs, traces, grouped issues, metrics, and actions with release and
  environment filters.
- Ingest from 49 official SDK packages or standard OpenTelemetry (OTLP/HTTP)
  exporters and collectors.
- Triage grouped issues, inspect root-cause evidence, and verify fixes from the
  terminal or an MCP client.

## Start here

Install the native CLI, then ask it for the built-in examples.

```bash
brew tap LogBrewCo/tap
brew trust --formula LogBrewCo/tap/logbrew
brew install LogBrewCo/tap/logbrew
logbrew examples
logbrew --json status
```

Other install paths include the GitHub Release installers,
`npm install -g logbrew-cli`, and `cargo install logbrew-cli`.

| Page | Use it for |
| --- | --- |
| [Introduction](https://docs.logbrew.co/introduction) | What LogBrew is and what signals it tracks. |
| [Quickstart](https://docs.logbrew.co/quickstart) | Sign in, set up telemetry, and read JSON from the CLI. |
| [SDK integration](https://docs.logbrew.co/guides/sdk-ingestion) | Pick a LogBrew SDK or OTLP path for your runtime. |
| [Connect an AI agent with MCP](https://docs.logbrew.co/guides/mcp) | Connect any MCP client to `https://logbrew.co/mcp`. |
| [AI coding agents](https://docs.logbrew.co/guides/ai-agents) | Follow a read-first investigation loop for coding agents. |
| [Troubleshooting](https://docs.logbrew.co/guides/troubleshooting) | Fix common CLI, telemetry, filter, and trace lookup problems. |
| [CLI reference](https://docs.logbrew.co/reference/cli) | Check command grammar and common filters. |
| [Response formats](https://docs.logbrew.co/reference/telemetry-response-shapes) | Read the JSON shapes for lists, cursor pages, and errors. |

## Documentation map

| Section | What it covers |
| --- | --- |
| Start | Product overview, quickstart, and setup verification. |
| Concepts | Telemetry, structured logging, error logs and error tracking, distributed tracing, product analytics, releases, and projects. |
| Guides | SDK integration across 49 packages (JavaScript, Browser, Node.js, Bun, Express, Fastify, NestJS, Hono, Prisma, BullMQ, KafkaJS, RabbitMQ, AWS SQS, Cloudflare Workers, AWS Lambda, React, Next.js, Vue, Nuxt, Svelte, Angular, Astro, React Native, Python, Flask, FastAPI, Django, LangChain, LlamaIndex, OpenAI Agents SDK, PHP, Laravel, Symfony, Ruby, Rails, Go, Go Gin, Rust, C and C++, Java, Kotlin, Android, Swift, Objective-C, Apple crashes and hangs, ASP.NET Core, and Unity), OpenTelemetry (OTLP/HTTP), Deno, Prometheus metrics, Docker, Kubernetes, Fluent Bit, Vector, Grafana Alloy, NGINX, Caddy, Traefik, Envoy, HAProxy, Apache HTTP Server, systemd and journald, Temporal, OpenRouter, Ollama, LiteLLM, Google ADK, Strands Agents, Vercel AI SDK, Langflow, Claude Code telemetry, Supabase, Vercel, and Coolify log drains, Fly.io, Railway, Render, Heroku, Google Cloud Run, AWS ECS and Fargate, Azure Container Apps, Azure Functions, DigitalOcean, Netlify, safe capture, key rotation, product events, source maps, GitHub Action, GitLab CI, CircleCI, Buildkite, CLI usage, AI-agent workflow, MCP, MCP clients, Cline, the VS Code and Cursor extension, the n8n node, troubleshooting, issue triage, and the Support API. |
| Reference | Terminology, CLI grammar, CLI issue commands, telemetry API, direct native envelope, filters, response shapes, analytics and investigation responses, errors, rate limits, webhooks, versioning, and account API. |

## Links

- [LogBrew docs](https://docs.logbrew.co/introduction)
- [LogBrew website](https://logbrew.co/en)
- [LogBrew pricing](https://logbrew.co/en/pricing)
- [Full docs index (llms.txt)](https://docs.logbrew.co/llms.txt)
- [Docs agent skill (skill.md)](https://docs.logbrew.co/skill.md)
- [Agent card (agent-card.json)](https://logbrew.co/.well-known/agent-card.json)
- [Tessl skill registry](https://tessl.io/registry/logbrew/logbrew)
- [APIs.io provider entry](https://apis.io/providers/logbrew/)
- [LogBrewCo on GitHub](https://github.com/LogBrewCo)
- [LogBrewCo/sdk](https://github.com/LogBrewCo/sdk)
- [LogBrewCo/cli](https://github.com/LogBrewCo/cli)
- [LogBrewCo/mcp](https://github.com/LogBrewCo/mcp)
- [LogBrewCo/observability](https://github.com/LogBrewCo/observability)
- [LogBrewCo/homebrew-tap](https://github.com/LogBrewCo/homebrew-tap)

## Brand asset check

The documentation uses the approved assets published by the public SDK brand
owner. Run the drift check after changing a logo, favicon, or its configuration:

```bash
python3 scripts/check_brand_assets.py
```

Every page preloads the header logo and the Outfit font before its first paint.
The check fails when the logo is over 8 KiB or the font is over 48 KiB.

## Translations

Each translated page lives at `<locale>/<page>.mdx` and translates the English
page at `<page>.mdx`. Code blocks, inline code, links, anchors, and components
stay the same as English. Run the check after changing an English or
translated page:

```bash
python3 scripts/check_locales.py
```

Every locale is in the `docs.json` language switcher. A new locale joins it
only when all its pages exist.

## Site audit and navigation coverage check

The site audit check verifies links, redirect rules, page size and text-node
budgets, semantic landmarks, locale language detection, meta descriptions, HTML
headings, click depth, and 1:1 coverage between `.mdx` files and `docs.json`
navigation so every published page appears in `llms.txt` and `_llms/<locale>/`:

```bash
bun test scripts/check-site-audit.test.ts
bun scripts/check-site-audit.ts
```

## Copy check

The copy check reads every page and every navigation label in `docs.json`. It
fails on words and phrases that make text sound machine-written, such as
"seamless", "in order to", or "let me know if". English pages use the English
list in `scripts/copy-slop-patterns.json`. A translated page uses only the list
for its own language. Run the check after changing a page or a label:

```bash
bun test scripts/check-copy-slop.test.ts
bun scripts/check-copy-slop.ts
```

## Ask the docs

Select **Ask the docs** or press **Alt + /**. Enter a question and press
**Enter**. Follow the link below the answer to read the source page.
Press **Esc** to return to the page.

The first time you open the question box, your browser loads the index for
the current language. Questions stay in your browser. The index contains
excerpts and commands from the pages in `docs.json`.

After editing a page, navigation, or the answer scripts, rebuild the
language indexes in `answers/` and the browser script `ask.js`.
Include the updated files with your changes.

```bash
bun scripts/build-answers.ts
bun test scripts/answers.test.ts
```

## Table code line breaks

`table-code-breaks.js` lets a long code value in a table wrap between its
words. The test runs the script on thousands of generated values and checks
that the text stays the same, that breaks fall only before `/`, `.`, `_`, or
`{` or inside a camelCase name, that a placeholder such as `{issue_id}` stays
whole, and that an opening quote stays with the next character:

```bash
bun install
bun test scripts/table-code-breaks.test.ts
```

## JSON example colors

A long JSON example in a closed section is a `text` code block. This keeps the
served page under the text size at which site audits call a page too much
content. `json-example-colors.js` colors the example when a reader opens the
section. The test runs the script on generated JSON. It checks that the text
stays the same, that each token gets its JSON color, and that a block that is
not JSON stays plain:

```bash
bun install
bun test scripts/json-example-colors.test.ts
```

## Font swap check

On a slow connection, the Outfit font arrives after the first paint. The test
renders the text of an English page and an Arabic page with
`style.css` and holds Outfit until after the first paint. It fails when text
moves as Outfit arrives. Run it after a change to a font rule in `style.css`:

```bash
bun install
bunx playwright install chromium
bun test scripts/font-swap-shift.test.ts
```

Measure layout shift in Lighthouse on the live site. The local preview
(`mint dev`) first serves an Arabic page as an English page and mirrors it
after its script runs, so the whole page moves there. The live site serves
Arabic pages mirrored from the start.

## Layout check

The layout check opens every page in every language at 320, 390, 768, and
1440 px wide. It fails when a page scrolls sideways, when a control is smaller
than 44 x 44 px and has no free space around it, when 2 paragraphs run
together on one line, when a code panel cannot scroll to the end of a long
line, or when an Arabic page does not mirror its English page.
Run it after a change to `style.css`, a script, or `docs.json`:

```bash
bun install
bunx playwright install chromium
bun scripts/check-layout.ts --base http://localhost:3000
```

Leave out `--base` to check the live site. Add `--locales ar` or
`--pages guides/` to check fewer pages.

## API-to-MCP cross-link check

`scripts/mcp-operation-map.json` maps the 40 hosted MCP tools to their matching
REST endpoints in `reference/telemetry-api.mdx` and `reference/account-api.mdx`.
The check verifies every MCP tool column in all 15 locales and rejects unknown,
misplaced, or missing tool names:

```bash
bun test scripts/check-api-mcp-links.test.ts
bun scripts/check-api-mcp-links.ts
```

Pass `--catalog <path-to-operations.json>` to verify the map against a local
checkout of `LogBrewCo/mcp`.

## Agent setup evals

`evals/*.eval.yaml` defines per-page setup contracts for the top SDK guides and
the cross-page SDK selection matrix (`evals/pick-an-sdk.eval.yaml`). The offline
check verifies every documented package, install command, import, init symbol,
environment variable, route, link, and verification command against the live
pages:

```bash
bun test scripts/check-docs-evals.test.ts
bun scripts/check-docs-evals.ts
```

To grade a live coding agent reading only the scoped pages, pass `--live` with
either `--runner-cmd <command>` or `OPENAI_API_KEY` in the environment.

## License

MIT for the documentation source. See [LICENSE](LICENSE). The LogBrew product
and brand are not covered.
