import { getConfig } from './config.js';
import { openSpan, type SpanHandle } from './tracer.js';

type Obj = Record<string, unknown>;
type Provider = 'openai' | 'anthropic';
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export interface WrapOptions {
  /** Trace name used when a call happens outside trace(). */
  name?: string;
}

function contentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (isObj(p) && typeof p.text === 'string' ? p.text : isObj(p) && String(p.type).includes('image') ? '[image]' : '')).join('');
  return content == null ? '' : JSON.stringify(content);
}

function normalizePrompt(provider: Provider, params: Obj): Obj {
  const { messages, system, stream: _s, stream_options: _so, model: _m, ...rest } = params;
  const msgs = Array.isArray(messages)
    ? messages.filter(isObj).map((m) => ({ role: typeof m.role === 'string' ? m.role : 'user', content: contentToText(m.content) }))
    : [];
  const out: Obj = { messages: msgs, params: rest };
  if (provider === 'anthropic' && system !== undefined) out.system = contentToText(system);
  return out;
}

function hasFn(o: unknown, ...path: string[]): boolean {
  let cur: unknown = o;
  for (const k of path) {
    if (!isObj(cur) && typeof cur !== 'function') return false;
    cur = Reflect.get(cur as object, k);
  }
  return typeof cur === 'function';
}

function isAsyncIterable(v: unknown): v is AsyncIterable<unknown> & object {
  return typeof v === 'object' && v !== null && typeof (v as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function';
}

interface StreamAcc {
  text: string;
  finishReason?: string;
  inputTokens: number | null;
  outputTokens: number | null;
}

/** Returns false for chunks that should be hidden from the caller. */
function accumulate(provider: Provider, chunk: unknown, acc: StreamAcc, injectedUsage: boolean): { visible: boolean; content: boolean } {
  if (!isObj(chunk)) return { visible: true, content: false };
  if (provider === 'openai') {
    const usage = isObj(chunk.usage) ? chunk.usage : null;
    if (usage) {
      acc.inputTokens = num(usage.prompt_tokens);
      acc.outputTokens = num(usage.completion_tokens);
    }
    const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
    const c0 = isObj(choices[0]) ? choices[0] : null;
    let content = false;
    if (c0) {
      const d = isObj(c0.delta) ? c0.delta : {};
      if (typeof d.content === 'string' && d.content) {
        acc.text += d.content;
        content = true;
      }
      if (typeof c0.finish_reason === 'string') acc.finishReason = c0.finish_reason;
    }
    return { visible: !(usage && injectedUsage && choices.length === 0), content };
  }
  // anthropic
  switch (chunk.type) {
    case 'message_start': {
      const u = isObj(chunk.message) && isObj(chunk.message.usage) ? chunk.message.usage : {};
      acc.inputTokens = num(u.input_tokens);
      return { visible: true, content: false };
    }
    case 'content_block_delta': {
      const d = isObj(chunk.delta) ? chunk.delta : {};
      if (typeof d.text === 'string') {
        acc.text += d.text;
        return { visible: true, content: true };
      }
      return { visible: true, content: false };
    }
    case 'message_delta': {
      const u = isObj(chunk.usage) ? chunk.usage : {};
      acc.outputTokens = num(u.output_tokens) ?? acc.outputTokens;
      const d = isObj(chunk.delta) ? chunk.delta : {};
      if (typeof d.stop_reason === 'string') acc.finishReason = d.stop_reason;
      return { visible: true, content: false };
    }
    default:
      return { visible: true, content: false };
  }
}

function finishFromResponse(provider: Provider, span: SpanHandle, res: unknown): void {
  if (!isObj(res)) return;
  if (provider === 'openai') {
    const c0 = Array.isArray(res.choices) && isObj(res.choices[0]) ? res.choices[0] : {};
    const msg = isObj(c0.message) ? c0.message : {};
    let text = contentToText(msg.content);
    if (!text && Array.isArray(msg.tool_calls)) text = JSON.stringify(msg.tool_calls);
    span.setOutput({ text, ...(typeof c0.finish_reason === 'string' ? { finishReason: c0.finish_reason } : {}) });
    const u = isObj(res.usage) ? res.usage : {};
    span.setTokens(num(u.prompt_tokens), num(u.completion_tokens));
  } else {
    const text = Array.isArray(res.content) ? res.content.filter(isObj).filter((b) => b.type === 'text').map((b) => String(b.text ?? '')).join('') : '';
    span.setOutput({ text, ...(typeof res.stop_reason === 'string' ? { finishReason: res.stop_reason } : {}) });
    const u = isObj(res.usage) ? res.usage : {};
    span.setTokens(num(u.input_tokens), num(u.output_tokens));
  }
}

function instrumentCreate(provider: Provider, original: (...args: unknown[]) => unknown, thisArg: unknown, traceName: string) {
  return async (...args: unknown[]): Promise<unknown> => {
    const params = isObj(args[0]) ? { ...args[0] } : {};
    const streaming = params.stream === true;
    let injectedUsage = false;
    if (provider === 'openai' && streaming) {
      const so = isObj(params.stream_options) ? params.stream_options : {};
      if (so.include_usage !== true) {
        params.stream_options = { ...so, include_usage: true };
        injectedUsage = true;
      }
    }
    const spanName = provider === 'openai' ? 'chat.completions.create' : 'messages.create';
    const { span, finish } = openSpan(spanName, 'llm', traceName);
    const model = typeof params.model === 'string' ? params.model : 'unknown';
    span.setModel(model, provider);
    span.record.streaming = streaming;
    if (getConfig().captureContent) span.setInput(normalizePrompt(provider, params));
    const start = span.record.startTime;

    let result: unknown;
    try {
      result = await original.apply(thisArg, [params, ...args.slice(1)]);
    } catch (err) {
      span.fail(err);
      finish();
      throw err;
    }

    if (!streaming || !isAsyncIterable(result)) {
      finishFromResponse(provider, span, result);
      finish();
      return result;
    }

    const acc: StreamAcc = { text: '', inputTokens: null, outputTokens: null };
    const source = result;
    let done = false;
    const complete = (err?: unknown) => {
      if (done) return;
      done = true;
      span.setOutput({ text: acc.text, ...(acc.finishReason ? { finishReason: acc.finishReason } : {}) });
      span.setTokens(acc.inputTokens, acc.outputTokens);
      if (err !== undefined) span.fail(err);
      finish();
    };
    async function* iterate(): AsyncGenerator<unknown> {
      try {
        for await (const chunk of source) {
          const { visible, content } = accumulate(provider, chunk, acc, injectedUsage);
          if (content && span.record.ttftMs == null) span.record.ttftMs = Date.now() - start;
          if (visible) yield chunk;
        }
        complete();
      } catch (err) {
        complete(err);
        throw err;
      } finally {
        if (!done) {
          span.setMetadata({ streamAbandoned: true });
          complete();
        }
      }
    }
    // Keep the provider stream's other members (controller, toReadableStream, ...) reachable.
    return new Proxy(source, {
      get(target, prop, receiver) {
        if (prop === Symbol.asyncIterator) return () => iterate();
        const v: unknown = Reflect.get(target, prop, receiver);
        return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
  };
}

function patch<T extends object>(obj: T, path: string[], replace: (fn: (...a: unknown[]) => unknown, owner: object) => unknown): T {
  const [head, ...rest] = path;
  if (head === undefined) return obj;
  return new Proxy(obj, {
    get(target, prop, receiver) {
      const v: unknown = Reflect.get(target, prop, receiver);
      if (prop !== head) return v;
      if (rest.length === 0) return typeof v === 'function' ? replace(v as (...a: unknown[]) => unknown, target) : v;
      return typeof v === 'object' && v !== null ? patch(v, rest, replace) : v;
    },
  });
}

/**
 * Instruments an OpenAI (`chat.completions.create`) or Anthropic (`messages.create`) Node SDK client.
 * Returns a proxy with the same type; everything else on the client is untouched.
 */
export function wrap<T extends object>(client: T, opts: WrapOptions = {}): T {
  if (hasFn(client, 'chat', 'completions', 'create')) {
    return patch(client, ['chat', 'completions', 'create'], (fn, owner) => instrumentCreate('openai', fn, owner, opts.name ?? 'openai.chat.completions'));
  }
  if (hasFn(client, 'messages', 'create')) {
    return patch(client, ['messages', 'create'], (fn, owner) => instrumentCreate('anthropic', fn, owner, opts.name ?? 'anthropic.messages'));
  }
  console.warn('[llmscope] wrap(): unsupported client (expected chat.completions.create or messages.create); returning it unchanged.');
  return client;
}
