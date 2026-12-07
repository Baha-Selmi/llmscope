# DECISIONS

One line each: what was chosen and why.

- **Collector package is published as `llmscope`** (dir `packages/collector`) and also hosts the CLI — `npx llmscope` resolves to it directly without an extra wrapper package.
- **Dashboard is bundled into the collector package** (`public/`) at build time — one install, one port, no CDN.
- **Shared API types live in `packages/collector/src/types.ts`**; the dashboard imports them type-only via a tsconfig path — avoids a third build step/package and a dependency cycle.
- **Hand-rolled input validators instead of zod** — keeps the runtime dependency list to fastify, @fastify/static, better-sqlite3.
- **Migrations tracked with `PRAGMA user_version`** — zero extra tables, append-only array in `db.ts`.
- **Trace aggregates are recomputed from spans on every write** — lets the SDK send spans for the same trace in several batches.
- **Trace cost = sum of known span costs; null only if no span has a known cost** — partial knowledge is more useful than null; per-span nulls stay visible in the detail view.
- **Overview KPIs are computed over LLM spans (kind=llm), not traces** — "calls" and "calls per model" mean model calls; an agent trace with 5 LLM calls counts 5.
- **Percentiles use nearest-rank in JS** — exact, simple, fine for local data volumes.
- **Token estimate = ceil(chars / 4)** — provider-agnostic, no tokenizer dependency; values are flagged `tokens_estimated`.
- **Pricing lookup: exact, then longest prefix, after stripping `provider/`** — dated model ids (`gpt-4o-2024-08-06`) price correctly without listing every snapshot.
- **Saving pricing recomputes all stored LLM span costs** — the dashboard always reflects the current table; cost supplied by the SDK for unknown models is dropped on recompute.
- **Pricing overrides are stored in the SQLite settings table**, not by rewriting pricing.json — the package directory may be read-only (npx cache).
- **Fastify logger disabled entirely** — the simplest guarantee that bodies never hit stdout; errors are printed as one-line messages.
- **Secret-looking object keys (apiKey, authorization, password…) are blanked when API-key redaction is on** — catches secrets that don't match a known key pattern.
- **No CORS headers on the API** — browsers on other origins cannot call the local collector (JSON POSTs need a preflight that fails).
- **Proxy injects `stream_options.include_usage` and strips the extra usage-only chunk** when the client didn't ask for it — provider-reported tokens for streams without changing what the client sees.
- **Configured upstream API key wins over the client's Authorization header**; with no configured key the client's header is forwarded — lets apps keep a dummy key while the collector holds the real one, or vice versa.
- **Recorded model = the model the client requested**; the upstream's resolved snapshot name goes to `metadata.responseModel` — keeps model filters/charts stable across dated snapshots.
- **`claude*` models route to the Anthropic adapter automatically** (unless the default upstream is `mock`); `x-llmscope-provider` overrides routing per request.
- **Anthropic adapter is text-only** — tool use / images are flattened to placeholders; documented as a known limitation.
- **TTFT = time from request receipt to the first content-bearing delta** (not the first byte) — a role-only first chunk isn't a "token".
- **Client disconnect mid-stream aborts the upstream request and records the span as `error`** — saves tokens and makes the failure visible.
- **Built-in `mock` provider implemented as a `fetch` replacement** that speaks the OpenAI protocol — exercises exactly the same proxy code path as real providers.
- **Trace/span ids are 32/16 hex chars** — directly usable as OpenTelemetry ids in the OTLP export.
- **SDK has zero runtime dependencies and duck-types clients** (`chat.completions.create` / `messages.create`) — works with any OpenAI/Anthropic SDK version and OpenAI-compatible clones without peer deps.
- **SDK context via AsyncLocalStorage** — nested spans need no manual parent passing and concurrent traces stay isolated.
- **A trace is shipped once, when its root callback settles** — one request per trace; spans that finish after the root (e.g. a stream consumed later) are not included (documented).
- **`span()` outside a trace starts a new trace; wrapped calls outside a trace become single-span traces** — nothing is silently dropped.
- **SDK hides the usage-only chunk it injected into OpenAI streams** — same contract as the proxy.
- **A stream the caller stops reading early is recorded as ok with `metadata.streamAbandoned = true`** — breaking out of a loop is legitimate, not an error.
- **SDK transport failures are swallowed (one console.warn) and never throw into user code** — observability must not break the app.
