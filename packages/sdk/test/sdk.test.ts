import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { configure, trace, span, wrap, flush, currentSpan, type IngestPayload } from '../src/index.js';

let server: Server;
let received: IngestPayload[] = [];
let endpoint = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      if (req.url === '/api/ingest') received.push(JSON.parse(body) as IngestPayload);
      res.writeHead(202, { 'content-type': 'application/json' }).end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  received = [];
  configure({ endpoint, enabled: true, onError: undefined });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------- fake provider clients (structural, no SDK dependency) ----------------
function fakeOpenAI() {
  return {
    apiKey: 'sk-test',
    models: { list: async () => ['gpt-4o'] },
    chat: {
      completions: {
        calls: [] as Record<string, unknown>[],
        async create(params: Record<string, unknown>) {
          this.calls.push(params);
          if (params.model === 'boom') throw new Error('429 rate limited');
          if (!params.stream) {
            await sleep(5);
            return { id: 'x', model: params.model, choices: [{ index: 0, message: { role: 'assistant', content: 'Paris.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 2 } };
          }
          const includeUsage = (params.stream_options as { include_usage?: boolean } | undefined)?.include_usage;
          return {
            controller: { abort() {} },
            async *[Symbol.asyncIterator]() {
              await sleep(20);
              for (const w of ['Par', 'is', '.']) {
                yield { choices: [{ index: 0, delta: { content: w }, finish_reason: null }] };
                await sleep(5);
              }
              yield { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
              if (includeUsage) yield { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } };
            },
          };
        },
      },
    },
  };
}

function fakeAnthropic() {
  return {
    messages: {
      async create(params: Record<string, unknown>) {
        if (!params.stream) {
          return { id: 'm', model: params.model, content: [{ type: 'text', text: 'Bonjour' }], stop_reason: 'end_turn', usage: { input_tokens: 9, output_tokens: 4 } };
        }
        return {
          async *[Symbol.asyncIterator]() {
            yield { type: 'message_start', message: { usage: { input_tokens: 9, output_tokens: 1 } } };
            await sleep(10);
            yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Bon' } };
            yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'jour' } };
            yield { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } };
            yield { type: 'message_stop' };
          },
        };
      },
    },
  };
}

describe('trace() and span()', () => {
  it('records nested spans with parent ids and timing', async () => {
    const result = await trace('agent-run', async () => {
      await span('retrieve', async (s) => {
        await sleep(5);
        s.setOutput({ docs: 3 });
      }, { kind: 'retrieval', input: { query: 'refund policy' } });
      return span('plan', async () => span('tool:calculator', async () => 42, { kind: 'tool' }), { kind: 'chain' });
    }, { tags: ['test'], metadata: { user: 'u1' } });
    expect(result).toBe(42);
    await flush();

    expect(received).toHaveLength(1);
    const p = received[0]!;
    expect(p.trace).toMatchObject({ name: 'agent-run', tags: ['test'], metadata: { user: 'u1' } });
    const byName = Object.fromEntries(p.spans.map((s) => [s.name, s]));
    const root = byName['agent-run']!;
    expect(root.parentId).toBeNull();
    expect(byName.retrieve?.parentId).toBe(root.id);
    expect(byName.retrieve?.kind).toBe('retrieval');
    expect(byName.retrieve?.prompt).toEqual({ query: 'refund policy' });
    expect(byName.retrieve?.response).toEqual({ docs: 3 });
    expect(byName['tool:calculator']?.parentId).toBe(byName.plan?.id);
    expect(byName['tool:calculator']?.response).toBe(42);
    for (const s of p.spans) expect(s.endTime).toBeGreaterThanOrEqual(s.startTime);
  });

  it('marks failing spans as errors and rethrows', async () => {
    await expect(
      trace('failing', async () => {
        await span('step', async () => {
          throw new Error('tool exploded');
        });
      }),
    ).rejects.toThrow('tool exploded');
    await flush();
    const spans = received[0]!.spans;
    expect(spans.find((s) => s.name === 'step')).toMatchObject({ status: 'error', errorMessage: 'tool exploded' });
    expect(spans.find((s) => s.name === 'failing')).toMatchObject({ status: 'error' });
  });

  it('keeps concurrent traces isolated', async () => {
    await Promise.all(
      ['a', 'b'].map((n) => trace(n, async () => {
        await sleep(n === 'a' ? 10 : 1);
        await span(`${n}-child`, async () => sleep(5));
      })),
    );
    await flush();
    expect(received).toHaveLength(2);
    for (const p of received) {
      expect(p.spans.map((s) => s.name).sort()).toEqual([p.trace.name, `${p.trace.name}-child`].sort());
    }
  });

  it('exposes the current span for annotations', async () => {
    await trace('t', async () => {
      currentSpan()?.setMetadata({ step: 1 });
    });
    await flush();
    expect(received[0]!.spans[0]?.metadata).toEqual({ step: 1 });
  });

  it('never throws when the collector is unreachable', async () => {
    const errors: unknown[] = [];
    configure({ endpoint: 'http://127.0.0.1:1', onError: (e) => errors.push(e) });
    await expect(trace('offline', async () => 'still works')).resolves.toBe('still works');
    await flush();
    expect(errors.length).toBe(1);
  });

  it('sends nothing when disabled', async () => {
    configure({ enabled: false });
    await trace('off', async () => 1);
    await flush();
    expect(received).toHaveLength(0);
  });
});

describe('wrap(openai)', () => {
  it('records non-streaming calls inside a trace', async () => {
    const client = wrap(fakeOpenAI());
    await trace('qa', async () => {
      const r = (await client.chat.completions.create({ model: 'gpt-4o', messages: [{ role: 'user', content: 'Capital of France?' }], temperature: 0 })) as { choices: { message: { content: string } }[] };
      expect(r.choices[0]?.message.content).toBe('Paris.');
    });
    await flush();
    const llm = received[0]!.spans.find((s) => s.kind === 'llm')!;
    expect(llm).toMatchObject({
      model: 'gpt-4o', provider: 'openai', inputTokens: 12, outputTokens: 2, streaming: false, status: 'ok',
      prompt: { messages: [{ role: 'user', content: 'Capital of France?' }], params: { temperature: 0 } },
      response: { text: 'Paris.', finishReason: 'stop' },
    });
    expect(llm.parentId).toBe(received[0]!.spans.find((s) => s.name === 'qa')!.id);
  });

  it('records a standalone trace when called outside trace()', async () => {
    const client = wrap(fakeOpenAI());
    await client.chat.completions.create({ model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'hi' }] });
    await flush();
    expect(received).toHaveLength(1);
    expect(received[0]!.spans).toHaveLength(1);
    expect(received[0]!.trace.name).toBe('openai.chat.completions');
  });

  it('wraps streams: yields every chunk, measures TTFT and captures usage', async () => {
    const raw = fakeOpenAI();
    const client = wrap(raw);
    const stream = await client.chat.completions.create({ model: 'gpt-4o', stream: true, messages: [{ role: 'user', content: 'Capital?' }] });
    let text = '';
    let chunks = 0;
    for await (const c of stream as AsyncIterable<{ choices: { delta?: { content?: string } }[] }>) {
      chunks++;
      text += c.choices[0]?.delta?.content ?? '';
    }
    expect(text).toBe('Paris.');
    expect(chunks).toBe(4); // the usage chunk we requested is hidden from the caller
    expect(raw.chat.completions.calls[0]?.stream_options).toEqual({ include_usage: true });
    await flush();
    const s = received[0]!.spans[0]!;
    expect(s).toMatchObject({ streaming: true, inputTokens: 12, outputTokens: 3, response: { text: 'Paris.', finishReason: 'stop' } });
    expect(s.ttftMs).toBeGreaterThanOrEqual(15);
  });

  it('records errors and rethrows them', async () => {
    const client = wrap(fakeOpenAI());
    await expect(client.chat.completions.create({ model: 'boom', messages: [] })).rejects.toThrow('429');
    await flush();
    expect(received[0]!.spans[0]).toMatchObject({ status: 'error', errorMessage: '429 rate limited' });
  });

  it('leaves the rest of the client untouched', async () => {
    const client = wrap(fakeOpenAI());
    expect(client.apiKey).toBe('sk-test');
    expect(await client.models.list()).toEqual(['gpt-4o']);
  });
});

describe('wrap(anthropic)', () => {
  it('records non-streaming messages.create', async () => {
    const client = wrap(fakeAnthropic());
    await client.messages.create({ model: 'claude-sonnet-4', system: 'Be French.', max_tokens: 50, messages: [{ role: 'user', content: 'Hello' }] });
    await flush();
    expect(received[0]!.spans[0]).toMatchObject({
      provider: 'anthropic', model: 'claude-sonnet-4', inputTokens: 9, outputTokens: 4,
      prompt: { system: 'Be French.', messages: [{ role: 'user', content: 'Hello' }], params: { max_tokens: 50 } },
      response: { text: 'Bonjour', finishReason: 'end_turn' },
    });
  });

  it('records streaming messages.create', async () => {
    const client = wrap(fakeAnthropic());
    const stream = await client.messages.create({ model: 'claude-sonnet-4', stream: true, max_tokens: 50, messages: [{ role: 'user', content: 'Hello' }] });
    const types: string[] = [];
    for await (const ev of stream as AsyncIterable<{ type: string }>) types.push(ev.type);
    expect(types).toContain('message_stop');
    await flush();
    expect(received[0]!.spans[0]).toMatchObject({ streaming: true, inputTokens: 9, outputTokens: 4, response: { text: 'Bonjour' } });
    expect(received[0]!.spans[0]!.ttftMs).not.toBeNull();
  });
});
