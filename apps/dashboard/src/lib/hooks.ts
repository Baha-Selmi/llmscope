import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { TraceSummary } from '@api/types';

export interface AsyncState<T> {
  data: T | undefined;
  error: Error | undefined;
  loading: boolean;
  reload: () => void;
}

/** Runs `fn` whenever `key` changes. `fn` may change identity freely. */
export function useAsync<T>(fn: () => Promise<T>, key: string): AsyncState<T> {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const [state, setState] = useState<{ data?: T; error?: Error; loading: boolean }>({ loading: true });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true }));
    fnRef.current().then(
      (data) => alive && setState({ data, loading: false }),
      (error: unknown) => alive && setState((s) => ({ data: s.data, error: error instanceof Error ? error : new Error(String(error)), loading: false })),
    );
    return () => {
      alive = false;
    };
  }, [key, nonce]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { data: state.data, error: state.error, loading: state.loading, reload };
}

// ---------------- live stream (one shared EventSource) ----------------
type Listener = (t: TraceSummary | null) => void;
const listeners = new Set<Listener>();
let source: EventSource | null = null;
let connected = false;
const statusListeners = new Set<() => void>();

function ensureSource() {
  if (source || typeof EventSource === 'undefined') return;
  source = new EventSource('/api/stream');
  source.addEventListener('open', () => {
    connected = true;
    statusListeners.forEach((l) => l());
  });
  source.addEventListener('error', () => {
    connected = false;
    statusListeners.forEach((l) => l());
  });
  source.addEventListener('trace', (e) => {
    const t = JSON.parse((e as MessageEvent<string>).data) as TraceSummary;
    listeners.forEach((l) => l(t));
  });
  source.addEventListener('cleared', () => listeners.forEach((l) => l(null)));
}

/** Subscribes to live trace inserts. `null` means "all traces were cleared". */
export function useLiveTraces(onTrace: Listener): void {
  const ref = useRef(onTrace);
  ref.current = onTrace;
  useEffect(() => {
    ensureSource();
    const l: Listener = (t) => ref.current(t);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
}

export function useLiveStatus(): boolean {
  return useSyncExternalStore(
    (cb) => {
      ensureSource();
      statusListeners.add(cb);
      return () => statusListeners.delete(cb);
    },
    () => connected,
  );
}

/** Calls fn at most once per `ms` (trailing). */
export function useThrottled(fn: () => void, ms: number): () => void {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return useCallback(() => {
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      fnRef.current();
    }, ms);
  }, [ms]);
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Global keyboard shortcuts; ignored while typing in a field. */
export function useHotkeys(map: Record<string, (e: KeyboardEvent) => void>): void {
  const ref = useRef(map);
  ref.current = map;
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      const fn = ref.current[e.key];
      if (fn) fn(e);
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
}
