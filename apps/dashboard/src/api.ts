import type {
  Facets, Health, PricingTable, ReplayRequest, ReplayResponse, Settings, Stats, StatsRange,
  SpanRecord, TraceDetail, TraceFilters, TraceListResponse, UpstreamInfo, RedactionSettings,
} from '@api/types';

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { ...(init?.body ? { 'content-type': 'application/json' } : {}), ...init?.headers } });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = (await res.json()) as { error?: unknown };
      if (typeof j.error === 'string') msg = j.error;
      else if (j.error && typeof j.error === 'object' && 'message' in j.error) msg = String((j.error as { message: unknown }).message);
    } catch {
      /* not json */
    }
    throw new ApiError(msg, res.status);
  }
  return (await res.json()) as T;
}

function qs(f: TraceFilters): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

export interface SettingsPatch {
  redaction?: Partial<RedactionSettings>;
  retentionDays?: number | null;
}

export const api = {
  health: () => req<Health>('/api/health'),
  traces: (f: TraceFilters) => req<TraceListResponse>(`/api/traces${qs(f)}`),
  trace: (id: string) => req<TraceDetail>(`/api/traces/${encodeURIComponent(id)}`),
  span: (id: string) => req<SpanRecord>(`/api/spans/${encodeURIComponent(id)}`),
  clear: () => req<{ ok: boolean }>('/api/traces', { method: 'DELETE' }),
  stats: (range: StatsRange) => req<Stats>(`/api/stats?range=${range}`),
  facets: () => req<Facets>('/api/facets'),
  settings: () => req<Settings>('/api/settings'),
  saveSettings: (patch: SettingsPatch) => req<Settings>('/api/settings', { method: 'PUT', body: JSON.stringify(patch) }),
  pricing: () => req<PricingTable>('/api/pricing'),
  savePricing: (t: PricingTable) => req<PricingTable>('/api/pricing', { method: 'PUT', body: JSON.stringify(t) }),
  upstreams: () => req<UpstreamInfo[]>('/api/upstreams'),
  replay: (r: ReplayRequest) => req<ReplayResponse>('/api/replay', { method: 'POST', body: JSON.stringify(r) }),
};
