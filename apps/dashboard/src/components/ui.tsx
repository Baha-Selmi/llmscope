import type { ReactNode } from 'react';
import type { SpanKind, Status } from '@api/types';

export function StatusBadge({ status }: { status: Status }) {
  return status === 'ok' ? (
    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-300">
      <svg aria-hidden width="10" height="10" viewBox="0 0 10 10"><path d="M2 5.2l2 2 4-4.4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      ok
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-800 dark:bg-red-500/10 dark:text-red-300">
      <svg aria-hidden width="10" height="10" viewBox="0 0 10 10"><path d="M3 3l4 4M7 3l-4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      error
    </span>
  );
}

const KIND_STYLE: Record<SpanKind, string> = {
  llm: 'bg-cyan-50 text-cyan-800 dark:bg-cyan-400/10 dark:text-cyan-300',
  agent: 'bg-violet-50 text-violet-800 dark:bg-violet-400/10 dark:text-violet-300',
  tool: 'bg-amber-50 text-amber-800 dark:bg-amber-400/10 dark:text-amber-300',
  retrieval: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-400/10 dark:text-emerald-300',
  chain: 'bg-slate-100 text-slate-700 dark:bg-white/10 dark:text-slate-300',
  custom: 'bg-slate-100 text-slate-700 dark:bg-white/10 dark:text-slate-300',
};

export function KindBadge({ kind }: { kind: SpanKind }) {
  return <span className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-medium ${KIND_STYLE[kind]}`}>{kind}</span>;
}

export function Tag({ children }: { children: ReactNode }) {
  return <span className="rounded-md border border-black/10 px-1.5 py-0.5 text-[11px] text-[#555] dark:border-white/10 dark:text-[#aaa]">{children}</span>;
}

export function EstimatedMark() {
  return (
    <abbr title="Estimated: the provider did not report token usage" className="ml-0.5 cursor-help text-amber-600 no-underline dark:text-amber-400">
      ~
    </abbr>
  );
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <div role="status" className="flex items-center gap-2 text-sm muted">
      <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" aria-hidden>
        <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="3" />
        <path d="M21 12a9 9 0 0 0-9-9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
      </svg>
      {label}…
    </div>
  );
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`animate-pulse rounded-md bg-black/[0.06] dark:bg-white/[0.06] ${className}`} />;
}

export function ErrorBox({ error, onRetry }: { error: Error; onRetry?: () => void }) {
  return (
    <div role="alert" className="card flex items-start justify-between gap-4 border-red-300 p-4 text-sm dark:border-red-500/40">
      <div>
        <div className="font-medium text-red-700 dark:text-red-300">Something went wrong</div>
        <div className="mt-1 muted">{error.message}</div>
      </div>
      {onRetry && <button className="btn" onClick={onRetry}>Retry</button>}
    </div>
  );
}

export function EmptyState({ title, children, icon }: { title: string; children?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="card flex flex-col items-center px-6 py-14 text-center">
      <div className="mb-3 text-cyan-600 dark:text-cyan-400">
        {icon ?? (
          <svg width="40" height="40" viewBox="0 0 40 40" aria-hidden>
            <circle cx="18" cy="18" r="11" fill="none" stroke="currentColor" strokeWidth="2.5" />
            <path d="M26 26l7 7" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
          </svg>
        )}
      </div>
      <h3 className="text-base font-semibold">{title}</h3>
      {children && <div className="mt-2 max-w-xl text-sm muted">{children}</div>}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-0.5 text-sm muted">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg border border-black/10 bg-white p-0.5 dark:border-white/10 dark:bg-[#15181d]">
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${value === o.value ? 'bg-[#191919] text-white dark:bg-white dark:text-[#191919]' : 'muted hover:text-[#191919] dark:hover:text-white'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label, description }: { checked: boolean; onChange: (v: boolean) => void; label: string; description?: string }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-6 py-3">
      <span>
        <span className="block text-sm font-medium">{label}</span>
        {description && <span className="mt-0.5 block text-xs muted">{description}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition ${checked ? 'bg-cyan-600 dark:bg-cyan-500' : 'bg-black/20 dark:bg-white/20'}`}
      >
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${checked ? 'left-[18px]' : 'left-0.5'}`} />
      </button>
    </label>
  );
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  return (
    <button
      className="rounded px-1.5 py-0.5 text-xs muted hover:bg-black/5 dark:hover:bg-white/10"
      onClick={(e) => {
        void navigator.clipboard?.writeText(text);
        const b = e.currentTarget;
        b.textContent = 'Copied';
        setTimeout(() => (b.textContent = label), 1200);
      }}
    >
      {label}
    </button>
  );
}
