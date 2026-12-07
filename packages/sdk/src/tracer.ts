import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { getConfig } from './config.js';
import { send } from './transport.js';
import type { IngestSpan, SpanKind } from './types.js';

export const newTraceId = (): string => randomBytes(16).toString('hex');
export const newSpanId = (): string => randomBytes(8).toString('hex');

interface TraceState {
  id: string;
  name: string;
  tags: string[];
  metadata: Record<string, unknown>;
  spans: IngestSpan[];
}

interface Ctx {
  trace: TraceState;
  span: SpanHandle;
}

const als = new AsyncLocalStorage<Ctx>();

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : typeof e === 'string' ? e : 'unknown error');

/** A live span. Returned by currentSpan() and passed to trace()/span() callbacks. */
export class SpanHandle {
  readonly record: IngestSpan;
  constructor(record: IngestSpan) {
    this.record = record;
  }
  get id(): string {
    return this.record.id;
  }
  setMetadata(meta: Record<string, unknown>): this {
    this.record.metadata = { ...this.record.metadata, ...meta };
    return this;
  }
  setInput(input: unknown): this {
    if (getConfig().captureContent) this.record.prompt = input;
    return this;
  }
  setOutput(output: unknown): this {
    if (getConfig().captureContent) this.record.response = output;
    return this;
  }
  setTokens(input: number | null, output: number | null): this {
    this.record.inputTokens = input;
    this.record.outputTokens = output;
    return this;
  }
  setModel(model: string, provider?: string): this {
    this.record.model = model;
    if (provider) this.record.provider = provider;
    return this;
  }
  /** Adds trace-level tags. */
  tag(...tags: string[]): this {
    const ctx = als.getStore();
    if (ctx) ctx.trace.tags.push(...tags);
    return this;
  }
  fail(err: unknown): this {
    this.record.status = 'error';
    this.record.errorMessage = errorMessage(err);
    return this;
  }
  end(): void {
    if (this.record.endTime == null) this.record.endTime = Date.now();
  }
}

export interface TraceOptions {
  tags?: string[];
  metadata?: Record<string, unknown>;
  /** Kind of the root span. Default 'chain'. */
  kind?: SpanKind;
  input?: unknown;
}

export interface SpanOptions {
  kind?: SpanKind;
  metadata?: Record<string, unknown>;
  input?: unknown;
  /** Record the callback's return value as the span output when none was set. Default true. */
  captureOutput?: boolean;
}

function makeSpan(name: string, parentId: string | null, kind: SpanKind, metadata?: Record<string, unknown>): SpanHandle {
  return new SpanHandle({ id: newSpanId(), parentId, name, kind, startTime: Date.now(), endTime: null, status: 'ok', metadata: metadata ?? {} });
}

async function runIn<T>(ctx: Ctx, fn: (s: SpanHandle) => T | Promise<T>, captureOutput: boolean): Promise<T> {
  try {
    const out = await als.run(ctx, () => fn(ctx.span));
    if (captureOutput && ctx.span.record.response === undefined && out !== undefined && isSerializable(out)) ctx.span.setOutput(out);
    return out;
  } catch (err) {
    ctx.span.fail(err);
    throw err;
  } finally {
    ctx.span.end();
  }
}

function isSerializable(v: unknown): boolean {
  if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) return true;
  if (typeof v !== 'object') return false;
  if (typeof (v as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function') return false;
  try {
    return JSON.stringify(v).length < 200_000;
  } catch {
    return false;
  }
}

/** Starts a new trace (root span) and runs fn inside it. Ships the trace when fn settles. */
export async function trace<T>(name: string, fn: (span: SpanHandle) => T | Promise<T>, opts: TraceOptions = {}): Promise<T> {
  const cfg = getConfig();
  const state: TraceState = { id: newTraceId(), name, tags: [...cfg.defaultTags, ...(opts.tags ?? [])], metadata: { ...opts.metadata }, spans: [] };
  const root = makeSpan(name, null, opts.kind ?? 'chain');
  if (opts.input !== undefined) root.setInput(opts.input);
  state.spans.push(root.record);
  try {
    return await runIn({ trace: state, span: root }, fn, true);
  } finally {
    send({ trace: { id: state.id, name: state.name, tags: state.tags, metadata: state.metadata }, spans: state.spans });
  }
}

/** Runs fn as a child span of the current span. Outside a trace it starts a new trace. */
export async function span<T>(name: string, fn: (span: SpanHandle) => T | Promise<T>, opts: SpanOptions = {}): Promise<T> {
  const ctx = als.getStore();
  if (!ctx) return trace(name, fn, { kind: opts.kind, metadata: opts.metadata, input: opts.input });
  const child = makeSpan(name, ctx.span.id, opts.kind ?? 'custom', opts.metadata);
  if (opts.input !== undefined) child.setInput(opts.input);
  ctx.trace.spans.push(child.record);
  return runIn({ trace: ctx.trace, span: child }, fn, opts.captureOutput ?? true);
}

export function currentSpan(): SpanHandle | undefined {
  return als.getStore()?.span;
}

/**
 * Low-level: opens a child span (or a standalone single-span trace) that the caller finishes later.
 * Used by wrap() for streaming calls whose lifetime outlives the create() promise.
 */
export function openSpan(name: string, kind: SpanKind, fallbackTraceName: string): { span: SpanHandle; finish: () => void } {
  const ctx = als.getStore();
  if (ctx) {
    const child = makeSpan(name, ctx.span.id, kind);
    ctx.trace.spans.push(child.record);
    return { span: child, finish: () => child.end() };
  }
  const cfg = getConfig();
  const s = makeSpan(name, null, kind);
  return {
    span: s,
    finish: () => {
      s.end();
      send({ trace: { id: newTraceId(), name: fallbackTraceName, tags: [...cfg.defaultTags] }, spans: [s.record] });
    },
  };
}
