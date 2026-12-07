export interface SdkConfig {
  /** Collector base URL. Default: $LLMSCOPE_URL or http://127.0.0.1:7337 */
  endpoint: string;
  /** Set false (or LLMSCOPE_DISABLED=1) to run without sending anything. */
  enabled: boolean;
  /** Called when shipping a trace fails. Default: one console.warn per process. */
  onError?: (err: unknown) => void;
  /** Tags added to every trace. */
  defaultTags: string[];
  /** Capture prompt/response bodies. Default true; the collector redacts secrets before storage. */
  captureContent: boolean;
  /** fetch implementation (Node 18+ global by default). */
  fetch: typeof fetch;
}

const env = typeof process !== 'undefined' ? process.env : {};

let config: SdkConfig = {
  endpoint: env.LLMSCOPE_URL || 'http://127.0.0.1:7337',
  enabled: env.LLMSCOPE_DISABLED !== '1' && env.LLMSCOPE_DISABLED !== 'true',
  defaultTags: [],
  captureContent: true,
  fetch: (...args) => globalThis.fetch(...args),
};

export function configure(patch: Partial<SdkConfig>): SdkConfig {
  config = { ...config, ...patch };
  return config;
}

export function getConfig(): SdkConfig {
  return config;
}
