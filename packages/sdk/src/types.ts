// Wire format for POST /api/ingest. Mirrors packages/collector/src/types.ts (kept separate so the SDK has no runtime deps).
export type SpanKind = 'llm' | 'agent' | 'tool' | 'retrieval' | 'chain' | 'custom';
export type Status = 'ok' | 'error';

export interface IngestSpan {
  id: string;
  parentId: string | null;
  name: string;
  kind: SpanKind;
  model?: string | null;
  provider?: string | null;
  startTime: number;
  endTime: number | null;
  ttftMs?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  status: Status;
  errorMessage?: string | null;
  streaming?: boolean;
  tags?: string[];
  metadata?: Record<string, unknown>;
  prompt?: unknown;
  response?: unknown;
}

export interface IngestPayload {
  trace: { id: string; name: string; tags?: string[]; metadata?: Record<string, unknown> };
  spans: IngestSpan[];
}
