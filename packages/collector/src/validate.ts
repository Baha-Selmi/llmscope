// Small hand-rolled validators for untrusted HTTP input (keeps the runtime dependency list short).
import type { IngestPayload, IngestSpan, Settings, SpanKind, Status, StatsRange, TraceFilters } from './types.js';

export class ValidationError extends Error {}

const KINDS: readonly SpanKind[] = ['llm', 'agent', 'tool', 'retrieval', 'chain', 'custom'];
const STATUSES: readonly Status[] = ['ok', 'error'];
const RANGES: readonly StatsRange[] = ['24h', '7d', '30d', 'all'];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function str(o: Obj, k: string, required: true, max?: number): string;
function str(o: Obj, k: string, required: false, max?: number): string | null | undefined;
function str(o: Obj, k: string, required: boolean, max = 10_000): string | null | undefined {
  const v = o[k];
  if (v === undefined || v === null) {
    if (required) throw new ValidationError(`${k} is required`);
    return v;
  }
  if (typeof v !== 'string') throw new ValidationError(`${k} must be a string`);
  if (required && !v) throw new ValidationError(`${k} must not be empty`);
  return v.slice(0, max);
}

function num(o: Obj, k: string, required: boolean): number | null | undefined {
  const v = o[k];
  if (v === undefined || v === null) {
    if (required) throw new ValidationError(`${k} is required`);
    return v;
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new ValidationError(`${k} must be a finite number`);
  return v;
}

function nonNegInt(o: Obj, k: string): number | null | undefined {
  const v = num(o, k, false);
  if (v != null && v < 0) throw new ValidationError(`${k} must be >= 0`);
  return v == null ? v : Math.round(v);
}

function strArray(o: Obj, k: string): string[] | undefined {
  const v = o[k];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw new ValidationError(`${k} must be an array of strings`);
  return (v as string[]).slice(0, 50).map((s) => s.slice(0, 100));
}

function obj(o: Obj, k: string): Record<string, unknown> | undefined {
  const v = o[k];
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) throw new ValidationError(`${k} must be an object`);
  return v;
}

function bool(o: Obj, k: string): boolean | undefined {
  const v = o[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'boolean') throw new ValidationError(`${k} must be a boolean`);
  return v;
}

function parseSpan(v: unknown, i: number): IngestSpan {
  if (!isObj(v)) throw new ValidationError(`spans[${i}] must be an object`);
  const kind = v.kind;
  if (kind !== undefined && !KINDS.includes(kind as SpanKind)) throw new ValidationError(`spans[${i}].kind is invalid`);
  const status = v.status;
  if (status !== undefined && !STATUSES.includes(status as Status)) throw new ValidationError(`spans[${i}].status is invalid`);
  const span: IngestSpan = {
    id: str(v, 'id', true, 128),
    name: str(v, 'name', true, 200),
    startTime: num(v, 'startTime', true) as number,
    parentId: str(v, 'parentId', false, 128) ?? null,
    kind: (kind as SpanKind | undefined) ?? 'custom',
    model: str(v, 'model', false, 200) ?? null,
    provider: str(v, 'provider', false, 50) ?? null,
    endTime: num(v, 'endTime', false) ?? null,
    ttftMs: nonNegInt(v, 'ttftMs') ?? null,
    inputTokens: nonNegInt(v, 'inputTokens') ?? null,
    outputTokens: nonNegInt(v, 'outputTokens') ?? null,
    tokensEstimated: bool(v, 'tokensEstimated') ?? false,
    costUsd: num(v, 'costUsd', false) ?? null,
    status: (status as Status | undefined) ?? undefined,
    errorMessage: str(v, 'errorMessage', false, 4000) ?? null,
    streaming: bool(v, 'streaming') ?? false,
    tags: strArray(v, 'tags'),
    metadata: obj(v, 'metadata'),
    prompt: v.prompt,
    response: v.response,
  };
  return span;
}

export function parseIngest(body: unknown): IngestPayload {
  if (!isObj(body)) throw new ValidationError('body must be an object');
  const t = body.trace;
  if (!isObj(t)) throw new ValidationError('trace must be an object');
  if (!Array.isArray(body.spans)) throw new ValidationError('spans must be an array');
  if (body.spans.length > 5000) throw new ValidationError('too many spans');
  return {
    trace: { id: str(t, 'id', true, 128), name: str(t, 'name', true, 200), tags: strArray(t, 'tags'), metadata: obj(t, 'metadata') },
    spans: body.spans.map(parseSpan),
  };
}

function qNum(q: Obj, k: string): number | undefined {
  const v = q[k];
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new ValidationError(`${k} must be a number`);
  return n;
}

function qStr(q: Obj, k: string): string | undefined {
  const v = q[k];
  return typeof v === 'string' && v !== '' ? v : undefined;
}

export function parseFilters(q: unknown): TraceFilters {
  const o = isObj(q) ? q : {};
  const status = qStr(o, 'status');
  if (status !== undefined && !STATUSES.includes(status as Status)) throw new ValidationError('status must be ok or error');
  return {
    model: qStr(o, 'model'),
    status: status as Status | undefined,
    tag: qStr(o, 'tag'),
    q: qStr(o, 'q'),
    minLatency: qNum(o, 'minLatency'),
    maxLatency: qNum(o, 'maxLatency'),
    minCost: qNum(o, 'minCost'),
    maxCost: qNum(o, 'maxCost'),
    limit: qNum(o, 'limit'),
    offset: qNum(o, 'offset'),
  };
}

export function parseRange(q: unknown): StatsRange {
  const r = isObj(q) ? q.range : undefined;
  if (r === undefined) return '7d';
  if (!RANGES.includes(r as StatsRange)) throw new ValidationError('range must be one of 24h, 7d, 30d, all');
  return r as StatsRange;
}

export function parseSettingsPatch(body: unknown): { redaction?: Partial<Settings['redaction']>; retentionDays?: number | null } {
  if (!isObj(body)) throw new ValidationError('body must be an object');
  const out: { redaction?: Partial<Settings['redaction']>; retentionDays?: number | null } = {};
  if ('retentionDays' in body) {
    const v = body.retentionDays;
    if (v === null) out.retentionDays = null;
    else if (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 3650) out.retentionDays = v;
    else throw new ValidationError('retentionDays must be null or an integer between 1 and 3650');
  }
  const r = obj(body, 'redaction');
  if (r) {
    out.redaction = {};
    for (const k of ['apiKeys', 'emails', 'bearerTokens'] as const) {
      const b = bool(r, k);
      if (b !== undefined) out.redaction[k] = b;
    }
  }
  return out;
}
