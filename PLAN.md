# PLAN — milestones

Each milestone ends with `pnpm lint && pnpm typecheck && pnpm test && pnpm build` green and a conventional commit.

- [x] M1 Scaffold + CI — pnpm workspace, tsconfig base, eslint, vitest, package skeletons, GitHub Actions
- [x] M2 Collector core — migrations, store, redaction, cost engine, REST API, SSE bus (tests first)
- [x] M3 Proxy mode — OpenAI/Ollama passthrough, Anthropic adapter, mock upstream, SSE streaming w/ TTFT (tests first, mock upstream)
- [x] M4 SDK — wrap(openai|anthropic), trace/span with AsyncLocalStorage, streaming wrap, ingest transport
- [x] M5 Dashboard — layout/theme, Overview, Traces (live), Trace detail, Settings
- [x] M6 Demo mode + CLI — seed generator, live demo ticker, `llmscope` bin serving dashboard
- [x] M7 Compare/replay — replay endpoint + Compare screen
- [x] M8 Export — JSON + OTLP/JSON
- [x] M9 Polish — Playwright smoke, visual pass, README, community files, DECISIONS, publish metadata
