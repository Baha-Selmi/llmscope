import type { FastifyInstance } from 'fastify';
import type { Store } from '../store.js';
import type { LlmResponse, ProviderName, ReplayResponse } from '../types.js';
import { newSpanId, newTraceId } from '../ids.js';
import { ValidationError } from '../validate.js';
import { resolveProvider, type UpstreamOptions } from './config.js';
import { callOnce, createTargets } from './index.js';
import { isObj, promptToOpenAIMessages } from './normalize.js';

const PROVIDERS: readonly ProviderName[] = ['openai', 'anthropic', 'ollama', 'mock'];
const PASS_PARAMS = ['temperature', 'top_p', 'max_tokens', 'max_completion_tokens', 'stop', 'presence_penalty', 'frequency_penalty', 'seed', 'response_format'];

export function registerReplay(app: FastifyInstance, deps: { store: Store; upstream: UpstreamOptions; mockSpeed?: number }): void {
  const targets = createTargets(deps);

  app.post('/api/replay', async (req, reply) => {
    const b = req.body;
    if (!isObj(b) || typeof b.spanId !== 'string') throw new ValidationError('spanId is required');
    if (typeof b.model !== 'string' || !b.model.trim()) throw new ValidationError('model is required');
    if (b.provider !== undefined && !PROVIDERS.includes(b.provider as ProviderName)) throw new ValidationError(`provider must be one of ${PROVIDERS.join(', ')}`);
    const original = deps.store.getSpan(b.spanId);
    if (!original) return reply.code(404).send({ error: 'span not found' });
    if (original.kind !== 'llm' || original.prompt == null) throw new ValidationError('only LLM spans with a stored prompt can be replayed');

    const model = b.model.trim();
    const provider = (b.provider as ProviderName | undefined) ?? resolveProvider(deps.upstream, model);
    const params = isObj(original.prompt) && isObj(original.prompt.params) ? original.prompt.params : {};
    const body: Record<string, unknown> = { model, messages: promptToOpenAIMessages(original.prompt) };
    for (const k of PASS_PARAMS) if (params[k] !== undefined) body[k] = params[k];

    const result = await callOnce(targets, provider, body);
    const traceId = newTraceId();
    const response: LlmResponse | undefined = result.ok ? { text: result.parsed.text, ...(result.parsed.finishReason ? { finishReason: result.parsed.finishReason } : {}) } : undefined;
    deps.store.recordTrace({
      id: traceId,
      name: 'replay',
      source: 'replay',
      tags: ['replay'],
      metadata: { replayOf: { traceId: original.traceId, spanId: original.id, model: original.model } },
      spans: [{
        id: newSpanId(), name: 'chat.completions', kind: 'llm', model, provider,
        startTime: result.startTime, endTime: result.endTime,
        prompt: { messages: body.messages, params: Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'messages' && k !== 'model')) },
        response,
        inputTokens: result.ok ? result.parsed.inputTokens : null,
        outputTokens: result.ok ? result.parsed.outputTokens : null,
        status: result.ok ? 'ok' : 'error',
        errorMessage: result.ok ? null : result.message,
      }],
    });
    const stored = deps.store.getTrace(traceId)?.spans[0];
    const out: ReplayResponse = {
      original,
      replay: {
        traceId,
        model,
        provider,
        text: response?.text ?? null,
        latencyMs: result.endTime - result.startTime,
        inputTokens: stored?.inputTokens ?? null,
        outputTokens: stored?.outputTokens ?? null,
        tokensEstimated: stored?.tokensEstimated ?? false,
        costUsd: stored?.costUsd ?? null,
        status: result.ok ? 'ok' : 'error',
        errorMessage: result.ok ? null : result.message,
      },
    };
    return out;
  });
}
