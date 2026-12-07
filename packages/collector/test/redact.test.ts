import { describe, it, expect } from 'vitest';
import { redactString, redactValue, DEFAULT_REDACTION } from '../src/redact.js';

const all = DEFAULT_REDACTION;

describe('redactString', () => {
  it('is enabled for everything by default', () => {
    expect(all).toEqual({ apiKeys: true, emails: true, bearerTokens: true });
  });

  it('redacts OpenAI, Anthropic, AWS, Google, GitHub style keys', () => {
    const s = [
      'sk-proj-abcdefghijklmnopqrstuvwxyz0123456789',
      'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ-abcdefgh',
      'AKIAIOSFODNN7EXAMPLE',
      'AIzaSyA1234567890abcdefghijklmnopqrstu',
      'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    ].join(' ');
    const out = redactString(s, all);
    expect(out).not.toMatch(/sk-proj|sk-ant|AKIA|AIza|ghp_/);
    expect(out.match(/\[REDACTED_API_KEY\]/g)).toHaveLength(5);
  });

  it('redacts emails', () => {
    expect(redactString('mail me at jane.doe+test@example.co.uk please', all)).toBe(
      'mail me at [REDACTED_EMAIL] please',
    );
  });

  it('redacts bearer tokens but keeps the scheme', () => {
    expect(redactString('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig', all)).toBe(
      'Authorization: Bearer [REDACTED_TOKEN]',
    );
  });

  it('respects toggles', () => {
    const s = 'a@b.io sk-abcdefghijklmnopqrstuvwx Bearer abcdefghijklmnop';
    expect(redactString(s, { apiKeys: false, emails: false, bearerTokens: false })).toBe(s);
    expect(redactString(s, { apiKeys: false, emails: true, bearerTokens: false })).toBe(
      '[REDACTED_EMAIL] sk-abcdefghijklmnopqrstuvwx Bearer abcdefghijklmnop',
    );
  });

  it('leaves normal prose alone', () => {
    const s = 'The task-based approach skips risky steps; email me later.';
    expect(redactString(s, all)).toBe(s);
  });
});

describe('redactValue', () => {
  it('walks nested objects and arrays without mutating input', () => {
    const input = {
      messages: [{ role: 'user', content: 'my key is sk-abcdefghijklmnopqrstuvwxyz and I am bob@corp.com' }],
      nested: { list: ['Bearer abcdefghijklmnopqrstu', 42, null, true] },
    };
    const copy = structuredClone(input);
    const out = redactValue(input, all) as typeof input;
    expect(input).toEqual(copy);
    expect(out.messages[0]?.content).toBe('my key is [REDACTED_API_KEY] and I am [REDACTED_EMAIL]');
    expect(out.nested.list).toEqual(['Bearer [REDACTED_TOKEN]', 42, null, true]);
  });

  it('blanks values of secret-looking keys when apiKeys is on', () => {
    const out = redactValue({ apiKey: 'whatever', Authorization: 'Basic abc', password: 'hunter2', other: 'x' }, all);
    expect(out).toEqual({ apiKey: '[REDACTED]', Authorization: '[REDACTED]', password: '[REDACTED]', other: 'x' });
  });
});
