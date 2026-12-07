import { describe, it, expect } from 'vitest';
import { CostEngine, estimateTokens, loadDefaultPricing } from '../src/pricing.js';

const table = {
  models: {
    'gpt-4o': { input: 2.5, output: 10 },
    'gpt-4o-mini': { input: 0.15, output: 0.6 },
    'claude-sonnet-4': { input: 3, output: 15 },
  },
};

describe('CostEngine', () => {
  const engine = new CostEngine(table);

  it('computes cost per million tokens', () => {
    expect(engine.cost('gpt-4o', 1_000_000, 1_000_000)).toBeCloseTo(12.5, 10);
    expect(engine.cost('gpt-4o', 1000, 500)).toBeCloseTo(0.0025 + 0.005, 10);
  });

  it('matches the longest prefix for dated / versioned model ids', () => {
    expect(engine.lookup('gpt-4o-mini-2024-07-18')).toEqual({ input: 0.15, output: 0.6 });
    expect(engine.lookup('gpt-4o-2024-08-06')).toEqual({ input: 2.5, output: 10 });
    expect(engine.lookup('claude-sonnet-4-20250514')).toEqual({ input: 3, output: 15 });
  });

  it('strips provider prefixes and is case-insensitive', () => {
    expect(engine.lookup('openai/GPT-4o')).toEqual({ input: 2.5, output: 10 });
  });

  it('returns null for unknown models instead of throwing', () => {
    expect(engine.cost('totally-unknown-model', 100, 100)).toBeNull();
    expect(engine.cost(null, 100, 100)).toBeNull();
    expect(engine.cost('', 100, 100)).toBeNull();
  });

  it('returns null when no token counts are known, treats a single missing side as 0', () => {
    expect(engine.cost('gpt-4o', null, null)).toBeNull();
    expect(engine.cost('gpt-4o', 1_000_000, null)).toBeCloseTo(2.5, 10);
  });

  it('ignores malformed price entries', () => {
    const bad = new CostEngine({ models: { broken: { input: Number.NaN, output: 1 } } });
    expect(bad.cost('broken', 10, 10)).toBeNull();
  });

  it('can swap tables at runtime', () => {
    const e = new CostEngine(table);
    e.setTable({ models: { 'gpt-4o': { input: 1, output: 1 } } });
    expect(e.cost('gpt-4o', 1_000_000, 0)).toBeCloseTo(1, 10);
    expect(e.cost('gpt-4o-mini', 1, 1)).toBeCloseTo(2e-6, 10);
  });
});

describe('default pricing table', () => {
  it('loads, is marked as placeholder and has several models', () => {
    const t = loadDefaultPricing();
    expect(t.note).toMatch(/placeholder/i);
    expect(Object.keys(t.models).length).toBeGreaterThan(5);
    for (const p of Object.values(t.models)) {
      expect(p.input).toBeGreaterThanOrEqual(0);
      expect(p.output).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('estimateTokens', () => {
  it('approximates ~4 chars per token and never returns negative', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abcd')).toBe(1);
    expect(estimateTokens('a'.repeat(400))).toBe(100);
  });
});
