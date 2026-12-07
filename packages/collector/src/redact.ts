import type { RedactionSettings } from './types.js';

export const DEFAULT_REDACTION: RedactionSettings = Object.freeze({ apiKeys: true, emails: true, bearerTokens: true });

const API_KEY_PATTERNS: RegExp[] = [
  /\bsk-ant-[A-Za-z0-9_-]{16,}/g, // Anthropic
  /\bsk-[A-Za-z0-9_-]{16,}/g, // OpenAI (incl. sk-proj-)
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\bAIza[0-9A-Za-z_-]{30,}/g, // Google API key
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g, // GitHub tokens
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack tokens
];
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const BEARER = /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const SECRET_KEY_NAMES = /^(api[-_]?key|x-api-key|authorization|password|passwd|secret|client[-_]?secret|access[-_]?token|refresh[-_]?token)$/i;

export function redactString(input: string, opts: RedactionSettings): string {
  let s = input;
  if (opts.bearerTokens) s = s.replace(BEARER, '$1 [REDACTED_TOKEN]');
  if (opts.apiKeys) for (const re of API_KEY_PATTERNS) s = s.replace(re, '[REDACTED_API_KEY]');
  if (opts.emails) s = s.replace(EMAIL, '[REDACTED_EMAIL]');
  return s;
}

/** Deep-redacts any JSON-like value. Returns a new value; the input is not mutated. */
export function redactValue(value: unknown, opts: RedactionSettings): unknown {
  if (!opts.apiKeys && !opts.emails && !opts.bearerTokens) return value;
  if (typeof value === 'string') return redactString(value, opts);
  if (Array.isArray(value)) return value.map((v) => redactValue(v, opts));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = opts.apiKeys && SECRET_KEY_NAMES.test(k) && typeof v === 'string' ? '[REDACTED]' : redactValue(v, opts);
    }
    return out;
  }
  return value;
}
