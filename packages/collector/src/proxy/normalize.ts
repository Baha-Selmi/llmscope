import type { ChatMessage, LlmPrompt } from '../types.js';

type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Flattens OpenAI/Anthropic content (string or parts array) to text. */
export function contentToText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => {
        if (!isObj(p)) return '';
        if (typeof p.text === 'string') return p.text;
        if (p.type === 'image_url' || p.type === 'image') return '[image]';
        if (p.type === 'tool_result') return contentToText(p.content);
        if (p.type === 'tool_use') return `[tool_use ${String(p.name ?? '')}]`;
        return '';
      })
      .join('');
  }
  if (content == null) return '';
  return JSON.stringify(content);
}

export function toMessages(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isObj).map((m) => {
    let content = contentToText(m.content);
    if (!content && Array.isArray(m.tool_calls)) content = JSON.stringify(m.tool_calls);
    return { role: typeof m.role === 'string' ? m.role : 'user', content };
  });
}

/** Normalized prompt from an OpenAI chat request body. */
export function promptFromOpenAI(body: Obj): LlmPrompt {
  const { messages, stream: _s, stream_options: _so, ...params } = body;
  delete params.model;
  return { messages: toMessages(messages), params };
}

/** Normalized prompt from an Anthropic messages request body. */
export function promptFromAnthropic(body: Obj): LlmPrompt {
  const { messages, system, stream: _s, ...params } = body;
  delete params.model;
  const p: LlmPrompt = { messages: toMessages(messages), params };
  const sys = contentToText(system);
  if (sys) p.system = sys;
  return p;
}

/** Converts any stored prompt (OpenAI or Anthropic flavoured) back to OpenAI chat messages for replay. */
export function promptToOpenAIMessages(prompt: unknown): ChatMessage[] {
  if (!isObj(prompt)) return [{ role: 'user', content: typeof prompt === 'string' ? prompt : JSON.stringify(prompt) }];
  const msgs = toMessages(prompt.messages);
  const sys = typeof prompt.system === 'string' && prompt.system ? [{ role: 'system', content: prompt.system }] : [];
  return [...sys, ...msgs];
}

export function errorMessageFrom(status: number, text: string): string {
  try {
    const j = JSON.parse(text) as unknown;
    if (isObj(j)) {
      const e = j.error;
      if (isObj(e) && typeof e.message === 'string') return `HTTP ${status}: ${e.message}`;
      if (typeof e === 'string') return `HTTP ${status}: ${e}`;
      if (typeof j.message === 'string') return `HTTP ${status}: ${j.message}`;
    }
  } catch {
    /* not json */
  }
  return `HTTP ${status}: ${text.slice(0, 300) || 'upstream error'}`;
}
