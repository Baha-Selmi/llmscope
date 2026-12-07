import type { ProviderName, UpstreamInfo } from '../types.js';

export interface ProviderConfig {
  baseUrl: string;
  apiKey?: string;
}

export interface UpstreamOptions {
  defaultProvider: ProviderName;
  openai?: ProviderConfig;
  anthropic?: ProviderConfig;
  ollama?: ProviderConfig;
  /** Built-in offline responder used by demo mode and tests. */
  mock?: boolean;
}

export const DEFAULT_BASE_URLS: Record<Exclude<ProviderName, 'mock'>, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  ollama: 'http://127.0.0.1:11434/v1',
};

/** Builds upstream config from environment variables. Nothing here makes a network call. */
export function upstreamsFromEnv(env: NodeJS.ProcessEnv, defaultProvider: ProviderName, mock: boolean): UpstreamOptions {
  return {
    defaultProvider,
    openai: { baseUrl: env.OPENAI_BASE_URL || DEFAULT_BASE_URLS.openai, apiKey: env.OPENAI_API_KEY || undefined },
    anthropic: { baseUrl: env.ANTHROPIC_BASE_URL || DEFAULT_BASE_URLS.anthropic, apiKey: env.ANTHROPIC_API_KEY || undefined },
    ollama: { baseUrl: env.OLLAMA_BASE_URL || DEFAULT_BASE_URLS.ollama },
    mock: mock || defaultProvider === 'mock',
  };
}

export function describeUpstreams(u: UpstreamOptions): UpstreamInfo[] {
  const out: UpstreamInfo[] = [];
  for (const p of ['openai', 'anthropic', 'ollama'] as const) {
    const c = u[p];
    if (c) out.push({ provider: p, baseUrl: c.baseUrl, hasKey: Boolean(c.apiKey), isDefault: u.defaultProvider === p });
  }
  if (u.mock) out.push({ provider: 'mock', baseUrl: 'builtin://mock', hasKey: false, isDefault: u.defaultProvider === 'mock' });
  return out;
}

/** Header override, then model-name routing, then the default provider. */
export function resolveProvider(u: UpstreamOptions, model: string, header?: string): ProviderName {
  const h = header?.trim().toLowerCase();
  if (h === 'openai' || h === 'anthropic' || h === 'ollama' || h === 'mock') return h;
  if (u.defaultProvider !== 'mock' && /^claude/i.test(model) && u.anthropic) return 'anthropic';
  return u.defaultProvider;
}
