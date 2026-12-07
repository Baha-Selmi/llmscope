// OTLP/JSON (OpenTelemetry protocol, JSON encoding) export using GenAI semantic-convention attribute names.
import { createHash } from 'node:crypto';
import type { SpanRecord, TraceDetail } from './types.js';
import { VERSION } from './version.js';

type AnyValue = { stringValue: string } | { intValue: string } | { doubleValue: number } | { boolValue: boolean };
export interface KeyValue {
  key: string;
  value: AnyValue;
}
export interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: KeyValue[];
  status: { code: number; message?: string };
}
export interface OtlpDocument {
  resourceSpans: {
    resource: { attributes: KeyValue[] };
    scopeSpans: { scope: { name: string; version: string }; spans: OtlpSpan[] }[];
  }[];
}

/** Returns `id` if it already is `len` hex chars, otherwise a stable hash-derived hex id. */
export function otelId(id: string, len: 16 | 32): string {
  if (new RegExp(`^[0-9a-fA-F]{${len}}$`).test(id)) return id.toLowerCase();
  return createHash('sha256').update(id).digest('hex').slice(0, len);
}

const nanos = (ms: number) => `${BigInt(Math.round(ms)) * 1_000_000n}`;

function attrs(s: SpanRecord): KeyValue[] {
  const out: KeyValue[] = [];
  const str = (key: string, v: string | null | undefined) => v != null && out.push({ key, value: { stringValue: v } });
  const int = (key: string, v: number | null | undefined) => v != null && out.push({ key, value: { intValue: String(Math.round(v)) } });
  str('llmscope.span.kind', s.kind);
  if (s.kind === 'llm') {
    str('gen_ai.operation.name', 'chat');
    str('gen_ai.system', s.provider);
    str('gen_ai.request.model', s.model);
    int('gen_ai.usage.input_tokens', s.inputTokens);
    int('gen_ai.usage.output_tokens', s.outputTokens);
    const finish = typeof s.response === 'object' && s.response !== null ? (s.response as { finishReason?: unknown }).finishReason : undefined;
    if (typeof finish === 'string') str('gen_ai.response.finish_reasons', finish);
    out.push({ key: 'llmscope.streaming', value: { boolValue: s.streaming } });
    out.push({ key: 'llmscope.tokens_estimated', value: { boolValue: s.tokensEstimated } });
  }
  int('llmscope.ttft_ms', s.ttftMs);
  if (s.costUsd != null) out.push({ key: 'llmscope.cost_usd', value: { doubleValue: s.costUsd } });
  if (s.tags.length) str('llmscope.tags', s.tags.join(','));
  if (s.prompt != null) str('llmscope.input', JSON.stringify(s.prompt));
  if (s.response != null) str('llmscope.output', JSON.stringify(s.response));
  if (Object.keys(s.metadata).length) str('llmscope.metadata', JSON.stringify(s.metadata));
  return out;
}

export function toOtlp(traces: Iterable<TraceDetail>): OtlpDocument {
  const spans: OtlpSpan[] = [];
  for (const { trace, spans: ss } of traces) {
    const traceId = otelId(trace.id, 32);
    for (const s of ss) {
      const span: OtlpSpan = {
        traceId,
        spanId: otelId(s.id, 16),
        name: s.name,
        kind: s.kind === 'llm' ? 3 : 1, // CLIENT : INTERNAL
        startTimeUnixNano: nanos(s.startTime),
        endTimeUnixNano: nanos(s.endTime ?? s.startTime),
        attributes: attrs(s),
        status: s.status === 'error' ? { code: 2, message: s.errorMessage ?? 'error' } : { code: 1 },
      };
      if (s.parentId) span.parentSpanId = otelId(s.parentId, 16);
      else span.attributes.push({ key: 'llmscope.trace.name', value: { stringValue: trace.name } }, { key: 'llmscope.trace.source', value: { stringValue: trace.source } });
      spans.push(span);
    }
  }
  return {
    resourceSpans: [{
      resource: { attributes: [{ key: 'service.name', value: { stringValue: 'llmscope' } }, { key: 'telemetry.sdk.name', value: { stringValue: 'llmscope' } }] },
      scopeSpans: [{ scope: { name: 'llmscope', version: VERSION }, spans }],
    }],
  };
}
