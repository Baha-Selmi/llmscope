# Contributing to llmscope

Thanks for helping! llmscope aims to stay small, local-first and dependable.

## Setup

```bash
pnpm install            # Node >= 20, pnpm 9
pnpm dev                # collector with demo data on :7337, dashboard with HMR on :5173
```

## Before you open a PR

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm exec playwright install chromium && pnpm e2e   # if you touched the dashboard or CLI
```

CI runs the same commands on Linux and Windows.

## Ground rules

- **TypeScript strict, no `any`.** Use `unknown` and narrow.
- **Tests first** for the collector, cost engine, redaction and proxy. Tests use the mock upstream in `packages/collector/test/mock-upstream.ts` — never real API keys or network.
- **Privacy is not negotiable.** No telemetry, no new outbound calls, no prompt/response bodies in logs, redaction before storage, loopback by default. PRs that weaken these will not be merged.
- **Schema changes** append a migration to `MIGRATIONS` in `packages/collector/src/db.ts`; never edit a shipped one.
- **Decisions.** If you make a non-obvious choice, add a one-line entry to `DECISIONS.md`.
- **Commits** follow [Conventional Commits](https://www.conventionalcommits.org) (`feat(proxy): …`, `fix(dashboard): …`).

## Where things live

See [CLAUDE.md](CLAUDE.md) for the architecture map and [SPEC.md](SPEC.md) for the data model and API.
Looking for a first task? Check [docs/good-first-issues.md](docs/good-first-issues.md).

## Reporting security issues

Please don't open a public issue — see [SECURITY.md](SECURITY.md).
