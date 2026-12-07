import { describe, it, expect } from 'vitest';
import { buildServer } from '../src/server.js';
import { toOtlp, otelId } from '../src/otel.js';
import { llmSpan, TEST_PRICING, makeStore } from './helpers.js';

function seeded() {
  const store = makeStore();
  const root = llmSpan({ id: 'aaaaaaaaaaaaaaaa', name: 'agent', kind: 'agent', model: null, startTime: 1000, endTime: 3000 });
  const llm = llmSpan({ id: 'bbbbbbbbbbbbbbbb', parentId: root.id, startTime: 1500, endTime: 2500, ttftMs: 120 });
  const bad = llmSpan({ id: 'not-hex-id', parentId: root.id, startTime: 2600, endTime: 2900, status: 'error', errorMessage: 'boom' });
  store.recordTrace({ id: '0123456789abcdef0123456789abcdef', name: 'agent', source: 'sdk', tags: ['x'], spans: [root, llm, bad] });
  return store;
}

describe('OTLP export', () => {
  it('maps traces to OTLP/JSON resourceSpans with GenAI attributes', () => {
    const doc = toOtlp([...seeded().iterateTraces()]);
    const scope = doc.resourceSpans[0]!.scopeSpans[0]!;
    expect(doc.resourceSpans[0]!.resource.attributes).toContainEqual({ key: 'service.name', value: { stringValue: 'llmscope' } });
    expect(scope.spans).toHaveLength(3);
    const llm = scope.spans.find((s) => s.spanId === 'bbbbbbbbbbbbbbbb')!;
    expect(llm.traceId).toBe('0123456789abcdef0123456789abcdef');
    expect(llm.parentSpanId).toBe('aaaaaaaaaaaaaaaa');
    expect(llm.kind).toBe(3);
    expect(llm.startTimeUnixNano).toBe('1500000000');
    expect(llm.endTimeUnixNano).toBe('2500000000');
    expect(llm.status).toEqual({ code: 1 });
    const attr = Object.fromEntries(llm.attributes.map((a) => [a.key, a.value]));
    expect(attr['gen_ai.request.model']).toEqual({ stringValue: 'gpt-4o' });
    expect(attr['gen_ai.system']).toEqual({ stringValue: 'openai' });
    expect(attr['gen_ai.usage.input_tokens']).toEqual({ intValue: '1000' });
    expect(attr['llmscope.ttft_ms']).toEqual({ intValue: '120' });
    expect(attr['llmscope.cost_usd']).toHaveProperty('doubleValue');

    const bad = scope.spans.find((s) => s.name === 'chat.completions' && s.status.code === 2)!;
    expect(bad.status).toEqual({ code: 2, message: 'boom' });
    expect(bad.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(bad.spanId).toBe(otelId('not-hex-id', 16));
  });

  it('derives stable hex ids from non-hex ids', () => {
    expect(otelId('abc', 32)).toMatch(/^[0-9a-f]{32}$/);
    expect(otelId('abc', 32)).toBe(otelId('abc', 32));
    expect(otelId('0123456789ABCDEF', 16)).toBe('0123456789abcdef');
  });
});

describe('GET /api/export', () => {
  it('downloads JSON and OTLP as attachments', async () => {
    const { app, store } = await buildServer({ dbPath: ':memory:', pricing: TEST_PRICING, staticDir: null });
    store.recordTrace({ id: 't1', name: 'n', source: 'proxy', spans: [llmSpan()] });
    const j = await app.inject({ url: '/api/export?format=json' });
    expect(j.statusCode).toBe(200);
    expect(j.headers['content-disposition']).toMatch(/attachment; filename="llmscope-export-.*\.json"/);
    const body = j.json() as { version: string; traces: { trace: { id: string }; spans: unknown[] }[] };
    expect(body.traces[0]?.trace.id).toBe('t1');
    expect(body.traces[0]?.spans).toHaveLength(1);

    const o = await app.inject({ url: '/api/export?format=otlp' });
    expect(o.headers['content-disposition']).toMatch(/otlp/);
    expect((o.json() as { resourceSpans: unknown[] }).resourceSpans).toHaveLength(1);
    expect((await app.inject({ url: '/api/export?format=csv' })).statusCode).toBe(400);
    await app.close();
  });
});
