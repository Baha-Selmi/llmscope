import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { Status, TraceFilters, TraceSummary } from '@api/types';
import { api } from '../api';
import { EmptyState, ErrorBox, EstimatedMark, PageHeader, Skeleton, StatusBadge, Tag } from '../components/ui';
import { formatCost, formatMs, formatNumber, formatRelative } from '../lib/format';
import { useAsync, useDebounced, useHotkeys, useLiveTraces } from '../lib/hooks';

const PAGE = 50;

function filtersFromParams(p: URLSearchParams): TraceFilters {
  const n = (k: string) => {
    const v = p.get(k);
    return v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined;
  };
  const status = p.get('status');
  return {
    q: p.get('q') ?? undefined,
    model: p.get('model') ?? undefined,
    tag: p.get('tag') ?? undefined,
    status: status === 'ok' || status === 'error' ? status : undefined,
    minLatency: n('minLatency'),
    minCost: n('minCost'),
  };
}

function matches(t: TraceSummary, f: TraceFilters): boolean {
  if (f.model && t.model !== f.model) return false;
  if (f.status && t.status !== f.status) return false;
  if (f.tag && !t.tags.includes(f.tag)) return false;
  if (f.minLatency != null && (t.latencyMs ?? 0) < f.minLatency) return false;
  if (f.minCost != null && (t.costUsd ?? 0) < f.minCost) return false;
  if (f.q) {
    const q = f.q.toLowerCase();
    if (![t.name, t.model ?? '', t.errorMessage ?? '', t.id].some((s) => s.toLowerCase().includes(q))) return false;
  }
  return true;
}

export function Traces() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [search, setSearch] = useState(params.get('q') ?? '');
  const debounced = useDebounced(search, 250);
  const searchRef = useRef<HTMLInputElement>(null);
  const filters = useMemo(() => filtersFromParams(params), [params]);
  const [items, setItems] = useState<TraceSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [paused, setPaused] = useState(false);
  const [selected, setSelected] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const facets = useAsync(() => api.facets(), 'facets');
  const key = JSON.stringify(filters);
  const list = useAsync(() => api.traces({ ...filters, limit: PAGE }), key);

  useEffect(() => {
    if (list.data) {
      setItems(list.data.items);
      setTotal(list.data.total);
      setSelected(0);
    }
  }, [list.data]);

  useEffect(() => {
    if ((params.get('q') ?? '') === debounced) return;
    const next = new URLSearchParams(params);
    if (debounced) next.set('q', debounced);
    else next.delete('q');
    setParams(next, { replace: true });
  }, [debounced, params, setParams]);

  useLiveTraces((t) => {
    if (t === null) {
      setItems([]);
      setTotal(0);
      return;
    }
    if (paused || !matches(t, filters)) return;
    setItems((prev) => [t, ...prev.filter((p) => p.id !== t.id)].slice(0, 500));
    setTotal((n) => n + 1);
    setFresh((s) => new Set(s).add(t.id));
    setTimeout(() => setFresh((s) => {
      const n = new Set(s);
      n.delete(t.id);
      return n;
    }), 1700);
  });

  const setFilter = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };

  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const r = await api.traces({ ...filters, limit: PAGE, offset: items.length });
      setItems((prev) => [...prev, ...r.items.filter((i) => !prev.some((p) => p.id === i.id))]);
      setTotal(r.total);
    } finally {
      setLoadingMore(false);
    }
  };

  useHotkeys({
    '/': (e) => {
      e.preventDefault();
      searchRef.current?.focus();
    },
    j: () => setSelected((s) => Math.min(s + 1, items.length - 1)),
    k: () => setSelected((s) => Math.max(s - 1, 0)),
    Enter: () => {
      const t = items[selected];
      if (t) navigate(`/traces/${t.id}`);
    },
  });

  useEffect(() => {
    document.querySelector(`[data-row="${selected}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const active = Object.values(filters).some((v) => v !== undefined && v !== '');

  return (
    <>
      <PageHeader
        title="Traces"
        subtitle={<span className="num">{formatNumber(total)} traces{active ? ' match these filters' : ''}</span>}
        actions={
          <button className="btn" onClick={() => setPaused((p) => !p)} aria-pressed={paused}>
            <span className={`h-2 w-2 rounded-full ${paused ? 'bg-slate-400' : 'animate-pulse bg-emerald-500'}`} aria-hidden />
            {paused ? 'Paused' : 'Live'}
          </button>
        }
      />

      <div className="card mb-3 flex flex-wrap gap-2 p-3 [&>select]:min-w-[130px] [&>select]:flex-[1_1_130px] [&>select]:w-auto" role="search">
        <div className="relative min-w-[220px] flex-[3_1_260px]">
          <label htmlFor="q" className="sr-only">Search</label>
          <input id="q" ref={searchRef} className="input pr-8" placeholder="Search prompts, responses, names…" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && e.currentTarget.blur()} />
          <span className="kbd absolute right-2 top-1/2 -translate-y-1/2" aria-hidden>/</span>
        </div>
        <select aria-label="Model" className="input" value={filters.model ?? ''} onChange={(e) => setFilter('model', e.target.value)}>
          <option value="">All models</option>
          {facets.data?.models.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
        <select aria-label="Status" className="input" value={filters.status ?? ''} onChange={(e) => setFilter('status', e.target.value as Status | '')}>
          <option value="">Any status</option>
          <option value="ok">ok</option>
          <option value="error">error</option>
        </select>
        <select aria-label="Tag" className="input" value={filters.tag ?? ''} onChange={(e) => setFilter('tag', e.target.value)}>
          <option value="">Any tag</option>
          {facets.data?.tags.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <select aria-label="Minimum latency" className="input" value={params.get('minLatency') ?? ''} onChange={(e) => setFilter('minLatency', e.target.value)}>
          <option value="">Any latency</option>
          <option value="1000">≥ 1 s</option>
          <option value="3000">≥ 3 s</option>
          <option value="10000">≥ 10 s</option>
        </select>
        <select aria-label="Minimum cost" className="input" value={params.get('minCost') ?? ''} onChange={(e) => setFilter('minCost', e.target.value)}>
          <option value="">Any cost</option>
          <option value="0.001">≥ $0.001</option>
          <option value="0.01">≥ $0.01</option>
          <option value="0.1">≥ $0.10</option>
        </select>
        <button className="btn" disabled={!active && !search} onClick={() => { setSearch(''); setParams(new URLSearchParams(), { replace: true }); }}>Clear</button>
      </div>

      {list.error && <ErrorBox error={list.error} onRetry={list.reload} />}
      {!list.data && !list.error && (
        <div className="card space-y-2 p-3">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-9" />)}</div>
      )}
      {list.data && items.length === 0 && (
        <EmptyState title={active ? 'No traces match these filters' : 'No traces yet'}>
          {active ? 'Try widening the filters or clearing the search.' : 'Send a request through the proxy or the SDK and it will appear here instantly.'}
        </EmptyState>
      )}
      {items.length > 0 && (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm [&_td]:whitespace-nowrap" aria-label="Traces">
              <thead>
                <tr className="label border-b border-black/[0.06] text-left dark:border-white/[0.06]">
                  <th className="px-4 py-2.5 font-medium">Name</th>
                  <th className="px-2 py-2.5 font-medium">Model</th>
                  <th className="px-2 py-2.5 font-medium">Status</th>
                  <th className="px-2 py-2.5 text-right font-medium">Latency</th>
                  <th className="px-2 py-2.5 text-right font-medium">TTFT</th>
                  <th className="px-2 py-2.5 text-right font-medium">Tokens</th>
                  <th className="px-2 py-2.5 text-right font-medium">Cost</th>
                  <th className="px-4 py-2.5 text-right font-medium">When</th>
                </tr>
              </thead>
              <tbody>
                {items.map((t, i) => (
                  <tr
                    key={t.id}
                    data-row={i}
                    data-testid="trace-row"
                    aria-selected={i === selected}
                    tabIndex={0}
                    onClick={() => navigate(`/traces/${t.id}`)}
                    onKeyDown={(e) => e.key === 'Enter' && navigate(`/traces/${t.id}`)}
                    onFocus={() => setSelected(i)}
                    className={`cursor-pointer border-b border-black/[0.04] last:border-0 hover:bg-black/[0.02] dark:border-white/[0.04] dark:hover:bg-white/[0.03] ${i === selected ? 'bg-cyan-50/60 dark:bg-cyan-400/[0.06]' : ''} ${fresh.has(t.id) ? 'animate-flash' : ''}`}
                  >
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-2">
                        <span className="font-medium">{t.name}</span>
                        {t.spanCount > 1 && <span className="text-xs muted">{t.spanCount} spans</span>}
                        {t.tags.slice(0, 3).map((tag) => <Tag key={tag}>{tag}</Tag>)}
                      </div>
                      {t.errorMessage && <div className="mt-0.5 max-w-md truncate text-xs text-red-700 dark:text-red-300">{t.errorMessage}</div>}
                    </td>
                    <td className="px-2 py-2.5 font-mono text-xs">{t.model ?? <span className="muted">—</span>}</td>
                    <td className="px-2 py-2.5"><StatusBadge status={t.status} /></td>
                    <td className={`num px-2 py-2.5 text-right ${(t.latencyMs ?? 0) > 10_000 ? 'font-semibold text-amber-700 dark:text-amber-300' : ''}`}>{formatMs(t.latencyMs)}</td>
                    <td className="num px-2 py-2.5 text-right muted">{formatMs(t.ttftMs)}</td>
                    <td className="num px-2 py-2.5 text-right">
                      {t.inputTokens == null && t.outputTokens == null ? '—' : `${formatNumber(t.inputTokens)} / ${formatNumber(t.outputTokens)}`}
                      {t.tokensEstimated && <EstimatedMark />}
                    </td>
                    <td className="num px-2 py-2.5 text-right">{formatCost(t.costUsd)}</td>
                    <td className="num px-4 py-2.5 text-right text-xs muted" title={new Date(t.startTime).toLocaleString()}>{formatRelative(t.startTime)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {items.length < total && (
            <div className="border-t border-black/[0.06] p-3 text-center dark:border-white/[0.06]">
              <button className="btn" onClick={() => void loadMore()} disabled={loadingMore}>{loadingMore ? 'Loading…' : `Load more (${formatNumber(total - items.length)} remaining)`}</button>
            </div>
          )}
        </div>
      )}
      <p className="mt-3 text-xs muted">
        <span className="kbd">j</span> <span className="kbd">k</span> to move, <span className="kbd">Enter</span> to open, <span className="kbd">/</span> to search. <EstimatedMark /> marks estimated token counts.
      </p>
    </>
  );
}
