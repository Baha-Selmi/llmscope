import { useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { ChatMessage, SpanRecord, TraceDetail } from '@api/types';
import { api } from '../api';
import { CopyButton, EmptyState, ErrorBox, EstimatedMark, KindBadge, Skeleton, StatusBadge, Tag } from '../components/ui';
import { formatCost, formatDateTime, formatMs, formatNumber } from '../lib/format';
import { useAsync, useHotkeys } from '../lib/hooks';

interface Node {
  span: SpanRecord;
  depth: number;
}

/** Depth-first order of the span tree; orphans are treated as roots. */
export function flattenTree(spans: SpanRecord[]): Node[] {
  const ids = new Set(spans.map((s) => s.id));
  const children = new Map<string | null, SpanRecord[]>();
  for (const s of spans) {
    const parent = s.parentId && ids.has(s.parentId) ? s.parentId : null;
    const list = children.get(parent) ?? [];
    list.push(s);
    children.set(parent, list);
  }
  const out: Node[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const s of (children.get(parent) ?? []).sort((a, b) => a.startTime - b.startTime)) {
      out.push({ span: s, depth });
      walk(s.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

function isPrompt(v: unknown): v is { messages: ChatMessage[]; system?: string; params?: Record<string, unknown> } {
  return typeof v === 'object' && v !== null && Array.isArray((v as { messages?: unknown }).messages);
}
function isResponse(v: unknown): v is { text: string; finishReason?: string } {
  return typeof v === 'object' && v !== null && typeof (v as { text?: unknown }).text === 'string';
}

function Json({ value }: { value: unknown }) {
  const text = JSON.stringify(value, null, 2);
  return (
    <div className="relative">
      <div className="absolute right-1 top-1"><CopyButton text={text} /></div>
      <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-black/[0.03] p-3 pr-14 font-mono text-xs leading-relaxed dark:bg-white/[0.04]">{text}</pre>
    </div>
  );
}

const ROLE_STYLE: Record<string, string> = {
  system: 'border-violet-300 dark:border-violet-400/40',
  user: 'border-cyan-300 dark:border-cyan-400/40',
  assistant: 'border-emerald-300 dark:border-emerald-400/40',
  tool: 'border-amber-300 dark:border-amber-400/40',
};

function Message({ role, content }: ChatMessage) {
  return (
    <div className={`rounded-lg border-l-2 bg-black/[0.02] px-3 py-2 dark:bg-white/[0.03] ${ROLE_STYLE[role] ?? 'border-slate-300'}`}>
      <div className="label mb-1">{role}</div>
      <div className="whitespace-pre-wrap break-words text-sm leading-relaxed">{content || <span className="muted">(empty)</span>}</div>
    </div>
  );
}

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between"><h3 className="label">{title}</h3>{action}</div>
      {children}
    </section>
  );
}

function Metric({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <div className="label">{label}</div>
      <div className="num mt-0.5 text-sm font-medium">{value}</div>
    </div>
  );
}

function SpanPanel({ span }: { span: SpanRecord }) {
  const prompt = span.prompt;
  const response = span.response;
  const pricePerCall = span.costUsd;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <KindBadge kind={span.kind} />
        <h2 className="text-base font-semibold">{span.name}</h2>
        <StatusBadge status={span.status} />
        {span.streaming && <Tag>streaming</Tag>}
        {span.kind === 'llm' && (
          <Link className="btn btn-primary ml-auto px-2.5 py-1 text-xs" to={`/compare?span=${span.id}`}>Compare with another model →</Link>
        )}
      </div>

      <div className="grid grid-cols-2 gap-4 rounded-lg border border-black/[0.06] p-3 sm:grid-cols-4 dark:border-white/[0.06]">
        <Metric label="Model" value={<span className="font-mono text-xs">{span.model ?? '—'}{span.provider ? <span className="muted"> · {span.provider}</span> : null}</span>} />
        <Metric label="Latency" value={formatMs(span.latencyMs)} />
        <Metric label="TTFT" value={formatMs(span.ttftMs)} />
        <Metric label="Started" value={<span className="text-xs">{formatDateTime(span.startTime)}</span>} />
        <Metric label="Input tokens" value={<>{formatNumber(span.inputTokens)}{span.tokensEstimated && <EstimatedMark />}</>} />
        <Metric label="Output tokens" value={<>{formatNumber(span.outputTokens)}{span.tokensEstimated && <EstimatedMark />}</>} />
        <Metric label="Cost" value={formatCost(pricePerCall, { precise: true })} />
        <Metric label="Tokens / s" value={span.outputTokens && span.latencyMs ? Math.round((span.outputTokens / span.latencyMs) * 1000) : '—'} />
      </div>
      {span.kind === 'llm' && span.costUsd == null && span.model && (
        <p className="text-xs muted">No price for <code>{span.model}</code> in the pricing table — add one in <Link className="underline" to="/settings">Settings</Link>.</p>
      )}

      {span.errorMessage && (
        <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-900 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-200">
          <div className="font-medium">Error</div>
          <div className="mt-1 whitespace-pre-wrap break-words font-mono text-xs">{span.errorMessage}</div>
        </div>
      )}

      {prompt != null && (
        <Section title={isPrompt(prompt) ? 'Prompt' : 'Input'}>
          {isPrompt(prompt) ? (
            <div className="space-y-2">
              {prompt.system && <Message role="system" content={prompt.system} />}
              {prompt.messages.map((m, i) => <Message key={i} {...m} />)}
              {prompt.params && Object.keys(prompt.params).length > 0 && (
                <details className="text-xs">
                  <summary className="cursor-pointer muted">Request parameters</summary>
                  <div className="mt-2"><Json value={prompt.params} /></div>
                </details>
              )}
            </div>
          ) : <Json value={prompt} />}
        </Section>
      )}

      {response != null && (
        <Section title={isResponse(response) ? 'Response' : 'Output'} action={isResponse(response) && response.finishReason ? <span className="text-xs muted">finish: {response.finishReason}</span> : undefined}>
          {isResponse(response) ? <Message role="assistant" content={response.text} /> : <Json value={response} />}
        </Section>
      )}

      {Object.keys(span.metadata).length > 0 && (
        <Section title="Metadata"><Json value={span.metadata} /></Section>
      )}
      <div className="text-xs muted">span <code className="font-mono">{span.id}</code></div>
    </div>
  );
}

function Waterfall({ detail, selected, onSelect }: { detail: TraceDetail; selected: string; onSelect: (id: string) => void }) {
  const nodes = useMemo(() => flattenTree(detail.spans), [detail.spans]);
  const t0 = detail.trace.startTime;
  const total = Math.max(1, (detail.trace.endTime ?? t0) - t0);
  return (
    <ul role="tree" aria-label="Span tree" className="space-y-0.5">
      {nodes.map(({ span, depth }) => {
        const left = ((span.startTime - t0) / total) * 100;
        const width = Math.max(1.5, ((span.latencyMs ?? 0) / total) * 100);
        const isSel = span.id === selected;
        return (
          <li key={span.id} role="treeitem" aria-selected={isSel}>
            <button
              onClick={() => onSelect(span.id)}
              className={`block w-full rounded-md px-2 py-1.5 text-left transition ${isSel ? 'bg-cyan-50 dark:bg-cyan-400/[0.08]' : 'hover:bg-black/[0.03] dark:hover:bg-white/[0.04]'}`}
            >
              <span className="flex min-w-0 items-center gap-1.5" style={{ paddingLeft: depth * 14 }}>
                {depth > 0 && <span className="text-black/20 dark:text-white/20" aria-hidden>└</span>}
                <KindBadge kind={span.kind} />
                <span className="min-w-0 truncate text-sm" title={span.name}>{span.name}</span>
                {span.status === 'error' && <span className="text-xs font-semibold text-red-600 dark:text-red-400" aria-label="error">✕</span>}
                <span className="num ml-auto shrink-0 pl-2 text-[11px] muted">{formatMs(span.latencyMs)}</span>
              </span>
              <span className="relative mt-1 block h-1.5" style={{ marginLeft: depth * 14 }} aria-hidden>
                <span className="absolute inset-0 rounded bg-black/[0.04] dark:bg-white/[0.05]" />
                <span
                  className={`absolute inset-y-0 rounded ${span.status === 'error' ? 'bg-[#dc3c3d]' : span.kind === 'llm' ? 'bg-[#257de0] dark:bg-[#338ced]' : 'bg-slate-400 dark:bg-slate-500'}`}
                  style={{ left: `${Math.min(left, 98.5)}%`, width: `${Math.min(width, 100 - Math.min(left, 98.5))}%` }}
                />
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function TraceDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const detail = useAsync(() => api.trace(id), id);
  const [sel, setSel] = useState<string | null>(null);
  useHotkeys({ Escape: () => navigate('/traces') });

  if (detail.error) {
    return detail.error.message.includes('not found') ? (
      <EmptyState title="Trace not found">It may have been deleted by retention or cleared. <Link className="underline" to="/traces">Back to traces</Link></EmptyState>
    ) : <ErrorBox error={detail.error} onRetry={detail.reload} />;
  }
  if (!detail.data) {
    return <div className="space-y-3"><Skeleton className="h-16" /><div className="grid gap-3 lg:grid-cols-5"><Skeleton className="h-80 lg:col-span-2" /><Skeleton className="h-80 lg:col-span-3" /></div></div>;
  }
  const d = detail.data;
  const t = d.trace;
  const llmSpans = d.spans.filter((s) => s.kind === 'llm');
  const defaultSel = (llmSpans.length === 1 ? llmSpans[0] : d.spans.find((s) => s.status === 'error' && s.errorMessage) ?? flattenTree(d.spans)[0]?.span)?.id ?? '';
  const selectedId = sel ?? defaultSel;
  const selected = d.spans.find((s) => s.id === selectedId);

  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-3 text-sm muted">
        <Link to="/traces" className="hover:underline">Traces</Link> <span aria-hidden>/</span> <span className="font-mono text-xs">{t.id.slice(0, 12)}…</span>
      </nav>
      <div className="card mb-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold tracking-tight">{t.name}</h1>
          <StatusBadge status={t.status} />
          <Tag>{t.source}</Tag>
          {t.tags.map((tag) => <Tag key={tag}>#{tag}</Tag>)}
          <span className="ml-auto flex items-center gap-1 text-xs muted"><code className="font-mono">{t.id}</code><CopyButton text={t.id} /></span>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
          <Metric label="Started" value={<span className="text-xs">{formatDateTime(t.startTime)}</span>} />
          <Metric label="Latency" value={formatMs(t.latencyMs)} />
          <Metric label="TTFT" value={formatMs(t.ttftMs)} />
          <Metric label="Tokens in / out" value={<>{formatNumber(t.inputTokens)} / {formatNumber(t.outputTokens)}{t.tokensEstimated && <EstimatedMark />}</>} />
          <Metric label="Cost" value={formatCost(t.costUsd, { precise: true })} />
          <Metric label="Spans" value={`${t.spanCount} (${llmSpans.length} LLM)`} />
        </div>
        {llmSpans.length > 1 && (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-xs">
              <caption className="label mb-1 text-left">Cost breakdown</caption>
              <thead><tr className="muted text-left"><th className="py-1 font-medium">LLM call</th><th className="font-medium">Model</th><th className="text-right font-medium">In</th><th className="text-right font-medium">Out</th><th className="text-right font-medium">Cost</th></tr></thead>
              <tbody>
                {llmSpans.map((s) => (
                  <tr key={s.id} className="border-t border-black/[0.05] dark:border-white/[0.05]">
                    <td className="py-1">{s.name}</td><td className="font-mono">{s.model}</td>
                    <td className="num text-right">{formatNumber(s.inputTokens)}</td><td className="num text-right">{formatNumber(s.outputTokens)}</td>
                    <td className="num text-right">{formatCost(s.costUsd, { precise: true })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {t.errorMessage && <p className="mt-3 text-sm text-red-700 dark:text-red-300">{t.errorMessage}</p>}
      </div>

      <div className="grid gap-3 lg:grid-cols-5">
        <section className="card p-3 lg:col-span-2" aria-label="Spans">
          <h2 className="label mb-2 px-2">Spans</h2>
          <Waterfall detail={d} selected={selectedId} onSelect={setSel} />
        </section>
        <section className="card p-4 lg:col-span-3" aria-label="Span details">
          {selected ? <SpanPanel span={selected} /> : <p className="muted">Select a span.</p>}
        </section>
      </div>
    </>
  );
}
