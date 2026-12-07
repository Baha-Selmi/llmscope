# CLAUDE.md — llmscope

Local-first LLM observability. One command (`npx llmscope`), no account, no telemetry.

## Architecture

```
packages/collector   (npm name: `llmscope`) Fastify server + better-sqlite3 store + CLI.
                     - OpenAI-compatible proxy  POST /v1/chat/completions  -> upstream (openai | anthropic adapter | ollama | mock)
                     - REST API under /api      (traces, stats, ingest, settings, pricing, replay, export, SSE stream)
                     - serves the built dashboard (copied into packages/collector/public at build time)
packages/sdk         (`@llmscope/sdk`) wrap(openai|anthropic client), trace(), span(); ships spans to POST /api/ingest
apps/dashboard       (`@llmscope/dashboard`, private) Vite + React + Tailwind + Recharts SPA
e2e/                 Playwright smoke test against the built CLI in --demo mode
```

Data flow: capture (proxy or SDK) -> redaction -> cost engine -> SQLite (traces + spans) -> event bus -> SSE -> dashboard.

Key collector modules (`packages/collector/src`):
- `db.ts` migrations (PRAGMA user_version) · `store.ts` all SQL · `redact.ts` · `pricing.ts` + `pricing.json`
- `proxy/` upstream adapters + SSE passthrough · `api.ts` REST routes · `server.ts` buildServer() · `cli.ts`
- `demo.ts` deterministic seed generator · `otel.ts` OTLP/JSON export · `types.ts` shared API types (dashboard imports these type-only)

## Commands

```
pnpm install
pnpm dev          # collector (tsx watch, --demo, port 7337) + Vite dashboard (5173, proxies /api)
pnpm lint         # eslint (flat config at root)
pnpm typecheck    # tsc --noEmit in every package
pnpm test         # vitest in every package
pnpm build        # dashboard -> collector (copies dashboard dist) -> sdk
pnpm e2e          # playwright smoke test (needs `pnpm build` and `pnpm exec playwright install chromium`)
node packages/collector/dist/cli.js --demo   # what `npx llmscope --demo` runs
```

Gate after every milestone: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`, then a conventional commit.

## Conventions

- TypeScript strict everywhere; `any` is forbidden (lint error). Use `unknown` + narrowing.
- ESM only. Node >= 20. Collector/SDK compile with `tsc` (NodeNext) — relative imports need `.js` suffixes.
- All SQL lives in `store.ts`/`db.ts`. Schema changes = append a new migration, never edit an old one.
- Tests use a mock upstream HTTP server. Never real API keys, never real network.
- Write tests first for collector, cost engine, redaction, streaming proxy.
- Ambiguity: pick the reasonable option and add a line to DECISIONS.md.

## Hard rules (privacy & safety)

1. Everything stays on the machine. Zero telemetry. The only outbound calls are to the user-configured upstream (proxy/replay). Dashboard loads no CDN assets/fonts.
2. Redaction (API keys, emails, bearer tokens) runs before anything is stored; enabled by default.
3. Never log prompt or response bodies to stdout/stderr. Fastify's logger is off; the CLI prints only a banner and errors without payloads.
4. Bind to 127.0.0.1 by default; `--host` must be explicit to expose it.
5. Prefer provider-reported token usage; estimate only when missing and set `tokens_estimated = 1`.
6. Unknown model price => `cost_usd = null`, never throw.
7. Pricing values in pricing.json are placeholders — README must say so.
