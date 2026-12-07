# llmscope

**See every prompt, response, token and dollar your LLM app spends — locally, with one command and no account.**

[![CI](https://github.com/Baha-Selmi/llmscope/actions/workflows/ci.yml/badge.svg)](https://github.com/Baha-Selmi/llmscope/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

llmscope is a local-first observability tool for LLM applications. It traces prompts, responses, latency (including time-to-first-token), token usage, cost and failures from any app, stores them in a SQLite file on your machine, and shows them in a fast dashboard. Capture traffic with a drop-in **OpenAI-compatible proxy** or the **Node SDK**.

![llmscope overview dashboard](docs/images/overview.png)

| Traces (live) | Trace detail | Compare / replay |
|---|---|---|
| ![Traces](docs/images/traces.png) | ![Trace detail](docs/images/trace-detail.png) | ![Compare](docs/images/compare.png) |

> **Screenshots / GIF.** The images above are generated from demo data by `SCREENSHOTS=1 pnpm e2e screenshots` (after `pnpm build`). To record a GIF for the README, start `npx llmscope --demo`, open the dashboard at 1440×900, and capture ~10 s with any screen recorder (e.g. [Kap](https://getkap.co), [ScreenToGif](https://www.screentogif.com) or `peek`) while a new trace flashes into the Traces list; save it as `docs/images/demo.gif`.

## Quick start

```bash
npx llmscope --demo        # seeded demo data + live fake traffic, no keys needed
npx llmscope               # real mode: SQLite at ~/.llmscope/llmscope.db
```

Open <http://127.0.0.1:7337>. That's it.

From source:

```bash
git clone https://github.com/Baha-Selmi/llmscope && cd llmscope
pnpm install
pnpm dev                   # collector (demo data) on :7337 + dashboard with HMR on :5173
```

## Features

- **Two capture modes** — an OpenAI-compatible proxy (`/v1/chat/completions`) for any language, and `wrap()` / `trace()` / `span()` for Node.
- **Streaming that stays streaming** — SSE passes through chunk-by-chunk while llmscope measures TTFT and total latency.
- **Multi-provider** — OpenAI, Anthropic (via an adapter that speaks OpenAI on the outside), Ollama, and a built-in offline mock.
- **Accurate tokens & cost** — provider-reported usage first; estimates only when missing, and always flagged `~`. Unknown models get `cost = null`, never a crash.
- **Nested spans** — agent steps, tool calls and retrieval in a span tree with a timing waterfall.
- **Live dashboard** — overview KPIs (calls, cost, error rate, p50/p95), live trace list with filters and search, trace detail, compare/replay, settings.
- **Compare view** — replay any recorded call against another model and see outputs, latency and cost side by side.
- **Export** — JSON and OpenTelemetry (OTLP/JSON with GenAI semantic-convention attributes).
- **Private by default** — binds to 127.0.0.1, redacts secrets before storage, zero telemetry.
- **Dark/light, responsive, keyboard-friendly** — `g o/t/c/s` to navigate, `/` to search, `j/k/Enter` in lists, `?` for help.

## Architecture

```mermaid
flowchart LR
  subgraph App["Your LLM app"]
    A1["Any OpenAI-compatible client<br/>(Python, Go, curl, ...)"]
    A2["Node app + @llmscope/sdk<br/>wrap() · trace() · span()"]
  end

  subgraph Collector["llmscope collector (Fastify, 127.0.0.1:7337)"]
    P["Proxy<br/>/v1/chat/completions<br/>SSE passthrough · TTFT"]
    I["Ingest API<br/>/api/ingest"]
    R["Redaction<br/>keys · emails · bearer tokens"]
    C["Cost engine<br/>pricing.json (+ overrides)"]
    DB[("SQLite<br/>traces · spans · settings")]
    BUS["Event bus"]
    API["REST + SSE<br/>/api/*"]
    UI["Dashboard (React)<br/>served from /"]
  end

  U["Upstream<br/>OpenAI · Anthropic adapter · Ollama · mock"]

  A1 -->|HTTP| P
  P <-->|forward / stream| U
  A2 -->|spans| I
  A2 -.->|calls its provider directly| U
  P --> R
  I --> R
  R --> C --> DB
  DB --> BUS --> API
  DB --> API
  API --> UI
```

The repo is a pnpm monorepo:

| Path | Package | What |
|---|---|---|
| `packages/collector` | `llmscope` | Fastify server, SQLite store, proxy, cost engine, CLI. Ships the built dashboard. |
| `packages/sdk` | `@llmscope/sdk` | Zero-dependency Node SDK. |
| `apps/dashboard` | private | Vite + React + Tailwind + Recharts. |
| `e2e` | — | Playwright smoke test against the built CLI. |

## Proxy mode

Point any OpenAI-compatible client at the collector. Requests are forwarded to the upstream and recorded.

```bash
# Use your real key upstream; the collector forwards it (or set OPENAI_API_KEY for the collector)
export OPENAI_BASE_URL=http://127.0.0.1:7337/v1
```

```python
from openai import OpenAI
client = OpenAI(base_url="http://127.0.0.1:7337/v1")
client.chat.completions.create(model="gpt-4o-mini", messages=[{"role": "user", "content": "Hi"}], stream=True)
```

```bash
curl http://127.0.0.1:7337/v1/chat/completions \
  -H "content-type: application/json" \
  -H "x-llmscope-name: checkout-assistant" \
  -H "x-llmscope-tags: prod,checkout" \
  -d '{"model":"claude-sonnet-4-20250514","messages":[{"role":"user","content":"Hello"}]}'
```

**Upstreams.** `--upstream openai|anthropic|ollama|mock` sets the default. Models starting with `claude` are routed to the Anthropic adapter automatically; force a provider per request with `x-llmscope-provider`.

| Provider | Configure with | Notes |
|---|---|---|
| OpenAI (or any OpenAI-compatible API) | `OPENAI_API_KEY`, `OPENAI_BASE_URL` | Client `Authorization` header is forwarded when no key is configured. |
| Anthropic | `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` | OpenAI request/response + SSE translated to the Messages API (text only). |
| Ollama | `OLLAMA_BASE_URL` (default `http://127.0.0.1:11434/v1`) | Uses Ollama's OpenAI-compatible endpoint. |
| mock | built in | Offline, deterministic responses. Default in `--demo`. |

Every response carries an `x-llmscope-trace-id` header.

## SDK mode

```bash
npm install @llmscope/sdk
```

```ts
import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import { configure, wrap, trace, span, flush } from '@llmscope/sdk';

configure({ endpoint: 'http://127.0.0.1:7337' }); // default; or set LLMSCOPE_URL

const openai = wrap(new OpenAI());       // instruments chat.completions.create (incl. streams)
const anthropic = wrap(new Anthropic()); // instruments messages.create (incl. stream: true)

await trace('support-agent', async (root) => {
  const docs = await span('search_docs', () => vectorSearch(question), { kind: 'retrieval', input: { question } });
  await span('tool:lookup_order', () => lookupOrder(orderId), { kind: 'tool' });
  const answer = await openai.chat.completions.create({
    model: 'gpt-4o-mini',
    messages: [{ role: 'system', content: context(docs) }, { role: 'user', content: question }],
  });
  root.setMetadata({ userId }).tag('prod');
  return answer.choices[0]?.message.content;
}, { tags: ['agent'] });

await flush(); // before process exit
```

- Context propagates through `async`/`await` (AsyncLocalStorage) — no parent ids to pass around.
- Calls made outside `trace()` become single-span traces.
- The SDK never throws because the collector is down; it warns once and keeps your app running.

## Privacy

- **Everything stays on your machine.** Data lives in a local SQLite file (`~/.llmscope/llmscope.db` by default; in-memory with `--demo`).
- **Zero telemetry.** The only outbound network calls are to the upstream you configure, and only when your app (or you, via replay) sends a request. The dashboard loads no external fonts, scripts or CDNs.
- **Redaction before storage, on by default:** API keys (`sk-…`, `sk-ant-…`, `AKIA…`, `AIza…`, `ghp_…`, Slack tokens), email addresses, bearer tokens, and values of secret-looking keys (`apiKey`, `authorization`, `password`, …). Toggle each in Settings. Requests forwarded upstream are never modified.
- **No bodies in logs.** Prompts and responses are never written to stdout/stderr (there is a test for this).
- **Loopback only by default.** The server binds to `127.0.0.1`. Passing `--host 0.0.0.0` exposes your traces to your network — the CLI warns you.
- **Retention.** Set a retention window in Settings or with `--retention-days`.

## Pricing disclaimer

Costs are computed from [`packages/collector/src/pricing.json`](packages/collector/src/pricing.json) (USD per 1M input/output tokens). **The bundled prices are placeholders** — they are illustrative and are not guaranteed to match any provider's current pricing. **Verify and update them** against each provider's official pricing page (Settings → Pricing, or edit the JSON) before relying on cost figures. Saving new prices recomputes the cost of every stored call. Models without a price show `—` instead of a cost.

## CLI

```
llmscope [--port 7337] [--host 127.0.0.1] [--db path] [--demo]
         [--upstream openai|anthropic|ollama|mock] [--retention-days N]
```

## API

| Method | Path | Purpose |
|---|---|---|
| POST | `/v1/chat/completions` | OpenAI-compatible proxy |
| GET | `/api/traces` · `/api/traces/:id` · `/api/spans/:id` | List (filters: `model,status,tag,q,minLatency,maxLatency,minCost,maxCost,limit,offset`) and detail |
| GET | `/api/stats?range=24h\|7d\|30d\|all` | Overview KPIs and series |
| GET | `/api/stream` | Server-Sent Events: `trace`, `cleared`, `ping` |
| POST | `/api/ingest` | SDK payloads |
| POST | `/api/replay` | Replay a span against another model |
| GET/PUT | `/api/settings` · `/api/pricing` | Settings and pricing |
| GET | `/api/export?format=json\|otlp` | Export |

Full details in [SPEC.md](SPEC.md).

## Development

```bash
pnpm install
pnpm dev          # collector + dashboard
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm exec playwright install chromium && pnpm e2e
```

See [CONTRIBUTING.md](CONTRIBUTING.md), [CLAUDE.md](CLAUDE.md) (architecture and conventions) and [DECISIONS.md](DECISIONS.md).

## Roadmap

- [ ] OpenAI Responses API and tool-call/function-call rendering in the proxy and SDK
- [ ] Anthropic adapter: tool use and image content
- [ ] Python SDK (`llmscope` on PyPI)
- [ ] Prompt/version diffing and saved views
- [ ] Streaming export and OTLP/HTTP push to an external collector
- [ ] Evaluations: attach scores/labels to traces
- [ ] Budget alerts (local notifications) for cost and error-rate thresholds
- [ ] Token counting with real tokenizers instead of the 4-chars heuristic

## License

[MIT](LICENSE)
