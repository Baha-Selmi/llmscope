// Built-in offline "upstream" that speaks the OpenAI chat completions protocol.
// Used by demo mode (so Compare/replay work without keys) and selectable with --upstream mock.
import { estimateTokens } from '../pricing.js';
import { contentToText, isObj } from './normalize.js';

const FILLERS = [
  'In short, the most reliable approach is to break the problem into small, verifiable steps and validate each one before moving on.',
  'The key trade-off is latency versus accuracy: a smaller model answers faster, while a larger one handles nuance and edge cases better.',
  'Based on the context provided, the answer depends on two factors: the size of the input and how strict the formatting requirements are.',
  'A good first step is to restate the goal, list the constraints, and then evaluate each option against them.',
  'Here is a concise summary: the request is clear, the data is sufficient, and the recommended action is to proceed with the default settings.',
];

export function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function mockReply(model: string, lastUser: string): string {
  const topic = lastUser.replace(/\s+/g, ' ').trim().slice(0, 100) || 'your request';
  const filler = FILLERS[hash(model + topic) % FILLERS.length] ?? '';
  return `(${model}, mock) You asked: "${topic}". ${filler}`;
}

const sleep = (ms: number, signal?: AbortSignal | null) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); }, { once: true });
  });

export interface MockTiming {
  /** Multiplier applied to all simulated delays (0 = instant). */
  speed: number;
}

export function createMockFetch(timing: MockTiming = { speed: 1 }): typeof fetch {
  return async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<string, unknown>;
    const model = typeof body.model === 'string' ? body.model : 'mock';
    const messages = Array.isArray(body.messages) ? body.messages.filter(isObj) : [];
    const lastUser = [...messages].reverse().find((m) => m.role === 'user');
    const prompt = messages.map((m) => contentToText(m.content)).join('\n');
    const text = mockReply(model, contentToText(lastUser?.content));
    const usage = { prompt_tokens: estimateTokens(prompt) + 4, completion_tokens: estimateTokens(text), total_tokens: 0 };
    usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
    const h = hash(model + prompt);
    const ttft = (120 + (h % 280)) * timing.speed;
    const signal = init?.signal;

    if (/error|fail/i.test(model)) {
      await sleep(ttft, signal);
      return new Response(JSON.stringify({ error: { message: 'mock upstream: simulated overload', type: 'server_error' } }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    }

    const id = `chatcmpl-mock${h.toString(16)}`;
    const created = Math.floor(Date.now() / 1000);
    if (body.stream !== true) {
      await sleep(ttft + text.length * 2 * timing.speed, signal);
      return new Response(
        JSON.stringify({ id, object: 'chat.completion', created, model, choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    const wantsUsage = isObj(body.stream_options) && body.stream_options.include_usage === true;
    const words = text.match(/\S+\s*/g) ?? [text];
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (d: unknown) => controller.enqueue(enc.encode(`data: ${typeof d === 'string' ? d : JSON.stringify(d)}\n\n`));
        try {
          await sleep(ttft, signal);
          for (const [i, w] of words.entries()) {
            send({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: i === 0 ? { role: 'assistant', content: w } : { content: w }, finish_reason: null }] });
            await sleep(12 * timing.speed, signal);
          }
          send({ id, object: 'chat.completion.chunk', created, model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
          if (wantsUsage) send({ id, object: 'chat.completion.chunk', created, model, choices: [], usage });
          send('[DONE]');
          controller.close();
        } catch {
          try { controller.close(); } catch { /* already closed */ }
        }
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
}
