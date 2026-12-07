# Project status — v0.1.0

## What was built

- **Collector (`llmscope`)** — Fastify + better-sqlite3. Migrations, trace/span store with aggregates, redaction pipeline, cost engine with placeholder `pricing.json`, REST API, SSE live stream, retention pruning, JSON and OTLP/JSON export, replay endpoint, static dashboard serving, CLI (`--demo`, `--upstream`, `--db`, `--host`, `--port`, `--retention-days`).
- **Proxy mode** — `POST /v1/chat/completions` for OpenAI, Ollama and a built-in mock, plus an Anthropic adapter (request, response and SSE translation). Streaming passes through event-by-event while TTFT, latency and provider usage are captured. Upstream errors, unreachable upstreams and client disconnects are recorded.
- **SDK (`@llmscope/sdk`)** — `wrap()` for OpenAI/Anthropic clients (streaming included), `trace()` / `span()` / `currentSpan()` on AsyncLocalStorage, a fire-and-forget transport, and `flush()`. No runtime dependencies.
- **Dashboard** — Overview (KPIs, cost over time, requests over time, calls per model, models table), Traces (live SSE, filters, search, URL state, keyboard navigation, load more), Trace detail (span waterfall, prompt/response, token and cost breakdown, errors, metadata), Compare (replay against another model, with deltas), Settings (redaction toggles, retention, pricing editor, export, clear data). Dark/light mode, responsive layout, empty, loading and error states.
- **Demo mode** — 320 seeded traces over 7 days. They include streaming calls, errors (429/529/400/disconnects/tool timeouts), slow calls, nested agent and RAG runs, a model without a price, estimated tokens, and fake secrets that get redacted. A live ticker adds new traces while the demo runs.
- **Quality** — 95 Vitest tests (collector 78, SDK 13, dashboard 4) and 2 Playwright e2e tests against the built CLI. GitHub Actions runs lint, typecheck, test and build (Ubuntu + Windows, Node 20/22) plus an e2e job.

## Verified locally (Windows 11, Node 22)

- `pnpm lint && pnpm typecheck && pnpm test && pnpm build`: all green.
- `pnpm e2e`: 2/2 passed, with no browser console errors.
- `pnpm install && pnpm dev`: collector on :7337 and Vite on :5173 (API proxied) both respond.
- A packed tarball (`pnpm pack`) installed into a clean folder: `npx llmscope --demo` serves the API and the dashboard.
- Manual visual pass of every screen in dark and light mode, and at a 375 px mobile width.

## Untested

- **Real providers.** Every test uses a mock upstream, so no real OpenAI, Anthropic or Ollama endpoint has been called. The Anthropic SSE translation follows the documented event format but hasn't been tried against the live API.
- **The real `openai` / `@anthropic-ai/sdk` packages with `wrap()`.** Tests use structural fakes. The `APIPromise` helpers (`.withResponse()`, `.asResponse()`) are lost once a call is wrapped.
- **The CI workflow has not run on GitHub yet.** It was only checked by running the same commands locally, and only on Windows.
- **macOS/Linux.** Expected to work (CI covers Ubuntu), but nothing was run on them locally.
- **Large databases.** Nothing was tested beyond a few thousand traces. Stats and percentiles are computed in memory.

## Known limitations

- The proxy handles chat completions only: no `/v1/responses`, `/v1/embeddings` or `/v1/models`. Tool calls are stored as JSON text.
- The Anthropic adapter is text-only. Tool use and images become placeholders.
- SDK traces are sent once the root `trace()` callback settles. Spans that finish later (a stream consumed after the callback returns) are lost.
- Replay uses the stored prompt, which is already redacted, so a replay of a prompt that contained secrets differs from the original call.
- Search uses SQL `LIKE` with no full-text index. Exports are built in memory.
- Token estimates use a ~4 chars/token rule of thumb.
- The pricing values are **placeholders** and must be checked by the user.
- There is no authentication. Security relies on binding to loopback, and `--host 0.0.0.0` exposes every trace to the network. DNS-rebinding protection (a Host header check) isn't implemented.
- Redaction is pattern-based, so it can miss secrets in unusual formats and can occasionally hit false positives.
