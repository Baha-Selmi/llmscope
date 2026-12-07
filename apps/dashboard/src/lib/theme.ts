import { useSyncExternalStore } from 'react';

type Theme = 'light' | 'dark';
const subs = new Set<() => void>();

export function getTheme(): Theme {
  return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
}

export function setTheme(t: Theme): void {
  document.documentElement.classList.toggle('dark', t === 'dark');
  try {
    localStorage.setItem('llmscope-theme', t);
  } catch {
    /* storage disabled */
  }
  subs.forEach((s) => s());
}

export function useTheme(): Theme {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    getTheme,
  );
}

/** Chart colors, stepped per mode (validated: blue series vs critical red). */
export function useChartColors() {
  const dark = useTheme() === 'dark';
  return dark
    ? { series: '#338ced', error: '#dc3c3d', grid: '#2a2e35', axis: '#474747', tick: '#9c9c9c', surface: '#15181d', cursor: 'rgba(255,255,255,0.06)' }
    : { series: '#257de0', error: '#dc3c3d', grid: '#e7e7e7', axis: '#c2c2c2', tick: '#666666', surface: '#ffffff', cursor: 'rgba(0,0,0,0.04)' };
}
