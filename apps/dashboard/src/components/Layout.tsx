import { useState, type ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useAsync, useHotkeys, useLiveStatus } from '../lib/hooks';
import { setTheme, useTheme } from '../lib/theme';

const NAV = [
  { to: '/', label: 'Overview', key: 'o', icon: 'M3 13h4v8H3zM10 3h4v18h-4zM17 9h4v12h-4z' },
  { to: '/traces', label: 'Traces', key: 't', icon: 'M4 6h16M4 12h10M4 18h13' },
  { to: '/compare', label: 'Compare', key: 'c', icon: 'M8 4v16M16 4v16M4 8h8M12 16h8' },
  { to: '/settings', label: 'Settings', key: 's', icon: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z' },
];

function Icon({ d }: { d: string }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  );
}

function Logo() {
  return (
    <div className="flex items-center gap-2">
      <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden>
        <rect width="32" height="32" rx="7" className="fill-[#0f172a] dark:fill-[#1e293b]" />
        <circle cx="14" cy="14" r="7" fill="none" stroke="#22d3ee" strokeWidth="3" />
        <path d="M19 19l6 6" stroke="#22d3ee" strokeWidth="3" strokeLinecap="round" />
        <path d="M10 15l2.5-3 2.5 3.5 2-2" fill="none" stroke="#f8fafc" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="text-[15px] font-semibold tracking-tight">llmscope</span>
    </div>
  );
}

function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const rows: [string, string][] = [
    ['g o', 'Go to Overview'], ['g t', 'Go to Traces'], ['g c', 'Go to Compare'], ['g s', 'Go to Settings'],
    ['/', 'Focus search (Traces)'], ['j / k', 'Move selection'], ['Enter', 'Open selected trace'], ['Esc', 'Back / close'], ['?', 'This help'],
  ];
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" className="card w-full max-w-sm p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold">Keyboard shortcuts</h2>
          <button className="btn px-2 py-1" onClick={onClose} autoFocus>Close</button>
        </div>
        <dl className="space-y-2 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between"><dt className="muted">{v}</dt><dd><span className="kbd">{k}</span></dd></div>
          ))}
        </dl>
      </div>
    </div>
  );
}

export function Layout({ children }: { children: ReactNode }) {
  const theme = useTheme();
  const live = useLiveStatus();
  const health = useAsync(() => api.health(), 'health');
  const navigate = useNavigate();
  const [pendingG, setPendingG] = useState(false);
  const [help, setHelp] = useState(false);
  const [menu, setMenu] = useState(false);

  useHotkeys({
    g: () => {
      setPendingG(true);
      setTimeout(() => setPendingG(false), 1200);
    },
    '?': () => setHelp((h) => !h),
    Escape: () => setHelp(false),
    ...Object.fromEntries(
      NAV.map((n) => [n.key, () => {
        if (pendingG) {
          setPendingG(false);
          navigate(n.to);
        }
      }]),
    ),
  });

  const nav = (
    <nav aria-label="Main" className="flex flex-col gap-0.5">
      {NAV.map((n) => (
        <NavLink
          key={n.to}
          to={n.to}
          end={n.to === '/'}
          onClick={() => setMenu(false)}
          className={({ isActive }) =>
            `flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition ${isActive ? 'bg-black/[0.06] text-[#191919] dark:bg-white/[0.08] dark:text-white' : 'muted hover:bg-black/[0.03] hover:text-[#191919] dark:hover:bg-white/[0.04] dark:hover:text-white'}`
          }
        >
          <Icon d={n.icon} />
          <span className="flex-1">{n.label}</span>
          <span className="hidden text-[10px] opacity-60 lg:inline">g {n.key}</span>
        </NavLink>
      ))}
    </nav>
  );

  const footer = (
    <div className="space-y-3 text-xs">
      <div className="flex items-center gap-2 muted" aria-live="polite">
        <span className={`h-2 w-2 rounded-full ${live ? 'bg-emerald-500' : 'bg-amber-500'}`} aria-hidden />
        {live ? 'Live' : 'Reconnecting…'}
        {health.data?.demo && <span className="ml-auto rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-900 dark:bg-amber-400/15 dark:text-amber-300">demo</span>}
      </div>
      <div className="flex items-center justify-between">
        <button className="btn px-2 py-1 text-xs" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}>
          {theme === 'dark' ? '☀ Light' : '☾ Dark'}
        </button>
        <button className="muted hover:underline" onClick={() => setHelp(true)}>Shortcuts <span className="kbd">?</span></button>
      </div>
      <div className="muted">v{health.data?.version ?? '…'} · local only</div>
    </div>
  );

  return (
    <div className="min-h-screen md:flex">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 btn">Skip to content</a>
      <aside className="sticky top-0 hidden h-screen w-56 shrink-0 flex-col justify-between border-r border-black/[0.08] bg-white/60 px-3 py-4 dark:border-white/[0.06] dark:bg-[#0f1216] md:flex">
        <div className="space-y-6">
          <div className="px-2"><Logo /></div>
          {nav}
        </div>
        {footer}
      </aside>
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-black/[0.08] bg-white/90 px-4 py-3 backdrop-blur dark:border-white/[0.06] dark:bg-[#0f1216]/90 md:hidden">
        <Logo />
        <button className="btn px-2 py-1" aria-expanded={menu} aria-controls="mobile-nav" onClick={() => setMenu((m) => !m)}>Menu</button>
      </header>
      {menu && (
        <div id="mobile-nav" className="space-y-4 border-b border-black/[0.08] bg-white px-4 py-3 dark:border-white/[0.06] dark:bg-[#0f1216] md:hidden">
          {nav}
          {footer}
        </div>
      )}
      <main id="main" className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-7xl">{children}</div>
      </main>
      {help && <ShortcutsDialog onClose={() => setHelp(false)} />}
    </div>
  );
}
