# llmscope — SPEC

## 1. Data model (SQLite, migrations via `PRAGMA user_version`)

### traces
| column | type | notes |
|---|---|---|
| id | TEXT PK | uuid / 32-hex |
| name | TEXT | e.g. `chat.completions`, `support-agent` |
| source | TEXT | `proxy` \| `sdk` \| `demo` \| `replay` |
| model | TEXT NULL | model of first LLM span |
| provider | TEXT NULL | |
| start_time / end_time | INTEGER | epoch ms |
| latency_ms | INTEGER NULL | end - start |
| ttft_ms | INTEGER NULL | from root LLM span when streaming |
| input_tokens / output_tokens | INTEGER NULL | sums over LLM spans |
| tokens_estimated | INTEGER 0/1 | 1 if any span estimated |
| cost_usd | REAL NULL | sum of known span costs; NULL if none known |
| status | TEXT | `ok` \| `error` (error if any span errored) |
| error_message | TEXT NULL | first error |
| tags | TEXT | JSON array of strings |
| metadata | TEXT | JSON object |
| span_count | INTEGER | |

### spans
Same metric columns as traces plus: `trace_id` (FK, cascade), `parent_id` (NULL for root), `kind` (`llm|agent|tool|retrieval|chain|custom`), `streaming` (0/1), `prompt` (JSON text), `response` (JSON text).

LLM span payload shapes (normalized):
- prompt: `{ messages: [{role, content}], system?: string, params: {...} }`
- response: `{ text: string, finishReason?: string }`
Other spans: arbitrary JSON input/output.

### settings
`key TEXT PK, value TEXT (JSON)`. Keys: `redaction` `{apiKeys, emails, bearerTokens}` (all true by default), `retentionDays` (number | null), `pricing` (override of bundled pricing.json).

Indexes: traces(start_time), traces(model), traces(status), spans(trace_id), spans(start_time).

## 2. Cost engine
`pricing.json`: `{ models: { "<model>": { input, output } } }`, USD per 1M tokens, placeholder values.
Lookup: strip `provider/` prefix → exact match → longest key that the model id starts with → null.
`cost = in/1e6*input + out/1e6*output`; null when model unknown or both token counts null.
Token estimation: `ceil(chars/4)` over message text when the provider gives no usage; flagged.

## 3. HTTP API (default `http://127.0.0.1:7337`)

| Method | Path | Purpose |
|---|---|---|
| POST | /v1/chat/completions | OpenAI-compatible proxy (stream + non-stream) |
| GET | /api/health | `{ok, version, demo}` |
| GET | /api/traces | list; query: `model,status,tag,q,minLatency,maxLatency,minCost,maxCost,limit,offset` → `{items,total}` |
| GET | /api/traces/:id | `{trace, spans}` |
| DELETE | /api/traces | delete all |
| GET | /api/stats?range=24h\|7d\|30d\|all | overview KPIs + series |
| GET | /api/facets | `{models, tags, providers}` |
| GET | /api/stream | SSE, event `trace` with TraceSummary, `ping` every 15s |
| POST | /api/ingest | SDK payload `{trace, spans}` |
| GET/PUT | /api/settings | redaction toggles, retention |
| GET/PUT | /api/pricing | pricing table; PUT recomputes all costs |
| GET | /api/upstreams | configured providers (no secrets) |
| POST | /api/replay | `{spanId, model, provider?}` → `{original, replay}`; replay stored as trace tagged `replay` |
| GET | /api/export?format=json\|otlp | file download |

Proxy headers: `x-llmscope-provider` (force provider), `x-llmscope-name`, `x-llmscope-tags` (comma separated). Routing: header → `claude*` models to anthropic → default upstream (`--upstream`).

## 4. Screens
1. **Overview** — KPI tiles (calls, cost, error rate, p50, p95 latency), cost over time (area), calls per model (bar), range picker.
2. **Traces** — table with live SSE inserts, filters (model, status, min latency, min cost, tag), search, keyboard nav (`/` search, `j/k` move, `Enter` open).
3. **Trace detail** — span tree (indented waterfall), selected span: prompt messages, response, tokens/cost breakdown (estimated badge), error box, metadata.
4. **Compare** — pick LLM span + target model/provider → replay → side-by-side outputs with latency/tokens/cost deltas.
5. **Settings** — pricing editor (table, add/remove rows), redaction toggles, retention days, export buttons (JSON, OTLP), clear data.
Global: dark/light toggle (persisted, defaults to system), responsive sidebar, empty/loading/error states, `g o / g t / g c / g s` shortcuts, visible focus rings.

## 5. CLI
`llmscope [--port 7337] [--host 127.0.0.1] [--db path] [--demo] [--upstream openai|anthropic|ollama|mock] [--retention-days N]`
Env: `OPENAI_API_KEY, OPENAI_BASE_URL, ANTHROPIC_API_KEY, ANTHROPIC_BASE_URL, OLLAMA_BASE_URL, LLMSCOPE_DB`.
`--demo`: in-memory DB, ~300 seeded traces over 7 days, mock upstream default, a new live trace every few seconds.

## 6. SDK
```ts
import { configure, wrap, trace, span, flush } from '@llmscope/sdk';
configure({ endpoint: 'http://127.0.0.1:7337' });
const openai = wrap(new OpenAI());
await trace('agent', async () => { await span('retrieve', fn, { kind: 'retrieval' }); await openai.chat.completions.create(...) });
```
Context propagated with AsyncLocalStorage. Transport failures never throw into user code.
