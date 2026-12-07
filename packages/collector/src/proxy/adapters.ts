import type { IncomingHttpHeaders } from 'node:http';
import type { ProviderName } from '../types.js';
import type { ProviderConfig } from './config.js';
import { contentToText, isObj } from './normalize.js';
import { encodeData, type SseEvent } from './sse.js';

type Obj = Record<string, unknown>;

export interface BuiltRequest {
  url: string;
  headers: Record<string, string>;
  body: Obj;
  /** True when the collector added stream_options.include_usage on its own. */
  injectedUsage: boolean;
}

export interface ParsedResponse {
  /** Body returned to the client, always OpenAI chat.completion shaped. */
  clientBody: unknown;
  text: string;
  finishReason?: string;
  inputTokens: number | null;
  outputTokens: number | null;
  responseModel?: string;
}

export interface StreamStep {
  out: string[];
  text?: string;
  finishReason?: string;
  inputTokens?: number;
  outputTokens?: number;
  error?: string;
}

export interface StreamTranslator {
  onEvent(ev: SseEvent): StreamStep;
  onEnd(): string[];
}

export interface Adapter {
  provider: ProviderName;
  buildRequest(body: Obj, incoming: IncomingHttpHeaders, cfg: ProviderConfig): BuiltRequest;
  parseResponse(json: unknown, requestModel: string): ParsedResponse;
  streamTranslator(opts: { clientWantsUsage: boolean; injectedUsage: boolean; model: string }): StreamTranslator;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const header = (h: IncomingHttpHeaders, k: string): string | undefined => {
  const v = h[k];
  return Array.isArray(v) ? v[0] : v;
};
const trimSlash = (s: string) => s.replace(/\/+$/, '');

// ---------------------------------------------------------------- OpenAI-compatible (OpenAI, Ollama, mock)
export function openAICompatible(provider: ProviderName): Adapter {
  return {
    provider,
    buildRequest(body, incoming, cfg) {
      const out: Obj = { ...body };
      let injectedUsage = false;
      if (body.stream === true) {
        const so = isObj(body.stream_options) ? body.stream_options : {};
        if (so.include_usage !== true) {
          out.stream_options = { ...so, include_usage: true };
          injectedUsage = true;
        }
      }
      const headers: Record<string, string> = { 'content-type': 'application/json', accept: body.stream ? 'text/event-stream' : 'application/json' };
      const auth = cfg.apiKey ? `Bearer ${cfg.apiKey}` : header(incoming, 'authorization');
      if (auth) headers.authorization = auth;
      for (const k of ['openai-organization', 'openai-project']) {
        const v = header(incoming, k);
        if (v) headers[k] = v;
      }
      return { url: `${trimSlash(cfg.baseUrl)}/chat/completions`, headers, body: out, injectedUsage };
    },
    parseResponse(json) {
      const j = isObj(json) ? json : {};
      const choice = Array.isArray(j.choices) && isObj(j.choices[0]) ? j.choices[0] : {};
      const msg = isObj(choice.message) ? choice.message : {};
      let text = contentToText(msg.content);
      if (!text && Array.isArray(msg.tool_calls)) text = JSON.stringify(msg.tool_calls);
      const usage = isObj(j.usage) ? j.usage : {};
      return {
        clientBody: json,
        text,
        finishReason: typeof choice.finish_reason === 'string' ? choice.finish_reason : undefined,
        inputTokens: num(usage.prompt_tokens),
        outputTokens: num(usage.completion_tokens),
        responseModel: typeof j.model === 'string' ? j.model : undefined,
      };
    },
    streamTranslator({ injectedUsage }) {
      return {
        onEvent(ev) {
          if (ev.data.trim() === '[DONE]') return { out: [encodeData('[DONE]')] };
          let chunk: unknown;
          try {
            chunk = JSON.parse(ev.data);
          } catch {
            return { out: [ev.event ? `event: ${ev.event}\n${encodeData(ev.data)}` : encodeData(ev.data)] };
          }
          const passthrough = ev.event ? `event: ${ev.event}\n${encodeData(ev.data)}` : encodeData(ev.data);
          if (!isObj(chunk)) return { out: [passthrough] };
          const step: StreamStep = { out: [passthrough] };
          if (isObj(chunk.error)) step.error = typeof chunk.error.message === 'string' ? chunk.error.message : 'stream error';
          const usage = isObj(chunk.usage) ? chunk.usage : null;
          if (usage) {
            step.inputTokens = num(usage.prompt_tokens) ?? undefined;
            step.outputTokens = num(usage.completion_tokens) ?? undefined;
          }
          const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
          if (usage && injectedUsage && choices.length === 0) step.out = []; // the client never asked for this chunk
          const c0 = isObj(choices[0]) ? choices[0] : null;
          if (c0) {
            const delta = isObj(c0.delta) ? c0.delta : {};
            if (typeof delta.content === 'string' && delta.content) step.text = delta.content;
            else if (Array.isArray(delta.tool_calls)) step.text = '';
            if (typeof c0.finish_reason === 'string') step.finishReason = c0.finish_reason;
          }
          return step;
        },
        onEnd: () => [],
      };
    },
  };
}

// ---------------------------------------------------------------- Anthropic Messages API adapter
const ANTHROPIC_VERSION = '2023-06-01';
const STOP_MAP: Record<string, string> = { end_turn: 'stop', stop_sequence: 'stop', max_tokens: 'length', tool_use: 'tool_calls' };

export const anthropicAdapter: Adapter = {
  provider: 'anthropic',
  buildRequest(body, incoming, cfg) {
    const msgs = Array.isArray(body.messages) ? body.messages.filter(isObj) : [];
    const system = msgs.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => contentToText(m.content)).join('\n\n');
    const messages = msgs
      .filter((m) => m.role !== 'system' && m.role !== 'developer')
      .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: contentToText(m.content) }));
    const out: Obj = {
      model: body.model,
      messages,
      max_tokens: num(body.max_tokens) ?? num(body.max_completion_tokens) ?? 1024,
    };
    if (system) out.system = system;
    for (const k of ['temperature', 'top_p', 'top_k', 'metadata'] as const) if (body[k] !== undefined) out[k] = body[k];
    if (typeof body.stop === 'string') out.stop_sequences = [body.stop];
    else if (Array.isArray(body.stop)) out.stop_sequences = body.stop;
    if (body.stream === true) out.stream = true;

    const bearer = header(incoming, 'authorization')?.replace(/^Bearer\s+/i, '');
    const key = cfg.apiKey ?? header(incoming, 'x-api-key') ?? bearer;
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'anthropic-version': header(incoming, 'anthropic-version') ?? ANTHROPIC_VERSION,
    };
    if (key) headers['x-api-key'] = key;
    return { url: `${trimSlash(cfg.baseUrl)}/v1/messages`, headers, body: out, injectedUsage: false };
  },
  parseResponse(json, requestModel) {
    const j = isObj(json) ? json : {};
    const text = Array.isArray(j.content)
      ? j.content.filter(isObj).filter((b) => b.type === 'text').map((b) => String(b.text ?? '')).join('')
      : '';
    const usage = isObj(j.usage) ? j.usage : {};
    const inTok = num(usage.input_tokens);
    const outTok = num(usage.output_tokens);
    const finish = typeof j.stop_reason === 'string' ? (STOP_MAP[j.stop_reason] ?? j.stop_reason) : undefined;
    const model = typeof j.model === 'string' ? j.model : requestModel;
    return {
      clientBody: {
        id: typeof j.id === 'string' ? j.id : 'msg',
        object: 'chat.completion',
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: finish ?? 'stop' }],
        usage: { prompt_tokens: inTok ?? 0, completion_tokens: outTok ?? 0, total_tokens: (inTok ?? 0) + (outTok ?? 0) },
      },
      text,
      finishReason: finish,
      inputTokens: inTok,
      outputTokens: outTok,
      responseModel: model,
    };
  },
  streamTranslator({ clientWantsUsage, model }) {
    let id = 'msg';
    let m = model;
    let inTok = 0;
    let outTok = 0;
    let done = false;
    const created = Math.floor(Date.now() / 1000);
    const chunk = (delta: Obj, finish: string | null) =>
      encodeData({ id, object: 'chat.completion.chunk', created, model: m, choices: [{ index: 0, delta, finish_reason: finish }] });
    const finishOut = (): string[] => {
      if (done) return [];
      done = true;
      const out: string[] = [];
      if (clientWantsUsage) {
        out.push(encodeData({ id, object: 'chat.completion.chunk', created, model: m, choices: [], usage: { prompt_tokens: inTok, completion_tokens: outTok, total_tokens: inTok + outTok } }));
      }
      out.push(encodeData('[DONE]'));
      return out;
    };
    return {
      onEvent(ev) {
        let d: unknown;
        try {
          d = JSON.parse(ev.data);
        } catch {
          return { out: [] };
        }
        if (!isObj(d)) return { out: [] };
        const type = typeof d.type === 'string' ? d.type : ev.event;
        switch (type) {
          case 'message_start': {
            const msg = isObj(d.message) ? d.message : {};
            if (typeof msg.id === 'string') id = msg.id;
            if (typeof msg.model === 'string') m = msg.model;
            const u = isObj(msg.usage) ? msg.usage : {};
            inTok = num(u.input_tokens) ?? 0;
            return { out: [chunk({ role: 'assistant', content: '' }, null)], inputTokens: inTok };
          }
          case 'content_block_delta': {
            const delta = isObj(d.delta) ? d.delta : {};
            if (delta.type === 'text_delta' && typeof delta.text === 'string') {
              return { out: [chunk({ content: delta.text }, null)], text: delta.text };
            }
            return { out: [] };
          }
          case 'message_delta': {
            const delta = isObj(d.delta) ? d.delta : {};
            const u = isObj(d.usage) ? d.usage : {};
            outTok = num(u.output_tokens) ?? outTok;
            const reason = typeof delta.stop_reason === 'string' ? (STOP_MAP[delta.stop_reason] ?? delta.stop_reason) : 'stop';
            return { out: [chunk({}, reason)], finishReason: reason, outputTokens: outTok };
          }
          case 'message_stop':
            return { out: finishOut() };
          case 'error': {
            const e = isObj(d.error) ? d.error : {};
            const message = typeof e.message === 'string' ? e.message : 'anthropic stream error';
            return { out: [encodeData({ error: { message, type: typeof e.type === 'string' ? e.type : 'api_error' } })], error: message };
          }
          default:
            return { out: [] };
        }
      },
      onEnd: finishOut,
    };
  },
};
