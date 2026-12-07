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
