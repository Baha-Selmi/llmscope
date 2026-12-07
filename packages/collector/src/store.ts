import { EventEmitter } from 'node:events';
import type { DB } from './db.js';
import { type CostEngine, estimateTokens } from './pricing.js';
import { DEFAULT_REDACTION, redactString, redactValue } from './redact.js';
import type {
  Facets,
  IngestSpan,
  PricingTable,
  Settings,
  SpanKind,
  SpanRecord,
  Stats,
  StatsRange,
  Status,
  TraceDetail,
  TraceFilters,
  TraceListResponse,
  TraceSource,
  TraceSummary,
} from './types.js';

export interface NewTrace {
  id: string;
  name: string;
  source: TraceSource;
  tags?: string[];
  metadata?: Record<string, unknown>;
  spans: IngestSpan[];
}

interface MetricRow {
  model: string | null;
  provider: string | null;
  start_time: number;
  end_time: number | null;
  latency_ms: number | null;
  ttft_ms: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  tokens_estimated: number;
  cost_usd: number | null;
  status: Status;
  error_message: string | null;
  tags: string;
  metadata: string;
}

interface TraceRow extends MetricRow {
  id: string;
  name: string;
  source: TraceSource;
  span_count: number;
}

interface SpanRow extends MetricRow {
  id: string;
  trace_id: string;
  parent_id: string | null;
  name: string;
  kind: SpanKind;
  streaming: number;
  prompt: string | null;
  response: string | null;
}

const DEFAULT_SETTINGS: Settings = { redaction: { ...DEFAULT_REDACTION }, retentionDays: null };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const RANGE_MS: Record<StatsRange, number | null> = { '24h': DAY, '7d': 7 * DAY, '30d': 30 * DAY, all: null };

function parseJson<T>(s: string | null, fallback: T): T {
  if (s == null) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

function metrics(r: MetricRow) {
  return {
    model: r.model,
    provider: r.provider,
    startTime: r.start_time,
    endTime: r.end_time,
    latencyMs: r.latency_ms,
    ttftMs: r.ttft_ms,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    tokensEstimated: r.tokens_estimated === 1,
    costUsd: r.cost_usd,
    status: r.status,
    errorMessage: r.error_message,
    tags: parseJson<string[]>(r.tags, []),
    metadata: parseJson<Record<string, unknown>>(r.metadata, {}),
  };
}

function toTrace(r: TraceRow): TraceSummary {
  return { id: r.id, name: r.name, source: r.source, spanCount: r.span_count, ...metrics(r) };
}

function toSpan(r: SpanRow): SpanRecord {
  return {
    id: r.id,
    traceId: r.trace_id,
    parentId: r.parent_id,
    name: r.name,
    kind: r.kind,
    streaming: r.streaming === 1,
    prompt: parseJson<unknown>(r.prompt, null),
    response: parseJson<unknown>(r.response, null),
    ...metrics(r),
  };
}

/** Extracts human text from a prompt payload for token estimation. */
export function promptText(prompt: unknown): string {
  if (prompt == null) return '';
  if (typeof prompt === 'string') return prompt;
  if (typeof prompt === 'object' && !Array.isArray(prompt)) {
    const p = prompt as Record<string, unknown>;
    if (Array.isArray(p.messages)) {
      const parts: string[] = [];
      if (typeof p.system === 'string') parts.push(p.system);
      for (const m of p.messages) {
        if (m && typeof m === 'object') {
          const c = (m as Record<string, unknown>).content;
          parts.push(typeof c === 'string' ? c : JSON.stringify(c ?? ''));
        }
      }
      return parts.join('\n');
    }
  }
  return JSON.stringify(prompt);
}

export function responseText(response: unknown): string {
  if (response == null) return '';
  if (typeof response === 'string') return response;
  if (typeof response === 'object' && !Array.isArray(response)) {
    const t = (response as Record<string, unknown>).text;
    if (typeof t === 'string') return t;
  }
  return JSON.stringify(response);
}

function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Nearest-rank percentile over a sorted array. */
export function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx] ?? null;
}

export class Store {
  readonly events = new EventEmitter();

  constructor(
    private readonly db: DB,
    private readonly engine: CostEngine,
  ) {
    this.events.setMaxListeners(1000);
    const override = this.getSetting<PricingTable>('pricing');
    if (override) this.engine.setTable(override);
  }

  // ---------- settings ----------
  private getSetting<T>(key: string): T | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? parseJson<T | null>(row.value, null) : null;
  }

  private putSetting(key: string, value: unknown): void {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value));
  }

  getSettings(): Settings {
    const redaction = this.getSetting<Partial<Settings['redaction']>>('redaction') ?? {};
    const retention = this.getSetting<number>('retentionDays');
    return {
      redaction: { ...DEFAULT_SETTINGS.redaction, ...redaction },
      retentionDays: typeof retention === 'number' ? retention : null,
    };
  }

  updateSettings(patch: { redaction?: Partial<Settings['redaction']>; retentionDays?: number | null }): Settings {
    const current = this.getSettings();
    if (patch.redaction) this.putSetting('redaction', { ...current.redaction, ...patch.redaction });
    if (patch.retentionDays !== undefined) this.putSetting('retentionDays', patch.retentionDays);
    return this.getSettings();
  }

  getPricing(): PricingTable {
    return this.engine.getTable();
  }

  /** Replaces the pricing table and recomputes every stored cost. */
  setPricing(table: PricingTable): PricingTable {
    this.putSetting('pricing', table);
    this.engine.setTable(table);
    const spans = this.db
      .prepare(`SELECT id, model, input_tokens, output_tokens FROM spans WHERE kind = 'llm'`)
      .all() as { id: string; model: string | null; input_tokens: number | null; output_tokens: number | null }[];
    const upd = this.db.prepare('UPDATE spans SET cost_usd = ? WHERE id = ?');
    const traceIds = this.db.prepare('SELECT id FROM traces').all() as { id: string }[];
    this.db.transaction(() => {
      for (const s of spans) upd.run(this.engine.cost(s.model, s.input_tokens, s.output_tokens), s.id);
      for (const t of traceIds) this.recomputeTrace(t.id);
    })();
    return table;
  }

  // ---------- writes ----------
  recordTrace(input: NewTrace): TraceSummary {
    const { redaction } = this.getSettings();
    const r = <T>(v: T): T => redactValue(v, redaction) as T;
    const insertSpan = this.db.prepare(`
      INSERT OR REPLACE INTO spans (id, trace_id, parent_id, name, kind, streaming, prompt, response,
        model, provider, start_time, end_time, latency_ms, ttft_ms, input_tokens, output_tokens, tokens_estimated,
        cost_usd, status, error_message, tags, metadata)
      VALUES (@id, @trace_id, @parent_id, @name, @kind, @streaming, @prompt, @response,
        @model, @provider, @start_time, @end_time, @latency_ms, @ttft_ms, @input_tokens, @output_tokens, @tokens_estimated,
        @cost_usd, @status, @error_message, @tags, @metadata)`);
    const upsertTrace = this.db.prepare(`
      INSERT INTO traces (id, name, source, start_time, tags, metadata) VALUES (@id, @name, @source, @start_time, @tags, @metadata)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, tags = excluded.tags, metadata = excluded.metadata`);

    const tx = this.db.transaction(() => {
      const firstStart = input.spans.reduce((m, s) => Math.min(m, s.startTime), Number.POSITIVE_INFINITY);
      upsertTrace.run({
        id: input.id,
        name: redactString(input.name, redaction),
        source: input.source,
        start_time: Number.isFinite(firstStart) ? firstStart : Date.now(),
        tags: JSON.stringify(input.tags ?? []),
        metadata: JSON.stringify(r(input.metadata ?? {})),
      });
      for (const s of input.spans) {
        const kind: SpanKind = s.kind ?? 'custom';
        let inputTokens = s.inputTokens ?? null;
        let outputTokens = s.outputTokens ?? null;
        let estimated = s.tokensEstimated === true;
        if (kind === 'llm') {
          if (inputTokens == null && s.prompt != null) {
            inputTokens = estimateTokens(promptText(s.prompt));
            estimated = true;
          }
          if (outputTokens == null && s.response != null) {
            outputTokens = estimateTokens(responseText(s.response));
            estimated = true;
          }
        }
        const computed = kind === 'llm' ? this.engine.cost(s.model, inputTokens, outputTokens) : null;
        const end = s.endTime ?? null;
        insertSpan.run({
          id: s.id,
          trace_id: input.id,
          parent_id: s.parentId ?? null,
          name: redactString(s.name, redaction),
          kind,
          streaming: s.streaming ? 1 : 0,
          prompt: s.prompt === undefined ? null : JSON.stringify(r(s.prompt)),
          response: s.response === undefined ? null : JSON.stringify(r(s.response)),
          model: s.model ?? null,
          provider: s.provider ?? null,
          start_time: s.startTime,
          end_time: end,
          latency_ms: end != null ? Math.max(0, Math.round(end - s.startTime)) : null,
          ttft_ms: s.ttftMs != null ? Math.round(s.ttftMs) : null,
          input_tokens: inputTokens,
          output_tokens: outputTokens,
          tokens_estimated: estimated ? 1 : 0,
          cost_usd: computed ?? (typeof s.costUsd === 'number' && Number.isFinite(s.costUsd) ? s.costUsd : null),
          status: s.status ?? (s.errorMessage ? 'error' : 'ok'),
          error_message: s.errorMessage ? redactString(s.errorMessage, redaction) : null,
          tags: JSON.stringify(s.tags ?? []),
          metadata: JSON.stringify(r(s.metadata ?? {})),
        });
      }
      this.recomputeTrace(input.id);
    });
    tx();
    const summary = this.getTraceSummary(input.id);
    if (!summary) throw new Error(`trace ${input.id} vanished after insert`);
    this.events.emit('trace', summary);
    return summary;
  }

  /** Re-derives a trace's aggregate columns from its spans. */
  private recomputeTrace(traceId: string): void {
    const spans = (this.db.prepare('SELECT * FROM spans WHERE trace_id = ? ORDER BY start_time ASC').all(traceId) as SpanRow[]);
    if (spans.length === 0) return;
    const llm = spans.filter((s) => s.kind === 'llm');
    const primary = llm.find((s) => s.model) ?? llm[0] ?? null;
    const start = Math.min(...spans.map((s) => s.start_time));
    const ends = spans.map((s) => s.end_time).filter((e): e is number => e != null);
    const end = ends.length ? Math.max(...ends) : null;
    const sum = (vals: (number | null)[]): number | null => {
      const known = vals.filter((v): v is number => v != null);
      return known.length ? known.reduce((a, b) => a + b, 0) : null;
    };
    const errored = spans.find((s) => s.status === 'error' && s.error_message) ?? spans.find((s) => s.status === 'error');
    this.db
      .prepare(`UPDATE traces SET model = ?, provider = ?, start_time = ?, end_time = ?, latency_ms = ?, ttft_ms = ?,
        input_tokens = ?, output_tokens = ?, tokens_estimated = ?, cost_usd = ?, status = ?, error_message = ?, span_count = ?
        WHERE id = ?`)
      .run(
        primary?.model ?? null,
        primary?.provider ?? null,
        start,
        end,
        end != null ? end - start : null,
        primary?.ttft_ms ?? null,
        sum(llm.map((s) => s.input_tokens)),
        sum(llm.map((s) => s.output_tokens)),
        spans.some((s) => s.tokens_estimated === 1) ? 1 : 0,
        sum(spans.map((s) => s.cost_usd)),
        errored ? 'error' : 'ok',
        errored ? (errored.error_message ?? 'error') : null,
        spans.length,
        traceId,
      );
  }

  clear(): void {
    this.db.exec('DELETE FROM spans; DELETE FROM traces;');
    this.events.emit('cleared');
  }

  /** Deletes traces that started before the retention window. Returns rows deleted. */
  prune(retentionDays: number, now = Date.now()): number {
    const cutoff = now - retentionDays * DAY;
    return this.db.prepare('DELETE FROM traces WHERE start_time < ?').run(cutoff).changes;
  }

  // ---------- reads ----------
  getTraceSummary(id: string): TraceSummary | null {
    const row = this.db.prepare('SELECT * FROM traces WHERE id = ?').get(id) as TraceRow | undefined;
    return row ? toTrace(row) : null;
  }

  getTrace(id: string): TraceDetail | null {
    const trace = this.getTraceSummary(id);
    if (!trace) return null;
    const spans = (this.db.prepare('SELECT * FROM spans WHERE trace_id = ? ORDER BY start_time ASC').all(id) as SpanRow[]).map(toSpan);
    return { trace, spans };
  }

  getSpan(id: string): SpanRecord | null {
    const row = this.db.prepare('SELECT * FROM spans WHERE id = ?').get(id) as SpanRow | undefined;
    return row ? toSpan(row) : null;
  }

  count(): number {
    return (this.db.prepare('SELECT COUNT(*) AS n FROM traces').get() as { n: number }).n;
  }

  listTraces(f: TraceFilters): TraceListResponse {
    const where: string[] = [];
    const params: Record<string, string | number> = {};
    if (f.model) { where.push('t.model = @model'); params.model = f.model; }
    if (f.status) { where.push('t.status = @status'); params.status = f.status; }
    if (f.tag) { where.push('EXISTS (SELECT 1 FROM json_each(t.tags) WHERE value = @tag)'); params.tag = f.tag; }
    if (f.minLatency != null) { where.push('t.latency_ms >= @minLatency'); params.minLatency = f.minLatency; }
    if (f.maxLatency != null) { where.push('t.latency_ms <= @maxLatency'); params.maxLatency = f.maxLatency; }
    if (f.minCost != null) { where.push('t.cost_usd >= @minCost'); params.minCost = f.minCost; }
    if (f.maxCost != null) { where.push('t.cost_usd <= @maxCost'); params.maxCost = f.maxCost; }
    if (f.q && f.q.trim()) {
      params.q = `%${likeEscape(f.q.trim())}%`;
      where.push(`(t.name LIKE @q ESCAPE '\\' OR t.model LIKE @q ESCAPE '\\' OR t.error_message LIKE @q ESCAPE '\\' OR t.id LIKE @q ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM spans s WHERE s.trace_id = t.id AND (s.name LIKE @q ESCAPE '\\' OR s.prompt LIKE @q ESCAPE '\\' OR s.response LIKE @q ESCAPE '\\')))`);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM traces t ${w}`).get(params) as { n: number }).n;
    const limit = Math.min(Math.max(f.limit ?? 50, 1), 500);
    const offset = Math.max(f.offset ?? 0, 0);
    const rows = this.db
      .prepare(`SELECT t.* FROM traces t ${w} ORDER BY t.start_time DESC, t.id DESC LIMIT ${limit} OFFSET ${offset}`)
      .all(params) as TraceRow[];
    return { items: rows.map(toTrace), total };
  }

  *iterateTraces(): Generator<TraceDetail> {
    const ids = this.db.prepare('SELECT id FROM traces ORDER BY start_time ASC').all() as { id: string }[];
    for (const { id } of ids) {
      const d = this.getTrace(id);
      if (d) yield d;
    }
  }

  facets(): Facets {
    const col = (sql: string) => (this.db.prepare(sql).all() as { v: string }[]).map((r) => r.v);
    return {
      models: col(`SELECT DISTINCT model AS v FROM spans WHERE model IS NOT NULL ORDER BY v`),
      tags: col(`SELECT DISTINCT j.value AS v FROM traces t, json_each(t.tags) j ORDER BY v`),
      providers: col(`SELECT DISTINCT provider AS v FROM spans WHERE provider IS NOT NULL ORDER BY v`),
    };
  }

  stats(range: StatsRange, now = Date.now()): Stats {
    const span = RANGE_MS[range];
    const since = span == null ? 0 : now - span;
    const rows = this.db
      .prepare(`SELECT model, start_time, latency_ms, cost_usd, status, input_tokens, output_tokens
        FROM spans WHERE kind = 'llm' AND start_time >= ? AND start_time <= ?`)
      .all(since, now) as Pick<SpanRow, 'model' | 'start_time' | 'latency_ms' | 'cost_usd' | 'status' | 'input_tokens' | 'output_tokens'>[];
    const totalTraces = (this.db.prepare('SELECT COUNT(*) AS n FROM traces WHERE start_time >= ? AND start_time <= ?').get(since, now) as { n: number }).n;

    const bucket: Stats['bucket'] = range === '24h' ? 'hour' : 'day';
    const size = bucket === 'hour' ? HOUR : DAY;
    const first = span == null ? (rows.length ? Math.min(...rows.map((r) => r.start_time)) : now) : since;
    const series = new Map<number, { t: number; cost: number; calls: number; errors: number }>();
    for (let t = Math.floor(first / size) * size; t <= now; t += size) series.set(t, { t, cost: 0, calls: 0, errors: 0 });

    const models = new Map<string, { model: string; calls: number; cost: number | null; errors: number }>();
    const latencies: number[] = [];
    let cost = 0;
    let errors = 0;
    let inTok = 0;
    let outTok = 0;
    for (const r of rows) {
      const c = r.cost_usd ?? 0;
      const isErr = r.status === 'error';
      cost += c;
      if (isErr) errors++;
      inTok += r.input_tokens ?? 0;
      outTok += r.output_tokens ?? 0;
      if (r.latency_ms != null) latencies.push(r.latency_ms);
      const key = Math.floor(r.start_time / size) * size;
      const b = series.get(key) ?? { t: key, cost: 0, calls: 0, errors: 0 };
      b.cost += c;
      b.calls++;
      if (isErr) b.errors++;
      series.set(key, b);
      const name = r.model ?? 'unknown';
      const m = models.get(name) ?? { model: name, calls: 0, cost: null, errors: 0 };
      m.calls++;
      if (r.cost_usd != null) m.cost = (m.cost ?? 0) + r.cost_usd;
      if (isErr) m.errors++;
      models.set(name, m);
    }
    latencies.sort((a, b) => a - b);
    return {
      range,
      totalCalls: rows.length,
      totalTraces,
      totalCostUsd: cost,
      errorRate: rows.length ? errors / rows.length : 0,
      p50LatencyMs: percentile(latencies, 0.5),
      p95LatencyMs: percentile(latencies, 0.95),
      inputTokens: inTok,
      outputTokens: outTok,
      bucket,
      costOverTime: [...series.values()].sort((a, b) => a.t - b.t),
      callsPerModel: [...models.values()].sort((a, b) => b.calls - a.calls),
    };
  }
}
