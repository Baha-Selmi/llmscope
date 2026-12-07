import { describe, it, expect } from 'vitest';
import { SseParser } from '../src/proxy/sse.js';
import { promptToOpenAIMessages, contentToText } from '../src/proxy/normalize.js';

describe('SseParser', () => {
  it('handles events split across arbitrary chunk boundaries and CRLF', () => {
    const p = new SseParser();
    const input = 'event: a\r\ndata: {"x":1}\r\n\r\n: comment\n\ndata: line1\ndata: line2\n\ndata: [DONE]\n\n';
    const events = [];
    for (const ch of input) events.push(...p.push(ch));
    expect(events).toEqual([{ event: 'a', data: '{"x":1}' }, { data: 'line1\nline2' }, { data: '[DONE]' }]);
  });

  it('flushes a trailing event without a blank line', () => {
    const p = new SseParser();
    expect(p.push('data: tail')).toEqual([]);
    expect(p.flush()).toEqual([{ data: 'tail' }]);
  });
});

describe('normalize', () => {
  it('flattens content parts', () => {
    expect(contentToText([{ type: 'text', text: 'a' }, { type: 'image_url', image_url: {} }, { type: 'text', text: 'b' }])).toBe('a[image]b');
  });
  it('converts stored anthropic-style prompts back to OpenAI messages', () => {
    expect(promptToOpenAIMessages({ system: 'sys', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hi' },
    ]);
  });
});
