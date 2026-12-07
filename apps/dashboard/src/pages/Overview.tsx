import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { Stats, StatsRange } from '@api/types';
import { api } from '../api';
import { EmptyState, ErrorBox, PageHeader, Segmented, Skeleton } from '../components/ui';
import { formatBucket, formatCost, formatMs, formatNumber, formatPercent } from '../lib/format';
import { useAsync, useLiveTraces, useThrottled } from '../lib/hooks';
import { useChartColors } from '../lib/theme';

const RANGES: { value: StatsRange; label: string }[] = [
  { value: '24h', label: '24h' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'all', label: 'All' },
];

function Tile({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: 'bad' }) {
  return (
    <div className="card p-4">
      <div className="label">{label}</div>
      <div className={`num mt-1.5 text-2xl font-semibold tracking-tight ${tone === 'bad' ? 'text-red-700 dark:text-red-300' : ''}`}>{value}</div>
      {hint && <div className="mt-0.5 text-xs muted">{hint}</div>}
    </div>
  );
}

interface TipRow {
  label: string;
  value: string;
  color?: string;
}

function ChartTip({ title, rows }: { title: string; rows: TipRow[] }) {
  return (
    <div className="rounded-lg border border-black/10 bg-white px-3 py-2 text-xs shadow-lg dark:border-white/10 dark:bg-[#1b1f25]">
      <div className="mb-1 font-medium">{title}</div>
      {rows.map((r) => (
        <div key={r.label} className="flex items-center gap-2">
          {r.color && <span className="h-2 w-2 rounded-sm" style={{ background: r.color }} aria-hidden />}
          <span className="muted">{r.label}</span>
          <span className="num ml-auto pl-4 font-medium">{r.value}</span>
        </div>
      ))}
    </div>
  );
}

type Point = Stats['costOverTime'][number];
interface TipProps<T> {
  active?: boolean;
  payload?: { payload?: T }[];
}

function ChartCard({ title, subtitle, children, className = '' }: { title: string; subtitle?: string; children: ReactNode; className?: string }) {
  return (
    <section className={`card p-4 ${className}`} aria-label={title}>
      <h2 className="text-sm font-semibold">{title}</h2>
      {subtitle && <p className="text-xs muted">{subtitle}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

function QuickStart() {
  return (
    <EmptyState title="No LLM calls recorded yet">
      <p>Point any OpenAI-compatible client at the collector, or use the SDK. Calls appear here live.</p>
      <pre className="mt-4 overflow-x-auto rounded-lg bg-[#0f1216] p-3 text-left font-mono text-xs leading-relaxed text-slate-200">{`# Proxy mode
export OPENAI_BASE_URL=${location.origin}/v1

# SDK mode
import { wrap } from '@llmscope/sdk';
const openai = wrap(new OpenAI());`}</pre>
      <p className="mt-3">Or restart with <code className="kbd">npx llmscope --demo</code> to explore sample data.</p>
    </EmptyState>
  );
}

export function Overview() {
  const [range, setRange] = useState<StatsRange>('7d');
  const stats = useAsync(() => api.stats(range), range);
  const c = useChartColors();
  const refresh = useThrottled(stats.reload, 4000);
  useLiveTraces(refresh);
  const s = stats.data;
  const bucket = s?.bucket ?? 'day';
  const maxModels = 8;
  const models = s ? s.callsPerModel.slice(0, maxModels) : [];
  const tick = { fill: c.tick, fontSize: 11 };

  return (
    <>
      <PageHeader
        title="Overview"
        subtitle="Model calls captured by the proxy and SDK"
        actions={<Segmented label="Time range" value={range} options={RANGES} onChange={setRange} />}
      />
      {stats.error && !s && <ErrorBox error={stats.error} onRetry={stats.reload} />}
      {!s && !stats.error && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
          {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-[86px]" />)}
          <Skeleton className="col-span-2 h-72 lg:col-span-4" />
          <Skeleton className="col-span-2 h-72" />
        </div>
      )}
      {s && s.totalCalls === 0 && <QuickStart />}
      {s && s.totalCalls > 0 && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6" data-testid="kpis">
            <Tile label="Calls" value={formatNumber(s.totalCalls)} hint={`${formatNumber(s.totalTraces)} traces`} />
            <Tile label="Total cost" value={formatCost(s.totalCostUsd)} hint="placeholder pricing" />
            <Tile label="Error rate" value={formatPercent(s.errorRate)} tone={s.errorRate > 0.05 ? 'bad' : undefined} hint={`${Math.round(s.errorRate * s.totalCalls)} failed`} />
            <Tile label="p50 latency" value={formatMs(s.p50LatencyMs)} />
            <Tile label="p95 latency" value={formatMs(s.p95LatencyMs)} />
            <Tile label="Tokens" value={formatNumber(s.inputTokens + s.outputTokens)} hint={`${formatNumber(s.inputTokens)} in · ${formatNumber(s.outputTokens)} out`} />
          </div>

          <div className="grid gap-3 lg:grid-cols-3">
            <ChartCard title="Cost over time" subtitle={`USD per ${bucket}`} className="lg:col-span-2">
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={s.costOverTime} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="costFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={c.series} stopOpacity={0.28} />
                        <stop offset="100%" stopColor={c.series} stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid vertical={false} stroke={c.grid} />
                    <XAxis dataKey="t" tickFormatter={(t: number) => formatBucket(t, bucket)} tick={tick} stroke={c.axis} tickLine={false} minTickGap={28} />
                    <YAxis tickFormatter={(v: number) => (v > 0 && v < 1 ? `$${Number(v.toFixed(3))}` : formatCost(v))} tick={tick} stroke={c.axis} axisLine={false} tickLine={false} width={64} />
                    <Tooltip
                      cursor={{ stroke: c.axis, strokeDasharray: '3 3' }}
                      content={({ active, payload }: TipProps<Point>) => {
                        const p = payload?.[0]?.payload;
                        if (!active || !p) return null;
                        return <ChartTip title={formatBucket(p.t, bucket)} rows={[{ label: 'Cost', value: formatCost(p.cost, { precise: true }), color: c.series }, { label: 'Calls', value: formatNumber(p.calls) }]} />;
                      }}
                    />
                    <Area type="monotone" dataKey="cost" stroke={c.series} strokeWidth={2} fill="url(#costFill)" activeDot={{ r: 4, stroke: c.surface, strokeWidth: 2 }} isAnimationActive={false} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </ChartCard>

            <ChartCard title="Calls per model" subtitle={s.callsPerModel.length > maxModels ? `Top ${maxModels} of ${s.callsPerModel.length}` : 'All models in range'}>
              <div style={{ height: Math.max(160, models.length * 34 + 24) }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={models} layout="vertical" margin={{ top: 0, right: 12, left: 0, bottom: 0 }} barCategoryGap={6}>
                    <CartesianGrid horizontal={false} stroke={c.grid} />
                    <XAxis type="number" tick={tick} stroke={c.axis} tickLine={false} allowDecimals={false} />
                    <YAxis type="category" dataKey="model" tick={tick} width={118} axisLine={false} tickLine={false} />
                    <Tooltip
                      cursor={{ fill: c.cursor }}
                      content={({ active, payload }: TipProps<Stats['callsPerModel'][number]>) => {
                        const m = payload?.[0]?.payload;
                        if (!active || !m) return null;
                        return <ChartTip title={m.model} rows={[{ label: 'Calls', value: formatNumber(m.calls), color: c.series }, { label: 'Cost', value: formatCost(m.cost) }, { label: 'Errors', value: `${m.errors} (${formatPercent(m.calls ? m.errors / m.calls : 0)})` }]} />;
                      }}
                    />
                    <Bar dataKey="calls" fill={c.series} radius={[0, 4, 4, 0]} maxBarSize={22} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </ChartCard>
          </div>

          <div className="grid gap-3 lg:grid-cols-3">
            <ChartCard title="Requests over time" subtitle={`Calls per ${bucket}, failed calls stacked in red`} className="lg:col-span-2">
              <div className="mb-2 flex gap-4 text-xs muted" aria-hidden>
                <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: c.series }} />Succeeded</span>
                <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: c.error }} />Failed</span>
              </div>
              <div className="h-48">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={s.costOverTime.map((p) => ({ ...p, ok: p.calls - p.errors }))} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                    <CartesianGrid vertical={false} stroke={c.grid} />
                    <XAxis dataKey="t" tickFormatter={(t: number) => formatBucket(t, bucket)} tick={tick} stroke={c.axis} tickLine={false} minTickGap={28} />
                    <YAxis tick={tick} stroke={c.axis} axisLine={false} tickLine={false} width={40} allowDecimals={false} />
                    <Tooltip
                      cursor={{ fill: c.cursor }}
                      content={({ active, payload }: TipProps<Point>) => {
                        const p = payload?.[0]?.payload;
                        if (!active || !p) return null;
                        return <ChartTip title={formatBucket(p.t, bucket)} rows={[{ label: 'Succeeded', value: formatNumber(p.calls - p.errors), color: c.series }, { label: 'Failed', value: formatNumber(p.errors), color: c.error }]} />;
                      }}
                    />
                    <Bar dataKey="ok" stackId="a" fill={c.series} stroke={c.surface} strokeWidth={1} isAnimationActive={false} />
                    <Bar dataKey="errors" stackId="a" fill={c.error} stroke={c.surface} strokeWidth={1} radius={[3, 3, 0, 0]} isAnimationActive={false} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </ChartCard>

            <section className="card overflow-hidden" aria-label="Models table">
              <h2 className="px-4 pt-4 text-sm font-semibold">Models</h2>
              <div className="overflow-x-auto">
                <table className="mt-2 w-full text-sm">
                  <thead>
                    <tr className="label text-left">
                      <th className="px-4 py-2 font-medium">Model</th>
                      <th className="px-2 py-2 text-right font-medium">Calls</th>
                      <th className="px-2 py-2 text-right font-medium">Errors</th>
                      <th className="px-4 py-2 text-right font-medium">Cost</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.callsPerModel.map((m) => (
                      <tr key={m.model} className="border-t border-black/[0.06] dark:border-white/[0.06]">
                        <td className="px-4 py-2">
                          <Link className="whitespace-nowrap font-mono text-xs hover:underline" to={`/traces?model=${encodeURIComponent(m.model)}`}>{m.model}</Link>
                        </td>
                        <td className="num px-2 py-2 text-right">{formatNumber(m.calls)}</td>
                        <td className="num px-2 py-2 text-right">{formatPercent(m.calls ? m.errors / m.calls : 0)}</td>
                        <td className="num px-4 py-2 text-right">{formatCost(m.cost)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </div>
      )}
    </>
  );
}
