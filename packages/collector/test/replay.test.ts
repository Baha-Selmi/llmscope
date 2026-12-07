import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import type { Store } from '../src/store.js';
import type { ReplayResponse } from '../src/types.js';
import { startMockUpstream, type MockUpstream } from './mock-upstream.js';
import { llmSpan, TEST_PRICING } from './helpers.js';

let upstream: MockUpstream;
let app: FastifyInstance;
let store: Store;

beforeAll(async () => {
  upstream = await startMockUpstream();
  ({ app, store } = await buildServer({
    dbPath: ':memory:', pricing: TEST_PRICING, staticDir: null, mockSpeed: 0,
    upstream: { defaultProvider: 'openai', openai: { baseUrl: `${upstream.url}/v1`, apiKey: 'sk-test-upstream-key-000000' }, anthropic: { baseUrl: upstream.url }, mock: true },
  }));
  store.recordTrace({
    id: 'orig', name: 'support', source: 'proxy',
    spans: [llmSpan({ id: 'orig-llm', model: 'gpt-4o', prompt: { messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hi' }], params: { temperature: 0.3, max_tokens: 64 } } })],
  });
  store.recordTrace({ id: 'anth', name: 'x', source: 'sdk', spans: [llmSpan({ id: 'anth-llm', model: 'claude-sonnet-4', prompt: { system: 'Be French.', messages: [{ role: 'user', content: 'Hello' }], params: { max_tokens: 50 } } })] });
  store.recordTrace({ id: 'tool', name: 'x', source: 'sdk', spans: [llmSpan({ id: 'tool-span', kind: 'tool', model: null })] });
});
afterAll(async () => {
  await app.close();
  await upstream.close();
});

const replay = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/replay', payload });

describe('POST /api/replay', () => {
  it('replays a stored prompt against another model and records it as a new trace', async () => {
    upstream.received.length = 0;
    const r = await replay({ spanId: 'orig-llm', model: 'gpt-4o-mini', provider: 'openai' });
    expect(r.statusCode).toBe(200);
    const body = r.json() as ReplayResponse;
    expect(body.original.id).toBe('orig-llm');
    expect(body.replay).toMatchObject({ model: 'gpt-4o-mini', provider: 'openai', status: 'ok', text: 'Hello from the mock upstream.', inputTokens: 11, outputTokens: 6, tokensEstimated: false });
    expect(body.replay.costUsd).toBeCloseTo((11 * 0.15 + 6 * 0.6) / 1e6, 12);

    const sent = upstream.received[0]!;
    expect(sent.body).toMatchObject({ model: 'gpt-4o-mini', temperature: 0.3, max_tokens: 64, messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hi' }] });
    expect(sent.body.stream).toBe(false);
    expect(sent.headers.authorization).toBe('Bearer sk-test-upstream-key-000000');

    const t = store.getTrace(body.replay.traceId)!;
    expect(t.trace).toMatchObject({ source: 'replay', tags: ['replay'], model: 'gpt-4o-mini' });
    expect(t.trace.metadata).toMatchObject({ replayOf: { traceId: 'orig', spanId: 'orig-llm', model: 'gpt-4o' } });
  });

  it('converts anthropic-shaped stored prompts and can route to the anthropic adapter', async () => {
    upstream.received.length = 0;
    const body = (await replay({ spanId: 'anth-llm', model: 'claude-sonnet-4' })).json() as ReplayResponse;
    expect(body.replay.provider).toBe('anthropic');
    expect(upstream.received[0]?.body).toMatchObject({ system: 'Be French.', messages: [{ role: 'user', content: 'Hello' }], max_tokens: 50 });
  });

  it('works offline with the built-in mock provider', async () => {
    const body = (await replay({ spanId: 'orig-llm', model: 'gpt-4.1-nano', provider: 'mock' })).json() as ReplayResponse;
    expect(body.replay.status).toBe('ok');
    expect(body.replay.text).toContain('gpt-4.1-nano');
  });

  it('reports upstream failures as an errored replay, not a 5xx', async () => {
    const r = await replay({ spanId: 'orig-llm', model: 'fail-model', provider: 'openai' });
    expect(r.statusCode).toBe(200);
    expect((r.json() as ReplayResponse).replay).toMatchObject({ status: 'error', text: null });
    expect((r.json() as ReplayResponse).replay.errorMessage).toContain('Rate limit');
  });

  it('validates input', async () => {
    expect((await replay({ spanId: 'nope', model: 'x' })).statusCode).toBe(404);
    expect((await replay({ spanId: 'tool-span', model: 'x' })).statusCode).toBe(400);
    expect((await replay({ spanId: 'orig-llm' })).statusCode).toBe(400);
    expect((await replay({ spanId: 'orig-llm', model: 'x', provider: 'bogus' })).statusCode).toBe(400);
  });
});
