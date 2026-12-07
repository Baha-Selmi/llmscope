import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/server.js';
import type { Store } from '../src/store.js';
import type { LlmPrompt, LlmResponse } from '../src/types.js';
import { startMockUpstream, parseSse, type MockUpstream } from './mock-upstream.js';
import { TEST_PRICING } from './helpers.js';

let upstream: MockUpstream;
let app: FastifyInstance;
let store: Store;
let base: string;

beforeAll(async () => {
  upstream = await startMockUpstream();
  ({ app, store } = await buildServer({
    dbPath: ':memory:',
    pricing: TEST_PRICING,
    staticDir: null,
    upstream: {
      defaultProvider: 'openai',
      openai: { baseUrl: `${upstream.url}/v1` },
      anthropic: { baseUrl: upstream.url, apiKey: 'sk-ant-configured-key-000000000' },
      ollama: { baseUrl: `${upstream.url}/v1` },
      mock: true,
    },
  }));
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address();
  if (!addr || typeof addr === 'string') throw new Error('no address');
  base = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await app.close();
  await upstream.close();
});

beforeEach(() => {
  store.clear();
  upstream.received.length = 0;
});

const chat = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer sk-client-key-1234567890abcdef', ...headers },
    body: JSON.stringify(body),
  });

const waitForTrace = async () => {
  for (let i = 0; i < 100; i++) {
    const t = store.listTraces({}).items[0];
    if (t) return store.getTrace(t.id)!;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('no trace recorded');
};

describe('proxy: OpenAI-compatible, non-streaming', () => {
  it('passes the upstream body through and records the call', async () => {
    const res = await chat({ model: 'gpt-4o', messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hi' }], temperature: 0.2 }, { 'x-llmscope-tags': 'prod, checkout', 'x-llmscope-name': 'greeting' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { choices: { message: { content: string } }[]; usage: unknown };
    expect(body.choices[0]?.message.content).toBe('Hello from the mock upstream.');
    expect(res.headers.get('x-llmscope-trace-id')).toBeTruthy();

    // forwarded faithfully, including the client's auth header
    expect(upstream.received[0]?.path).toBe('/v1/chat/completions');
    expect(upstream.received[0]?.headers.authorization).toBe('Bearer sk-client-key-1234567890abcdef');
    expect(upstream.received[0]?.body.temperature).toBe(0.2);

    const { trace, spans } = await waitForTrace();
    expect(trace).toMatchObject({ name: 'greeting', source: 'proxy', model: 'gpt-4o', provider: 'openai', status: 'ok', inputTokens: 11, outputTokens: 6, tokensEstimated: false, tags: ['prod', 'checkout'] });
    expect(trace.costUsd).toBeCloseTo((11 * 2.5 + 6 * 10) / 1e6, 12);
    expect(trace.latencyMs).toBeGreaterThanOrEqual(0);
    const span = spans[0]!;
    expect(span.kind).toBe('llm');
    expect(span.streaming).toBe(false);
    expect((span.prompt as LlmPrompt).messages).toEqual([{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hi' }]);
    expect((span.prompt as LlmPrompt).params).toEqual({ temperature: 0.2 });
    expect(span.response as LlmResponse).toEqual({ text: 'Hello from the mock upstream.', finishReason: 'stop' });
  });

  it('forwards upstream errors with their status and records them', async () => {
    const res = await chat({ model: 'fail-model', messages: [{ role: 'user', content: 'x' }] });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: { message: 'Rate limit exceeded', type: 'rate_limit' } });
    const { trace } = await waitForTrace();
    expect(trace.status).toBe('error');
    expect(trace.errorMessage).toContain('Rate limit exceeded');
    expect(trace.costUsd).toBeNull();
  });

  it('returns 502 and records an error when the upstream is unreachable', async () => {
    const { app: a2, store: s2 } = await buildServer({ dbPath: ':memory:', staticDir: null, upstream: { defaultProvider: 'openai', openai: { baseUrl: 'http://127.0.0.1:1/v1' } } });
    const r = await a2.inject({ method: 'POST', url: '/v1/chat/completions', payload: { model: 'gpt-4o', messages: [{ role: 'user', content: 'x' }] } });
    expect(r.statusCode).toBe(502);
    expect(r.json()).toMatchObject({ error: { type: 'upstream_unreachable' } });
    expect(s2.listTraces({}).items[0]?.status).toBe('error');
    await a2.close();
  });

  it('rejects invalid requests with an OpenAI-style 400', async () => {
    const res = await chat({ model: 'gpt-4o' });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { type: 'invalid_request_error' } });
    expect(upstream.received).toHaveLength(0);
  });

  it('forwards secrets upstream untouched but stores them redacted', async () => {
    await chat({ model: 'gpt-4o', messages: [{ role: 'user', content: 'key sk-abcdefghijklmnopqrstuvwxyz1234 for ann@example.com' }] });
    expect(JSON.stringify(upstream.received[0]?.body)).toContain('sk-abcdefghijklmnopqrstuvwxyz1234');
    const stored = JSON.stringify(await waitForTrace());
    expect(stored).not.toContain('sk-abcdefghijklmnopqrstuvwxyz1234');
    expect(stored).not.toContain('ann@example.com');
  });

  it('never writes prompt or response bodies to stdout/stderr', async () => {
    const out: string[] = [];
    const spies = [
      vi.spyOn(process.stdout, 'write').mockImplementation((c: string | Uint8Array) => { out.push(String(c)); return true; }),
      vi.spyOn(process.stderr, 'write').mockImplementation((c: string | Uint8Array) => { out.push(String(c)); return true; }),
      vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { out.push(a.join(' ')); }),
      vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { out.push(a.join(' ')); }),
    ];
    try {
      await (await chat({ model: 'gpt-4o', messages: [{ role: 'user', content: 'SECRET-PROMPT-MARKER' }] })).text();
      await (await chat({ model: 'gpt-4o', stream: true, messages: [{ role: 'user', content: 'SECRET-PROMPT-MARKER' }] })).text();
      await (await chat({ model: 'fail-model', messages: [{ role: 'user', content: 'SECRET-PROMPT-MARKER' }] })).text();
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    expect(out.join('')).not.toContain('SECRET-PROMPT-MARKER');
    expect(out.join('')).not.toContain('mock upstream');
  });
});

describe('proxy: streaming (SSE)', () => {
  it('streams chunks through incrementally and measures TTFT', async () => {
    const t0 = Date.now();
    const res = await chat({ model: 'gpt-4o', stream: true, messages: [{ role: 'user', content: 'Hi' }] });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    let firstAt = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!firstAt) firstAt = Date.now() - t0;
      text += decoder.decode(value, { stream: true });
    }
    const total = Date.now() - t0;
    // first bytes arrive well before the stream completes (no buffering)
    expect(firstAt).toBeLessThan(total - 100);

    const events = parseSse(text);
    expect(events.at(-1)).toBe('[DONE]');
    const content = events.filter((e): e is Record<string, unknown> => e !== '[DONE]')
      .map((e) => ((e.choices as { delta?: { content?: string } }[])[0]?.delta?.content ?? '')).join('');
    expect(content).toBe('Hello from the mock upstream.');
    // usage chunk we injected is stripped because the client didn't ask for it
    expect(events.some((e) => e !== '[DONE]' && Array.isArray(e.choices) && (e.choices as unknown[]).length === 0)).toBe(false);
    // but the collector asked upstream for usage
    expect(upstream.received[0]?.body.stream_options).toEqual({ include_usage: true });

    const { trace, spans } = await waitForTrace();
    expect(spans[0]?.streaming).toBe(true);
    expect(trace.inputTokens).toBe(11);
    expect(trace.outputTokens).toBe(6);
    expect(trace.tokensEstimated).toBe(false);
    expect(trace.ttftMs).toBeGreaterThanOrEqual(40);
    expect(trace.ttftMs!).toBeLessThan(trace.latencyMs!);
    expect(spans[0]?.response).toEqual({ text: 'Hello from the mock upstream.', finishReason: 'stop' });
  });

  it('keeps the usage chunk when the client asked for it', async () => {
    const res = await chat({ model: 'gpt-4o', stream: true, stream_options: { include_usage: true }, messages: [{ role: 'user', content: 'Hi' }] });
    const events = parseSse(await res.text());
    expect(events.some((e) => e !== '[DONE]' && e.usage !== undefined)).toBe(true);
  });

  it('aborts the upstream and records an error when the client disconnects', async () => {
    const ac = new AbortController();
    const res = await chat({ model: 'gpt-4o', stream: true, messages: [{ role: 'user', content: 'Hi' }] }, {});
    const reader = res.body!.getReader();
    await reader.read();
    await reader.cancel();
    ac.abort();
    const { trace } = await waitForTrace();
    expect(trace.status).toBe('error');
    expect(trace.errorMessage).toMatch(/client disconnected/i);
  });
});

describe('proxy: Anthropic adapter', () => {
  it('converts requests and responses (non-streaming)', async () => {
    const res = await chat({ model: 'claude-sonnet-4-20250514', messages: [{ role: 'system', content: 'Be terse.' }, { role: 'user', content: 'Hi' }], stop: 'END' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      object: 'chat.completion',
      choices: [{ index: 0, message: { role: 'assistant', content: 'Hello from the mock upstream.' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 21, completion_tokens: 7, total_tokens: 28 },
    });
    const sent = upstream.received[0]!;
    expect(sent.path).toBe('/v1/messages');
    expect(sent.headers['x-api-key']).toBe('sk-ant-configured-key-000000000');
    expect(sent.headers['anthropic-version']).toBeTruthy();
    expect(sent.body).toMatchObject({ system: 'Be terse.', messages: [{ role: 'user', content: 'Hi' }], max_tokens: 1024, stop_sequences: ['END'] });
    const { trace } = await waitForTrace();
    expect(trace).toMatchObject({ provider: 'anthropic', inputTokens: 21, outputTokens: 7 });
    expect(trace.costUsd).toBeCloseTo((21 * 3 + 7 * 15) / 1e6, 12);
  });

  it('translates Anthropic SSE into OpenAI chunks', async () => {
    const res = await chat({ model: 'claude-sonnet-4', stream: true, stream_options: { include_usage: true }, messages: [{ role: 'user', content: 'Hi' }] });
    const events = parseSse(await res.text());
    expect(events.at(-1)).toBe('[DONE]');
    const chunks = events.filter((e): e is Record<string, unknown> => e !== '[DONE]');
    const content = chunks.map((e) => ((e.choices as { delta?: { content?: string } }[] | undefined)?.[0]?.delta?.content ?? '')).join('');
    expect(content).toBe('Hello from the mock upstream.');
    expect(chunks.every((c) => c.object === 'chat.completion.chunk')).toBe(true);
    expect(chunks.some((c) => (c.choices as { finish_reason?: string }[])[0]?.finish_reason === 'stop')).toBe(true);
    expect(chunks.at(-1)?.usage).toEqual({ prompt_tokens: 21, completion_tokens: 7, total_tokens: 28 });
    const { trace } = await waitForTrace();
    expect(trace).toMatchObject({ provider: 'anthropic', inputTokens: 21, outputTokens: 7, status: 'ok' });
    expect(trace.ttftMs).not.toBeNull();
  });

  it('honours the x-llmscope-provider override', async () => {
    await chat({ model: 'llama3.1', messages: [{ role: 'user', content: 'Hi' }] }, { 'x-llmscope-provider': 'ollama' });
    const { trace } = await waitForTrace();
    expect(trace.provider).toBe('ollama');
    expect(trace.costUsd).toBeNull(); // llama3.1 is not in the test pricing table
  });
});

describe('proxy: built-in mock provider', () => {
  it('answers offline in both modes', async () => {
    const r1 = await chat({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'Tell me a joke' }] }, { 'x-llmscope-provider': 'mock' });
    const b1 = (await r1.json()) as { choices: { message: { content: string } }[] };
    expect(b1.choices[0]?.message.content).toMatch(/joke/i);
    const r2 = await chat({ model: 'gpt-4o-mini', stream: true, messages: [{ role: 'user', content: 'Tell me a joke' }] }, { 'x-llmscope-provider': 'mock' });
    expect(parseSse(await r2.text()).at(-1)).toBe('[DONE]');
    expect(upstream.received).toHaveLength(0);
  });
});
