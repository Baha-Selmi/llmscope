import type { FastifyInstance, FastifyReply } from 'fastify';
import type { IncomingHttpHeaders } from 'node:http';
import type { Store } from '../store.js';
import type { IngestSpan, LlmResponse, ProviderName, TraceSource } from '../types.js';
import { newSpanId, newTraceId } from '../ids.js';
import { anthropicAdapter, openAICompatible, type Adapter, type ParsedResponse } from './adapters.js';
import type { ProviderConfig, UpstreamOptions } from './config.js';
import { resolveProvider } from './config.js';
import { createMockFetch } from './mock.js';
import { errorMessageFrom, isObj, promptFromOpenAI } from './normalize.js';
import { SseParser } from './sse.js';

export interface ProxyDeps {
  store: Store;
  upstream: UpstreamOptions;
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Speed multiplier for the built-in mock provider. */
  mockSpeed?: number;
}

interface Target {
  adapter: Adapter;
  cfg: ProviderConfig;
  fetch: typeof fetch;
}

const ADAPTERS: Record<ProviderName, Adapter> = {
  openai: openAICompatible('openai'),
  ollama: openAICompatible('ollama'),
  mock: openAICompatible('mock'),
  anthropic: anthropicAdapter,
};

export function createTargets(deps: ProxyDeps): (p: ProviderName) => Target | null {
  const f = deps.fetchImpl ?? globalThis.fetch;
  const mockFetch = createMockFetch({ speed: deps.mockSpeed ?? 1 });
  return (p) => {
    if (p === 'mock') return deps.upstream.mock ? { adapter: ADAPTERS.mock, cfg: { baseUrl: 'http://mock.invalid/v1' }, fetch: mockFetch } : null;
    const cfg = deps.upstream[p];
    return cfg ? { adapter: ADAPTERS[p], cfg, fetch: f } : null;
  };
}

const openAIError = (reply: FastifyReply, status: number, message: string, type: string, traceId?: string) => {
  if (traceId) reply.header('x-llmscope-trace-id', traceId);
  return reply.code(status).send({ error: { message, type, param: null, code: null } });
};

const firstHeader = (h: IncomingHttpHeaders, k: string): string | undefined => {
  const v = h[k];
  return Array.isArray(v) ? v[0] : v;
};

interface CallContext {
  store: Store;
  traceId: string;
  name: string;
  source: TraceSource;
  tags: string[];
  metadata: Record<string, unknown>;
}

function record(ctx: CallContext, span: IngestSpan): void {
  try {
    ctx.store.recordTrace({ id: ctx.traceId, name: ctx.name, source: ctx.source, tags: ctx.tags, metadata: ctx.metadata, spans: [span] });
  } catch (e) {
    console.error(`[llmscope] failed to record trace: ${e instanceof Error ? e.message : 'unknown error'}`);
  }
}

export type OnceResult =
  | { ok: true; parsed: ParsedResponse; startTime: number; endTime: number }
  | { ok: false; status: number; message: string; startTime: number; endTime: number };

/** Non-streaming call used by replay. Records nothing; the caller decides. */
export async function callOnce(targets: (p: ProviderName) => Target | null, provider: ProviderName, body: Record<string, unknown>): Promise<OnceResult> {
  const startTime = Date.now();
  const target = targets(provider);
  if (!target) return { ok: false, status: 400, message: `provider "${provider}" is not configured`, startTime, endTime: Date.now() };
  const req = target.adapter.buildRequest({ ...body, stream: false }, {}, target.cfg);
  try {
    const res = await target.fetch(req.url, { method: 'POST', headers: req.headers, body: JSON.stringify(req.body) });
    const text = await res.text();
    if (!res.ok) return { ok: false, status: res.status, message: errorMessageFrom(res.status, text), startTime, endTime: Date.now() };
    const parsed = target.adapter.parseResponse(JSON.parse(text) as unknown, String(body.model));
    return { ok: true, parsed, startTime, endTime: Date.now() };
  } catch (e) {
    return { ok: false, status: 502, message: `upstream unreachable: ${e instanceof Error ? e.message : 'unknown'}`, startTime, endTime: Date.now() };
  }
}

export function registerProxy(app: FastifyInstance, deps: ProxyDeps): void {
  const targets = createTargets(deps);

  app.post('/v1/chat/completions', async (req, reply) => {
    const startTime = Date.now();
    const body = req.body;
    if (!isObj(body) || typeof body.model !== 'string' || !body.model || !Array.isArray(body.messages)) {
      return openAIError(reply, 400, 'llmscope: body must include "model" (string) and "messages" (array)', 'invalid_request_error');
    }
    const model = body.model;
    const provider = resolveProvider(deps.upstream, model, firstHeader(req.headers, 'x-llmscope-provider'));
    const target = targets(provider);
    if (!target) return openAIError(reply, 400, `llmscope: provider "${provider}" is not configured`, 'invalid_request_error');

    const stream = body.stream === true;
    const ctx: CallContext = {
      store: deps.store,
      traceId: newTraceId(),
      name: firstHeader(req.headers, 'x-llmscope-name')?.slice(0, 200) || 'chat.completions',
      source: 'proxy',
      tags: (firstHeader(req.headers, 'x-llmscope-tags') ?? '').split(',').map((t) => t.trim()).filter(Boolean).slice(0, 20),
      metadata: {},
    };
    const base: IngestSpan = {
      id: newSpanId(),
      name: 'chat.completions',
      kind: 'llm',
      model,
      provider,
      startTime,
      streaming: stream,
      prompt: promptFromOpenAI(body),
    };
    const built = target.adapter.buildRequest(body, req.headers, target.cfg);
    const ac = new AbortController();

    let res: Response;
    try {
      res = await target.fetch(built.url, { method: 'POST', headers: built.headers, body: JSON.stringify(built.body), signal: ac.signal });
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'unknown error';
      record(ctx, { ...base, endTime: Date.now(), status: 'error', errorMessage: `upstream unreachable: ${msg}` });
      return openAIError(reply, 502, `llmscope: upstream ${provider} unreachable`, 'upstream_unreachable', ctx.traceId);
    }

    if (!res.ok) {
      const text = await res.text();
      record(ctx, { ...base, endTime: Date.now(), status: 'error', errorMessage: errorMessageFrom(res.status, text) });
      reply.header('x-llmscope-trace-id', ctx.traceId);
      reply.header('content-type', res.headers.get('content-type') ?? 'application/json');
      return reply.code(res.status).send(text);
    }

    if (!stream || !res.body) {
      let parsed: ParsedResponse;
      try {
        parsed = target.adapter.parseResponse((await res.json()) as unknown, model);
      } catch {
        record(ctx, { ...base, endTime: Date.now(), status: 'error', errorMessage: 'upstream returned invalid JSON' });
        return openAIError(reply, 502, 'llmscope: upstream returned invalid JSON', 'upstream_invalid_response', ctx.traceId);
      }
      const response: LlmResponse = { text: parsed.text, ...(parsed.finishReason ? { finishReason: parsed.finishReason } : {}) };
      record(ctx, {
        ...base,
        endTime: Date.now(),
        inputTokens: parsed.inputTokens,
        outputTokens: parsed.outputTokens,
        response,
        metadata: parsed.responseModel ? { responseModel: parsed.responseModel } : {},
      });
      reply.header('x-llmscope-trace-id', ctx.traceId);
      return reply.code(200).send(parsed.clientBody);
    }

    // ---- streaming passthrough ----
    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'x-llmscope-trace-id': ctx.traceId,
    });
    raw.flushHeaders();
    let clientGone = false;
    raw.on('close', () => {
      if (!raw.writableEnded) {
        clientGone = true;
        ac.abort();
      }
    });

    const so = isObj(body.stream_options) ? body.stream_options : {};
    const translator = target.adapter.streamTranslator({ clientWantsUsage: so.include_usage === true, injectedUsage: built.injectedUsage, model });
    const parser = new SseParser();
    const decoder = new TextDecoder();
    let text = '';
    let ttft: number | null = null;
    let inputTokens: number | null = null;
    let outputTokens: number | null = null;
    let finishReason: string | undefined;
    let streamError: string | null = null;

    const write = (chunks: string[]) => {
      if (clientGone) return;
      for (const c of chunks) raw.write(c);
    };
    const handle = (events: ReturnType<SseParser['push']>) => {
      for (const ev of events) {
        const step = translator.onEvent(ev);
        if (step.text !== undefined && ttft === null) ttft = Date.now() - startTime;
        if (step.text) text += step.text;
        if (step.inputTokens !== undefined) inputTokens = step.inputTokens;
        if (step.outputTokens !== undefined) outputTokens = step.outputTokens;
        if (step.finishReason) finishReason = step.finishReason;
        if (step.error) streamError = step.error;
        write(step.out);
      }
    };

    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        handle(parser.push(decoder.decode(value, { stream: true })));
      }
      handle(parser.flush());
      write(translator.onEnd());
    } catch (e) {
      if (!clientGone) streamError = `stream interrupted: ${e instanceof Error ? e.message : 'unknown'}`;
    }
    if (!clientGone && !raw.writableEnded) raw.end();

    const response: LlmResponse = { text, ...(finishReason ? { finishReason } : {}) };
    const errorMessage = clientGone ? 'client disconnected before the stream finished' : streamError;
    record(ctx, {
      ...base,
      endTime: Date.now(),
      ttftMs: ttft,
      inputTokens,
      outputTokens,
      response,
      status: errorMessage ? 'error' : 'ok',
      errorMessage,
    });
  });
}
