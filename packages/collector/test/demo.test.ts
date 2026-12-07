import { describe, it, expect } from 'vitest';
import { seedDemo, makeTrace, rng, startDemoTicker } from '../src/demo.js';
import { makeStore } from './helpers.js';
import { buildServer } from '../src/server.js';

describe('demo data', () => {
  const store = makeStore();
  const now = Date.UTC(2026, 5, 1, 12);
  seedDemo(store, { now, count: 300 });
  const all = store.listTraces({ limit: 500 }).items;

  it('seeds the requested number of traces inside the window', () => {
    expect(store.count()).toBe(300);
    for (const t of all) {
      expect(t.startTime).toBeLessThanOrEqual(now);
      expect(t.startTime).toBeGreaterThan(now - 8 * 86_400_000);
    }
  });

  it('covers errors, streaming, nested agents, slow calls, unknown models and estimates', () => {
    expect(all.some((t) => t.status === 'error')).toBe(true);
    expect(all.some((t) => t.spanCount >= 4)).toBe(true);
    expect(all.some((t) => (t.latencyMs ?? 0) > 10_000)).toBe(true);
    expect(all.some((t) => t.ttftMs != null)).toBe(true);
    expect(all.some((t) => t.tokensEstimated)).toBe(true);
    expect(all.some((t) => t.model === 'acme-finetune-v2' && t.costUsd === null && t.spanCount === 1)).toBe(true);
    const errored = all.filter((t) => t.status === 'error');
    expect(errored.every((t) => t.errorMessage && t.errorMessage !== 'error')).toBe(true);
    const err = errored.length / all.length;
    expect(err).toBeGreaterThan(0.02);
    expect(err).toBeLessThan(0.3);
    const s = store.stats('7d', now);
    expect(new Set(s.callsPerModel.map((m) => m.model)).size).toBeGreaterThanOrEqual(5);
  });

  it('runs fake secrets through redaction', () => {
    const dump = JSON.stringify(all.map((t) => store.getTrace(t.id)));
    expect(dump).not.toContain('jane.cooper@example.com');
    expect(dump).not.toContain('sk-live-51Habcdefghijklmnopqrstuv');
  });

  it('is deterministic for a seed', () => {
    expect(makeTrace(rng(7), 1000)).toEqual(makeTrace(rng(7), 1000));
  });

  it('ticker emits new traces ending now', async () => {
    const s2 = makeStore();
    const stop = startDemoTicker(s2, { minMs: 5, maxMs: 10, seed: 1 });
    await new Promise((r) => setTimeout(r, 80));
    stop();
    const items = s2.listTraces({}).items;
    expect(items.length).toBeGreaterThan(1);
    expect(Math.abs((items[0]!.endTime ?? 0) - Date.now())).toBeLessThan(2000);
  });

  it('buildServer({ demo }) seeds data and reports demo in health', async () => {
    const { app, store: s3 } = await buildServer({ demo: true, demoTicker: false, staticDir: null });
    expect(s3.count()).toBeGreaterThan(200);
    expect((await app.inject({ url: '/api/health' })).json()).toMatchObject({ demo: true });
    await app.close();
  });
});
