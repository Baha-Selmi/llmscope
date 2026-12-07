import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import type { Store } from '../src/store.js';
import type { IngestPayload, Stats, TraceDetail, TraceListResponse, Settings, PricingTable, Facets } from '../src/types.js';
import { TEST_PRICING } from './helpers.js';

let app: FastifyInstance;
let store: Store;

beforeEach(async () => {
  ({ app, store } = await buildServer({ dbPath: ':memory:', pricing: TEST_PRICING, staticDir: null }));
});
afterEach(async () => {
  await app.close();
});

const payload = (id = 'trace-1'): IngestPayload => ({
  trace: { id, name: 'support-agent', tags: ['sdk'], metadata: { userId: 'u_1' } },
  spans: [
    { id: `${id}-root`, name: 'support-agent', kind: 'agent', startTime: 1000, endTime: 4000 },
    { id: `${id}-tool`, parentId: `${id}-root`, name: 'search_docs', kind: 'tool', startTime: 1100, endTime: 1400, prompt: { query: 'refund' }, response: { hits: 3 } },
    {
      id: `${id}-llm`, parentId: `${id}-root`, name: 'chat', kind: 'llm', model: 'gpt-4o', provider: 'openai',
      startTime: 1500, endTime: 3900, ttftMs: 200, inputTokens: 100, outputTokens: 50, streaming: true,
      prompt: { messages: [{ role: 'user', content: 'refund?' }], params: {} }, response: { text: 'Sure.' },
    },
  ],
});

describe('REST API', () => {
  it('reports health', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/health' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, demo: false });
  });

  it('ingests SDK payloads and serves them back', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/ingest', payload: payload() });
    expect(r.statusCode).toBe(202);
    const list = (await app.inject({ method: 'GET', url: '/api/traces' })).json() as TraceListResponse;
    expect(list.total).toBe(1);
    expect(list.items[0]).toMatchObject({ id: 'trace-1', name: 'support-agent', source: 'sdk', spanCount: 3, model: 'gpt-4o', ttftMs: 200 });
    const detail = (await app.inject({ method: 'GET', url: '/api/traces/trace-1' })).json() as TraceDetail;
    expect(detail.spans).toHaveLength(3);
    expect(detail.trace.costUsd).toBeCloseTo((100 * 2.5 + 50 * 10) / 1e6, 12);
  });

  it('rejects malformed ingest payloads with 400', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/ingest', payload: { trace: { id: 1 }, spans: 'nope' } });
    expect(r.statusCode).toBe(400);
    const r2 = await app.inject({ method: 'POST', url: '/api/ingest', payload: { trace: { id: 'x', name: 'y' }, spans: [{ id: 's', name: 'n', startTime: 'yesterday' }] } });
    expect(r2.statusCode).toBe(400);
  });

  it('returns 404 for unknown traces', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/traces/nope' })).statusCode).toBe(404);
  });

  it('supports list filters via query string', async () => {
    await app.inject({ method: 'POST', url: '/api/ingest', payload: payload('a') });
    await app.inject({ method: 'POST', url: '/api/ingest', payload: payload('b') });
    const r = (await app.inject({ method: 'GET', url: '/api/traces?model=gpt-4o&status=ok&tag=sdk&minLatency=100&limit=1' })).json() as TraceListResponse;
    expect(r.total).toBe(2);
    expect(r.items).toHaveLength(1);
    expect((await app.inject({ method: 'GET', url: '/api/traces?status=bogus' })).statusCode).toBe(400);
  });

  it('serves stats and facets', async () => {
    await app.inject({ method: 'POST', url: '/api/ingest', payload: payload() });
    const s = (await app.inject({ method: 'GET', url: '/api/stats?range=all' })).json() as Stats;
    expect(s.totalCalls).toBe(1);
    expect(s.range).toBe('all');
    const f = (await app.inject({ method: 'GET', url: '/api/facets' })).json() as Facets;
    expect(f.models).toEqual(['gpt-4o']);
  });

  it('reads and updates settings', async () => {
    const s = (await app.inject({ method: 'GET', url: '/api/settings' })).json() as Settings;
    expect(s.redaction.emails).toBe(true);
    const r = await app.inject({ method: 'PUT', url: '/api/settings', payload: { retentionDays: 14, redaction: { emails: false } } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ retentionDays: 14, redaction: { apiKeys: true, emails: false, bearerTokens: true } });
    expect((await app.inject({ method: 'PUT', url: '/api/settings', payload: { retentionDays: -3 } })).statusCode).toBe(400);
  });

  it('reads and updates pricing, validating input', async () => {
    const p = (await app.inject({ method: 'GET', url: '/api/pricing' })).json() as PricingTable;
    expect(p.models['gpt-4o']).toEqual({ input: 2.5, output: 10 });
    const bad = await app.inject({ method: 'PUT', url: '/api/pricing', payload: { models: { x: { input: 'free' } } } });
    expect(bad.statusCode).toBe(400);
    const ok = await app.inject({ method: 'PUT', url: '/api/pricing', payload: { models: { x: { input: 1, output: 2 } } } });
    expect(ok.statusCode).toBe(200);
    expect(store.getPricing().models).toEqual({ x: { input: 1, output: 2 } });
  });

  it('deletes all traces', async () => {
    await app.inject({ method: 'POST', url: '/api/ingest', payload: payload() });
    expect((await app.inject({ method: 'DELETE', url: '/api/traces' })).statusCode).toBe(200);
    expect(store.listTraces({}).total).toBe(0);
  });

  it('lists upstreams without leaking secrets', async () => {
    const { app: a2 } = await buildServer({ dbPath: ':memory:', staticDir: null, upstream: { defaultProvider: 'openai', openai: { baseUrl: 'http://x', apiKey: 'sk-secretsecretsecretsecret' } } });
    const r = await a2.inject({ method: 'GET', url: '/api/upstreams' });
    expect(r.body).not.toContain('sk-secret');
    expect(r.json()).toEqual(expect.arrayContaining([expect.objectContaining({ provider: 'openai', hasKey: true, isDefault: true })]));
    await a2.close();
  });
});

describe('span lookup', () => {
  it('returns a span by id or 404', async () => {
    await app.inject({ method: 'POST', url: '/api/ingest', payload: payload('sp') });
    const r = await app.inject({ method: 'GET', url: '/api/spans/sp-llm' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id: 'sp-llm', traceId: 'sp', kind: 'llm' });
    expect((await app.inject({ method: 'GET', url: '/api/spans/missing' })).statusCode).toBe(404);
  });
});

describe('static dashboard serving', () => {
  it('serves index.html for SPA routes but 404s for missing assets', async () => {
    const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'llmscope-static-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>llmscope</title>');
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)');
    const { app: a } = await buildServer({ dbPath: ':memory:', staticDir: dir });
    expect((await a.inject({ url: '/traces/abc' })).body).toContain('<title>llmscope</title>');
    expect((await a.inject({ url: '/assets/app.js' })).headers['content-type']).toMatch(/javascript/);
    expect((await a.inject({ url: '/assets/missing-123.js' })).statusCode).toBe(404);
    expect((await a.inject({ url: '/api/nope' })).statusCode).toBe(404);
    await a.close();
  });
});
