// Shared API contract. The dashboard imports these with `import type` only.

export type Status = 'ok' | 'error';
export type SpanKind = 'llm' | 'agent' | 'tool' | 'retrieval' | 'chain' | 'custom';
export type ProviderName = 'openai' | 'anthropic' | 'ollama' | 'mock';
export type TraceSource = 'proxy' | 'sdk' | 'demo' | 'replay';

export interface ChatMessage {
  role: string;
  content: string;
}

/** Normalized prompt payload stored for LLM spans. */
export interface LlmPrompt {
  messages: ChatMessage[];
  system?: string;
  params: Record<string, unknown>;
}

/** Normalized response payload stored for LLM spans. */
export interface LlmResponse {
  text: string;
  finishReason?: string;
}

export interface Metrics {
  model: string | null;
  provider: string | null;
  startTime: number;
  endTime: number | null;
  latencyMs: number | null;
  ttftMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  tokensEstimated: boolean;
  costUsd: number | null;
  status: Status;
  errorMessage: string | null;
}

export interface TraceSummary extends Metrics {
  id: string;
  name: string;
  source: TraceSource;
  tags: string[];
  metadata: Record<string, unknown>;
  spanCount: number;
}

export interface SpanRecord extends Metrics {
  id: string;
  traceId: string;
  parentId: string | null;
  name: string;
  kind: SpanKind;
  streaming: boolean;
  tags: string[];
  metadata: Record<string, unknown>;
  prompt: unknown;
  response: unknown;
}

export interface TraceDetail {
  trace: TraceSummary;
  spans: SpanRecord[];
}

export interface TraceListResponse {
  items: TraceSummary[];
  total: number;
}

export interface TraceFilters {
  model?: string;
  status?: Status;
  tag?: string;
  q?: string;
  minLatency?: number;
  maxLatency?: number;
  minCost?: number;
  maxCost?: number;
  limit?: number;
  offset?: number;
}

export type StatsRange = '24h' | '7d' | '30d' | 'all';

export interface Stats {
  range: StatsRange;
  totalCalls: number;
  totalTraces: number;
  totalCostUsd: number;
  errorRate: number;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  inputTokens: number;
  outputTokens: number;
  bucket: 'hour' | 'day';
  costOverTime: { t: number; cost: number; calls: number; errors: number }[];
  /** cost is null when no call of that model has a known price. */
  callsPerModel: { model: string; calls: number; cost: number | null; errors: number }[];
}

export interface Facets {
  models: string[];
  tags: string[];
  providers: string[];
}

export interface RedactionSettings {
  apiKeys: boolean;
  emails: boolean;
  bearerTokens: boolean;
}

export interface Settings {
  redaction: RedactionSettings;
  retentionDays: number | null;
}

export interface ModelPrice {
  input: number;
  output: number;
}

export interface PricingTable {
  note?: string;
  currency?: string;
  unit?: string;
  models: Record<string, ModelPrice>;
}

export interface UpstreamInfo {
  provider: ProviderName;
  baseUrl: string;
  hasKey: boolean;
  isDefault: boolean;
}

export interface ReplayRequest {
  spanId: string;
  model: string;
  provider?: ProviderName;
}

export interface ReplayResult {
  traceId: string;
  model: string;
  provider: ProviderName;
  text: string | null;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  tokensEstimated: boolean;
  costUsd: number | null;
  status: Status;
  errorMessage: string | null;
}

export interface ReplayResponse {
  original: SpanRecord;
  replay: ReplayResult;
}

export interface Health {
  ok: true;
  version: string;
  demo: boolean;
}

/** Payload the SDK posts to /api/ingest. Times are epoch ms. */
export interface IngestSpan {
  id: string;
  parentId?: string | null;
  name: string;
  kind?: SpanKind;
  model?: string | null;
  provider?: string | null;
  startTime: number;
  endTime?: number | null;
  ttftMs?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  tokensEstimated?: boolean;
  costUsd?: number | null;
  status?: Status;
  errorMessage?: string | null;
  streaming?: boolean;
  tags?: string[];
  metadata?: Record<string, unknown>;
  prompt?: unknown;
  response?: unknown;
}

export interface IngestPayload {
  trace: {
    id: string;
    name: string;
    tags?: string[];
    metadata?: Record<string, unknown>;
  };
  spans: IngestSpan[];
}
