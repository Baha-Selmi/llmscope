import { useEffect, useState, type ReactNode } from 'react';
import type { ModelPrice, Settings } from '@api/types';
import { api, type SettingsPatch } from '../api';
import { ErrorBox, PageHeader, Skeleton, Toggle } from '../components/ui';
import { useAsync } from '../lib/hooks';

interface Row {
  key: number;
  model: string;
  input: string;
  output: string;
}

let rowKey = 0;
const toRows = (models: Record<string, ModelPrice>): Row[] =>
  Object.entries(models).map(([model, p]) => ({ key: rowKey++, model, input: String(p.input), output: String(p.output) }));

function Card({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="card p-5" aria-label={title}>
      <h2 className="text-base font-semibold">{title}</h2>
      {description && <p className="mt-1 text-sm muted">{description}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function PricingEditor() {
  const pricing = useAsync(() => api.pricing(), 'pricing');
  const [rows, setRows] = useState<Row[]>([]);
  const [status, setStatus] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState('');

  useEffect(() => {
    if (pricing.data) setRows(toRows(pricing.data.models));
  }, [pricing.data]);

  const update = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const invalid = (v: string) => v.trim() === '' || !Number.isFinite(Number(v)) || Number(v) < 0;
  const names = rows.map((r) => r.model.trim());
  const dupes = new Set(names.filter((n, i) => n && names.indexOf(n) !== i));
  const hasErrors = rows.some((r) => !r.model.trim() || invalid(r.input) || invalid(r.output) || dupes.has(r.model.trim()));

  const save = async () => {
    setSaving(true);
    setStatus(null);
    try {
      const models: Record<string, ModelPrice> = {};
      for (const r of rows) models[r.model.trim()] = { input: Number(r.input), output: Number(r.output) };
      await api.savePricing({ ...pricing.data, models });
      setStatus({ kind: 'ok', text: 'Saved. Costs for all stored calls were recomputed.' });
    } catch (e) {
      setStatus({ kind: 'error', text: e instanceof Error ? e.message : 'Save failed' });
    } finally {
      setSaving(false);
    }
  };

  if (pricing.error) return <ErrorBox error={pricing.error} onRetry={pricing.reload} />;
  if (!pricing.data) return <Skeleton className="h-64" />;
  const shown = rows.filter((r) => !filter || r.model.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="space-y-3">
      <div role="note" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-200">
        <strong>Placeholder prices.</strong> The bundled values are illustrative and may not match current provider pricing. Verify them against each provider's pricing page before relying on cost figures.
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input className="input max-w-xs" placeholder="Filter models…" aria-label="Filter models" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <span className="text-xs muted">USD per 1M tokens. Model ids match exactly or by prefix (e.g. <code>gpt-4o</code> also prices <code>gpt-4o-2024-08-06</code>).</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-sm" aria-label="Pricing table">
          <thead>
            <tr className="label text-left">
              <th className="py-2 pr-2 font-medium">Model</th>
              <th className="px-2 py-2 font-medium">Input $/1M</th>
              <th className="px-2 py-2 font-medium">Output $/1M</th>
              <th className="py-2 pl-2"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.key}>
                <td className="py-1 pr-2">
                  <input aria-label="Model id" className={`input font-mono text-xs ${!r.model.trim() || dupes.has(r.model.trim()) ? 'border-red-500' : ''}`} value={r.model} onChange={(e) => update(r.key, { model: e.target.value })} />
                </td>
                <td className="px-2 py-1"><input aria-label={`Input price for ${r.model}`} inputMode="decimal" className={`input num ${invalid(r.input) ? 'border-red-500' : ''}`} value={r.input} onChange={(e) => update(r.key, { input: e.target.value })} /></td>
                <td className="px-2 py-1"><input aria-label={`Output price for ${r.model}`} inputMode="decimal" className={`input num ${invalid(r.output) ? 'border-red-500' : ''}`} value={r.output} onChange={(e) => update(r.key, { output: e.target.value })} /></td>
                <td className="py-1 pl-2 text-right">
                  <button className="btn btn-danger px-2 py-1 text-xs" aria-label={`Remove ${r.model}`} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>Remove</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn" onClick={() => { setFilter(''); setRows((rs) => [...rs, { key: rowKey++, model: '', input: '0', output: '0' }]); }}>+ Add model</button>
        <button className="btn btn-primary" disabled={saving || hasErrors} onClick={() => void save()}>{saving ? 'Saving…' : 'Save pricing'}</button>
        {hasErrors && <span className="text-xs text-red-700 dark:text-red-300">Fix empty, duplicate or negative values first.</span>}
        {status && <span role="status" className={`text-sm ${status.kind === 'ok' ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`}>{status.text}</span>}
      </div>
    </div>
  );
}

function PrivacyAndRetention() {
  const settings = useAsync(() => api.settings(), 'settings');
  const [s, setS] = useState<Settings | null>(null);
  const [days, setDays] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (settings.data) {
      setS(settings.data);
      setDays(settings.data.retentionDays ? String(settings.data.retentionDays) : '');
    }
  }, [settings.data]);

  const patch = async (p: SettingsPatch, note: string) => {
    try {
      setS(await api.saveSettings(p));
      setMsg(note);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Save failed');
    }
  };

  if (settings.error) return <ErrorBox error={settings.error} onRetry={settings.reload} />;
  if (!s) return <Skeleton className="h-48" />;
  const r = s.redaction;
  const daysNum = Number(days);
  const daysValid = days === '' || (Number.isInteger(daysNum) && daysNum >= 1 && daysNum <= 3650);

  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <Card title="Redaction" description="Applied before anything is written to disk. Upstream requests are never modified.">
        <div className="divide-y divide-black/[0.06] dark:divide-white/[0.06]">
          <Toggle label="API keys & secrets" description="sk-…, sk-ant-…, AKIA…, AIza…, ghp_…, and values of keys like apiKey / password" checked={r.apiKeys} onChange={(v) => void patch({ redaction: { apiKeys: v } }, 'Redaction updated')} />
          <Toggle label="Email addresses" checked={r.emails} onChange={(v) => void patch({ redaction: { emails: v } }, 'Redaction updated')} />
          <Toggle label="Bearer tokens" description="Authorization: Bearer …" checked={r.bearerTokens} onChange={(v) => void patch({ redaction: { bearerTokens: v } }, 'Redaction updated')} />
        </div>
        <p className="mt-2 text-xs muted">Changes apply to new traces only.</p>
      </Card>
      <Card title="Data retention" description="Traces older than this are deleted automatically (checked hourly).">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (daysValid) void patch({ retentionDays: days === '' ? null : daysNum }, days === '' ? 'Keeping traces forever' : `Keeping ${daysNum} days`);
          }}
        >
          <label className="block">
            <span className="label">Days to keep</span>
            <input className={`input num mt-1 w-32 ${daysValid ? '' : 'border-red-500'}`} inputMode="numeric" placeholder="forever" value={days} onChange={(e) => setDays(e.target.value)} />
          </label>
          <button className="btn btn-primary" disabled={!daysValid}>Save</button>
          <span className="pb-1.5 text-xs muted">Current: {s.retentionDays ? `${s.retentionDays} days` : 'forever'}</span>
        </form>
        {msg && <p role="status" className="mt-3 text-sm muted">{msg}</p>}
      </Card>
    </div>
  );
}

function ExportAndDanger() {
  const [cleared, setCleared] = useState(false);
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <Card title="Export" description="Download every stored trace. Files are generated locally.">
        <div className="flex flex-wrap gap-2">
          <a className="btn" href="/api/export?format=json" download>Download JSON</a>
          <a className="btn" href="/api/export?format=otlp" download>Download OpenTelemetry (OTLP/JSON)</a>
        </div>
        <p className="mt-2 text-xs muted">OTLP files use GenAI semantic-convention attributes and can be posted to any OTLP/HTTP collector.</p>
      </Card>
      <Card title="Danger zone">
        <button
          className="btn btn-danger"
          onClick={() => {
            if (window.confirm('Delete ALL stored traces? This cannot be undone.')) void api.clear().then(() => setCleared(true));
          }}
        >
          Delete all traces
        </button>
        {cleared && <p role="status" className="mt-2 text-sm muted">All traces deleted.</p>}
      </Card>
    </div>
  );
}

export function SettingsPage() {
  return (
    <>
      <PageHeader title="Settings" subtitle="Everything is stored locally in SQLite. Nothing leaves this machine." />
      <div className="space-y-3">
        <PrivacyAndRetention />
        <Card title="Pricing" description="Used to compute cost for each LLM call.">
          <PricingEditor />
        </Card>
        <ExportAndDanger />
      </div>
    </>
  );
}
