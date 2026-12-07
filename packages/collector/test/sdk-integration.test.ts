// End-to-end: the real SDK shipping traces into a real collector over HTTP.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { configure, trace, span, wrap, flush } from '@llmscope/sdk';
import { buildServer } from '../src/server.js';
import type { Store } from '../src/store.js';
import { TEST_PRICING } from './helpers.js';

let app: FastifyInstance;
let store: Store;

beforeAll(async () => {
  ({ app, store } = await buildServer({ dbPath: ':memory:', pricing: TEST_PRICING, staticDir: null }));
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address();
  if (!addr || typeof addr === 'string') throw new Error('no address');
  configure({ endpoint: `http://127.0.0.1:${addr.port}`, enabled: true });
});
afterAll(async () => {
  await app.close();
});

describe('SDK -> collector', () => {
  it('stores a nested agent trace with an LLM call, costs and redaction applied', async () => {
    const fakeOpenAI = {
      chat: {
        completions: {
          create: async (p: Record<string, unknown>) => ({
            model: p.model,
            choices: [{ index: 0, message: { role: 'assistant', content: 'Contact support@acme.io' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 1000, completion_tokens: 100 },
          }),
        },
      },
    };
    const client = wrap(fakeOpenAI);
    await trace('support-agent', async () => {
      await span('lookup-order', async () => ({ order: 'A-1' }), { kind: 'tool' });
      await client.chat.completions.create({ model: 'gpt-4o', messages: [{ role: 'user', content: 'Where is my order?' }] });
    }, { tags: ['integration'] });
    await flush();

    const t = store.listTraces({ tag: 'integration' }).items[0];
    expect(t).toBeDefined();
    expect(t).toMatchObject({ name: 'support-agent', source: 'sdk', spanCount: 3, model: 'gpt-4o', inputTokens: 1000, outputTokens: 100 });
    expect(t!.costUsd).toBeCloseTo((1000 * 2.5 + 100 * 10) / 1e6, 12);
    const detail = store.getTrace(t!.id)!;
    const root = detail.spans.find((s) => s.parentId === null)!;
    expect(detail.spans.filter((s) => s.parentId === root.id)).toHaveLength(2);
    expect(JSON.stringify(detail)).not.toContain('support@acme.io');
  });
});
