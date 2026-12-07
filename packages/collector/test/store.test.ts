import { describe, it, expect } from 'vitest';
import { openDatabase, migrate, MIGRATIONS } from '../src/db.js';
import { makeStore, llmSpan } from './helpers.js';
import type { TraceSummary } from '../src/types.js';

describe('migrations', () => {
  it('applies all migrations once and is idempotent', () => {
    const db = openDatabase(':memory:');
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    expect(migrate(db)).toBe(0);
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as { name: string }[];
    expect(tables.map((t) => t.name)).toEqual(expect.arrayContaining(['traces', 'spans', 'settings']));
  });
});

describe('Store.recordTrace', () => {
  it('stores a trace with aggregates computed from spans', () => {
    const store = makeStore();
    const root = llmSpan({ name: 'agent', kind: 'agent', model: null, inputTokens: null, outputTokens: null, startTime: 1000, endTime: 5000, prompt: { q: 1 }, response: { a: 1 } });
    const child1 = llmSpan({ parentId: root.id, startTime: 1100, endTime: 2000, inputTokens: 1_000_000, outputTokens: 0 });
    const child2 = llmSpan({ parentId: root.id, model: 'gpt-4o-mini', startTime: 2100, endTime: 4000, inputTokens: 0, outputTokens: 1_000_000, status: 'error', errorMessage: 'rate limited' });
    const t = store.recordTrace({ id: 't1', name: 'agent run', source: 'sdk', tags: ['agent'], spans: [root, child1, child2] });

    expect(t.spanCount).toBe(3);
    expect(t.latencyMs).toBe(4000);
    expect(t.inputTokens).toBe(1_000_000);
    expect(t.outputTokens).toBe(1_000_000);
    expect(t.costUsd).toBeCloseTo(2.5 + 0.6, 10);
    expect(t.status).toBe('error');
    expect(t.errorMessage).toBe('rate limited');
    expect(t.model).toBe('gpt-4o');
    expect(t.tags).toEqual(['agent']);

    const detail = store.getTrace('t1');
    expect(detail?.spans).toHaveLength(3);
    expect(detail?.spans.find((s) => s.id === child1.id)?.parentId).toBe(root.id);
    expect(detail?.spans.find((s) => s.id === child2.id)?.costUsd).toBeCloseTo(0.6, 10);
  });

  it('prefers provider usage and estimates only when missing, flagging it', () => {
    const store = makeStore();
    store.recordTrace({ id: 'p', name: 'x', source: 'proxy', spans: [llmSpan({ inputTokens: 7, outputTokens: 3 })] });
    const p = store.getTrace('p');
    expect(p?.trace.tokensEstimated).toBe(false);
    expect(p?.spans[0]?.inputTokens).toBe(7);

    store.recordTrace({
      id: 'e', name: 'x', source: 'proxy',
      spans: [llmSpan({ inputTokens: null, outputTokens: undefined, prompt: { messages: [{ role: 'user', content: 'a'.repeat(400) }], params: {} }, response: { text: 'b'.repeat(80) } })],
    });
    const e = store.getTrace('e');
    expect(e?.trace.tokensEstimated).toBe(true);
    expect(e?.spans[0]?.tokensEstimated).toBe(true);
    expect(e?.spans[0]?.inputTokens).toBe(100);
    expect(e?.spans[0]?.outputTokens).toBe(20);
  });

  it('yields null cost for unknown models without throwing', () => {
    const store = makeStore();
    const t = store.recordTrace({ id: 'u', name: 'x', source: 'proxy', spans: [llmSpan({ model: 'mystery-9000' })] });
    expect(t.costUsd).toBeNull();
    expect(store.getTrace('u')?.spans[0]?.costUsd).toBeNull();
  });

  it('redacts prompts, responses, metadata and errors before storage', () => {
    const store = makeStore();
    store.recordTrace({
      id: 'r', name: 'x', source: 'proxy', metadata: { user: 'ceo@bigcorp.com' },
      spans: [llmSpan({
        status: 'error',
        errorMessage: 'bad key sk-abcdefghijklmnopqrstuvwxyz',
        prompt: { messages: [{ role: 'user', content: 'email ceo@bigcorp.com with key sk-abcdefghijklmnopqrstuvwxyz' }], params: {} },
        response: { text: 'Sent with Bearer abcdefghijklmnopqrstuvwxyz' },
      })],
    });
    const raw = JSON.stringify(store.getTrace('r'));
    expect(raw).not.toContain('ceo@bigcorp.com');
    expect(raw).not.toContain('sk-abcdefghijklmnopqrstuvwxyz');
    expect(raw).not.toContain('abcdefghijklmnopqrstuvwxyz');
    expect(raw).toContain('[REDACTED_EMAIL]');
  });

  it('can turn redaction off via settings', () => {
    const store = makeStore();
    store.updateSettings({ redaction: { apiKeys: true, emails: false, bearerTokens: true } });
    store.recordTrace({ id: 'r2', name: 'x', source: 'proxy', spans: [llmSpan({ response: { text: 'a@b.io' } })] });
    expect(JSON.stringify(store.getTrace('r2'))).toContain('a@b.io');
  });

  it('emits a trace event', () => {
    const store = makeStore();
    const seen: TraceSummary[] = [];
    store.events.on('trace', (t: TraceSummary) => seen.push(t));
    store.recordTrace({ id: 'ev', name: 'x', source: 'proxy', spans: [llmSpan()] });
    expect(seen.map((t) => t.id)).toEqual(['ev']);
  });
});

describe('Store.listTraces', () => {
  function seeded() {
    const store = makeStore();
    store.recordTrace({ id: 'a', name: 'summarize', source: 'proxy', tags: ['prod'], spans: [llmSpan({ startTime: 1000, endTime: 1500, response: { text: 'the quick brown fox' } })] });
    store.recordTrace({ id: 'b', name: 'classify', source: 'proxy', tags: ['dev'], spans: [llmSpan({ model: 'gpt-4o-mini', startTime: 2000, endTime: 6000, status: 'error', errorMessage: 'boom' })] });
    store.recordTrace({ id: 'c', name: 'chat', source: 'sdk', tags: ['prod', 'beta'], spans: [llmSpan({ model: 'claude-sonnet-4', provider: 'anthropic', startTime: 3000, endTime: 3200 })] });
    return store;
  }

  it('orders newest first and reports total', () => {
    const r = seeded().listTraces({});
    expect(r.items.map((t) => t.id)).toEqual(['c', 'b', 'a']);
    expect(r.total).toBe(3);
  });

  it('filters by model, status, tag, latency, cost and search text', () => {
    const s = seeded();
    expect(s.listTraces({ model: 'gpt-4o-mini' }).items.map((t) => t.id)).toEqual(['b']);
    expect(s.listTraces({ status: 'error' }).items.map((t) => t.id)).toEqual(['b']);
    expect(s.listTraces({ tag: 'prod' }).items.map((t) => t.id)).toEqual(['c', 'a']);
    expect(s.listTraces({ minLatency: 1000 }).items.map((t) => t.id)).toEqual(['b']);
    expect(s.listTraces({ maxLatency: 300 }).items.map((t) => t.id)).toEqual(['c']);
    expect(s.listTraces({ minCost: 0.005 }).items.map((t) => t.id)).toEqual(['c', 'a']);
    expect(s.listTraces({ maxCost: 0.001 }).items.map((t) => t.id)).toEqual(['b']);
    expect(s.listTraces({ q: 'brown fox' }).items.map((t) => t.id)).toEqual(['a']);
    expect(s.listTraces({ q: 'classify' }).items.map((t) => t.id)).toEqual(['b']);
    expect(s.listTraces({ q: "it's 100% _weird_" }).items).toEqual([]);
  });

  it('paginates', () => {
    const r = seeded().listTraces({ limit: 1, offset: 1 });
    expect(r.items.map((t) => t.id)).toEqual(['b']);
    expect(r.total).toBe(3);
  });

  it('builds facets', () => {
    const f = seeded().facets();
    expect(f.models).toEqual(['claude-sonnet-4', 'gpt-4o', 'gpt-4o-mini']);
    expect(f.tags).toEqual(['beta', 'dev', 'prod']);
    expect(f.providers).toEqual(['anthropic', 'openai']);
  });
});

describe('Store.stats', () => {
  it('computes KPIs over llm spans', () => {
    const store = makeStore();
    const now = Date.UTC(2026, 0, 10, 12);
    const lat = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
    lat.forEach((l, i) => {
      store.recordTrace({
        id: `s${i}`, name: 'x', source: 'proxy',
        spans: [llmSpan({ model: i % 2 ? 'gpt-4o' : 'gpt-4o-mini', startTime: now - 3600_000 * i, endTime: now - 3600_000 * i + l, status: i === 0 ? 'error' : 'ok' })],
      });
    });
    const s = store.stats('24h', now);
    expect(s.totalCalls).toBe(10);
    expect(s.totalTraces).toBe(10);
    expect(s.errorRate).toBeCloseTo(0.1);
    expect(s.p50LatencyMs).toBe(500);
    expect(s.p95LatencyMs).toBe(1000);
    expect(s.bucket).toBe('hour');
    expect(s.costOverTime.reduce((a, b) => a + b.calls, 0)).toBe(10);
    expect(s.callsPerModel.map((m) => m.model).sort()).toEqual(['gpt-4o', 'gpt-4o-mini']);
    expect(s.totalCostUsd).toBeGreaterThan(0);

    const old = store.stats('24h', now + 48 * 3600_000);
    expect(old.totalCalls).toBe(0);
    expect(old.p50LatencyMs).toBeNull();
  });
});

describe('settings, pricing and retention', () => {
  it('has privacy-first defaults', () => {
    expect(makeStore().getSettings()).toEqual({ redaction: { apiKeys: true, emails: true, bearerTokens: true }, retentionDays: null });
  });

  it('recomputes costs when pricing changes', () => {
    const store = makeStore();
    store.recordTrace({ id: 'x', name: 'x', source: 'proxy', spans: [llmSpan({ model: 'new-model', inputTokens: 1_000_000, outputTokens: 0 })] });
    expect(store.getTrace('x')?.trace.costUsd).toBeNull();
    store.setPricing({ models: { 'new-model': { input: 4, output: 8 } } });
    expect(store.getTrace('x')?.trace.costUsd).toBeCloseTo(4, 10);
    expect(store.getTrace('x')?.spans[0]?.costUsd).toBeCloseTo(4, 10);
    expect(store.getPricing().models['new-model']).toEqual({ input: 4, output: 8 });
  });

  it('prunes traces older than the retention window', () => {
    const store = makeStore();
    const now = 10 * 86_400_000;
    store.recordTrace({ id: 'old', name: 'x', source: 'proxy', spans: [llmSpan({ startTime: now - 5 * 86_400_000, endTime: now - 5 * 86_400_000 + 1 })] });
    store.recordTrace({ id: 'new', name: 'x', source: 'proxy', spans: [llmSpan({ startTime: now - 1000, endTime: now })] });
    expect(store.prune(3, now)).toBe(1);
    expect(store.getTrace('old')).toBeNull();
    expect(store.getTrace('new')).not.toBeNull();
    expect(store.getTrace('new')?.spans).toHaveLength(1);
  });

  it('clears everything', () => {
    const store = makeStore();
    store.recordTrace({ id: 'z', name: 'x', source: 'proxy', spans: [llmSpan()] });
    store.clear();
    expect(store.listTraces({}).total).toBe(0);
  });
});

describe('Store.stats unknown prices', () => {
  it('reports null per-model cost when no call has a known price', () => {
    const store = makeStore();
    store.recordTrace({ id: 'u1', name: 'x', source: 'proxy', spans: [llmSpan({ model: 'mystery', startTime: 1000, endTime: 2000 })] });
    const s = store.stats('all', 10_000);
    expect(s.callsPerModel).toEqual([{ model: 'mystery', calls: 1, cost: null, errors: 0 }]);
    expect(s.totalCostUsd).toBe(0);
  });
});
