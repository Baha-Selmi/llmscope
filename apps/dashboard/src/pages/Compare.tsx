import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { ProviderName, ReplayResponse, SpanRecord } from '@api/types';
import { api } from '../api';
import { EmptyState, ErrorBox, EstimatedMark, PageHeader, Skeleton, StatusBadge } from '../components/ui';
import { formatCost, formatMs, formatNumber, formatRelative } from '../lib/format';
import { useAsync } from '../lib/hooks';

function textOf(response: unknown): string | null {
  if (typeof response === 'object' && response !== null && typeof (response as { text?: unknown }).text === 'string') return (response as { text: string }).text;
  return response == null ? null : JSON.stringify(response, null, 2);
}

function Delta({ a, b, format, lowerIsBetter = true }: { a: number | null; b: number | null; format: (n: number) => string; lowerIsBetter?: boolean }) {
  if (a == null || b == null || a === 0) return null;
  const pct = ((b - a) / a) * 100;
  if (Math.abs(pct) < 1) return <span className="text-xs muted">same</span>;
  const better = lowerIsBetter ? pct < 0 : pct > 0;
  return (
    <span className={`text-xs font-medium ${better ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`} title={`${format(a)} → ${format(b)}`}>
      {pct > 0 ? '▲' : '▼'} {Math.abs(pct).toFixed(0)}%
    </span>
  );
}

function Side({ title, subtitle, status, text, error, metrics }: { title: string; subtitle: ReactNode; status: 'ok' | 'error'; text: string | null; error: string | null; metrics: ReactNode }) {
  return (
    <section className="card flex min-w-0 flex-col p-4" aria-label={title}>
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        <StatusBadge status={status} />
      </div>
      <div className="mt-0.5 text-xs muted">{subtitle}</div>
      <div className="mt-3 grid grid-cols-2 gap-3 whitespace-nowrap rounded-lg border border-black/[0.06] p-3 text-sm 2xl:grid-cols-4 dark:border-white/[0.06]">{metrics}</div>
      {error && <div role="alert" className="mt-3 rounded-lg bg-red-50 p-3 font-mono text-xs text-red-900 dark:bg-red-500/10 dark:text-red-200">{error}</div>}
      <div className="mt-3 flex-1 whitespace-pre-wrap break-words rounded-lg bg-black/[0.02] p-3 text-sm leading-relaxed dark:bg-white/[0.03]" data-testid="compare-output">
        {text ?? <span className="muted">(no output)</span>}
      </div>
    </section>
  );
}

function M({ label, children }: { label: string; children: ReactNode }) {
  return <div><div className="label">{label}</div><div className="num mt-0.5 font-medium">{children}</div></div>;
}

function SpanPicker({ onPick }: { onPick: (spanId: string) => void }) {
  const recent = useAsync(() => api.traces({ limit: 25 }), 'recent');
  const [busy, setBusy] = useState<string | null>(null);
  if (recent.error) return <ErrorBox error={recent.error} onRetry={recent.reload} />;
  if (!recent.data) return <Skeleton className="h-64" />;
  const items = recent.data.items.filter((t) => t.model);
  if (items.length === 0) return <EmptyState title="Nothing to compare yet">Record an LLM call first, then replay it against another model here.</EmptyState>;
  return (
    <section className="card p-2" aria-label="Pick a call to replay">
      <h2 className="label px-2 py-2">Pick a recent call to replay</h2>
      <ul>
        {items.map((t) => (
          <li key={t.id}>
            <button
              className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-sm hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
              disabled={busy !== null}
              onClick={async () => {
                setBusy(t.id);
                const d = await api.trace(t.id);
                const llm = d.spans.find((s) => s.kind === 'llm' && s.prompt != null);
                setBusy(null);
                if (llm) onPick(llm.id);
              }}
            >
              <span className="font-medium">{t.name}</span>
              <span className="font-mono text-xs muted">{t.model}</span>
              <StatusBadge status={t.status} />
              <span className="ml-auto text-xs muted">{busy === t.id ? 'Loading…' : formatRelative(t.startTime)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Compare() {
  const [params, setParams] = useSearchParams();
  const spanId = params.get('span');
  const upstreams = useAsync(() => api.upstreams(), 'upstreams');
  const pricing = useAsync(() => api.pricing(), 'pricing');
  const facets = useAsync(() => api.facets(), 'facets');
  const [original, setOriginal] = useState<SpanRecord | null>(null);
  const [loadErr, setLoadErr] = useState<Error | null>(null);
  const [model, setModel] = useState('');
  const [provider, setProvider] = useState<ProviderName | ''>('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ReplayResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setResult(null);
    setOriginal(null);
    setLoadErr(null);
    if (!spanId) return;
    api.span(spanId).then(setOriginal, (e: unknown) =>
      setLoadErr(e instanceof Error && e.message.includes('not found') ? new Error('That call could not be found. It may have been deleted.') : e instanceof Error ? e : new Error('Failed to load')),
    );
  }, [spanId]);

  useEffect(() => {
    const def = upstreams.data?.find((u) => u.isDefault);
    if (def && !provider) setProvider(def.provider);
  }, [upstreams.data, provider]);

  const modelOptions = useMemo(() => {
    const s = new Set<string>([...(facets.data?.models ?? []), ...Object.keys(pricing.data?.models ?? {})]);
    return [...s].filter((m) => !m.endsWith('-')).sort();
  }, [facets.data, pricing.data]);

  const run = async () => {
    if (!original || !model.trim()) return;
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      setResult(await api.replay({ spanId: original.id, model: model.trim(), ...(provider ? { provider } : {}) }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Replay failed');
    } finally {
      setRunning(false);
    }
  };

  const r = result?.replay;
  return (
    <>
      <PageHeader title="Compare" subtitle="Replay a recorded call against another model and compare outputs side by side." />
      {!spanId && <SpanPicker onPick={(id) => setParams({ span: id })} />}
      {spanId && loadErr && <ErrorBox error={loadErr} />}
      {spanId && !original && !loadErr && <Skeleton className="h-40" />}
      {original && (
        <div className="space-y-3">
          <form
            className="card flex flex-wrap items-end gap-3 p-4"
            onSubmit={(e) => {
              e.preventDefault();
              void run();
            }}
          >
            <div className="text-sm">
              <div className="label">Original</div>
              <div className="mt-1 font-mono text-xs">{original.model} <span className="muted">· {original.provider}</span></div>
            </div>
            <span className="pb-1 text-lg muted" aria-hidden>→</span>
            <label className="block min-w-[220px] flex-1">
              <span className="label">Replay with model</span>
              <input className="input mt-1 font-mono" list="model-options" placeholder="e.g. gpt-4o-mini" value={model} onChange={(e) => setModel(e.target.value)} required />
              <datalist id="model-options">{modelOptions.map((m) => <option key={m} value={m} />)}</datalist>
            </label>
            <label className="block">
              <span className="label">Provider</span>
              <select className="input mt-1" value={provider} onChange={(e) => setProvider(e.target.value as ProviderName)}>
                {(upstreams.data ?? []).map((u) => (
                  <option key={u.provider} value={u.provider}>{u.provider}{u.isDefault ? ' (default)' : ''}{u.provider !== 'mock' && u.provider !== 'ollama' && !u.hasKey ? ' – no key' : ''}</option>
                ))}
              </select>
            </label>
            <button className="btn btn-primary" disabled={running || !model.trim()}>{running ? 'Running…' : 'Run replay'}</button>
            <Link className="btn" to="/compare">Pick another call</Link>
          </form>
          <p className="text-xs muted">Replays send the stored (redacted) prompt to the selected upstream and are recorded as new traces tagged <code>replay</code>.</p>
          {error && <ErrorBox error={new Error(error)} />}

          <div className="grid gap-3 lg:grid-cols-2">
            <Side
              title="Original"
              subtitle={<span className="font-mono">{original.model}</span>}
              status={original.status}
              text={textOf(original.response)}
              error={original.errorMessage}
              metrics={<>
                <M label="Latency">{formatMs(original.latencyMs)}</M>
                <M label="In">{formatNumber(original.inputTokens)}{original.tokensEstimated && <EstimatedMark />}</M>
                <M label="Out">{formatNumber(original.outputTokens)}{original.tokensEstimated && <EstimatedMark />}</M>
                <M label="Cost">{formatCost(original.costUsd, { precise: true })}</M>
              </>}
            />
            {r ? (
              <Side
                title="Replay"
                subtitle={<><span className="font-mono">{r.model}</span> · {r.provider} · <Link className="underline" to={`/traces/${r.traceId}`}>view trace</Link></>}
                status={r.status}
                text={r.text}
                error={r.errorMessage}
                metrics={<>
                  <M label="Latency"><span className="flex items-center gap-1.5">{formatMs(r.latencyMs)} <Delta a={original.latencyMs} b={r.latencyMs} format={formatMs} /></span></M>
                  <M label="In">{formatNumber(r.inputTokens)}{r.tokensEstimated && <EstimatedMark />}</M>
                  <M label="Out"><span className="flex items-center gap-1.5">{formatNumber(r.outputTokens)}{r.tokensEstimated && <EstimatedMark />}</span></M>
                  <M label="Cost"><span className="flex items-center gap-1.5">{formatCost(r.costUsd, { precise: true })} <Delta a={original.costUsd} b={r.costUsd} format={(n) => formatCost(n, { precise: true })} /></span></M>
                </>}
              />
            ) : (
              <section className="card flex items-center justify-center p-8 text-sm muted" aria-label="Replay">
                {running ? 'Waiting for the upstream…' : 'Choose a model and run the replay to see its output here.'}
              </section>
            )}
          </div>
        </div>
      )}
    </>
  );
}
