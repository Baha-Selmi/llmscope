import { readFileSync } from 'node:fs';
import type { ModelPrice, PricingTable } from './types.js';

/** Reads the bundled placeholder pricing table (src/pricing.json, copied to dist/ at build time). */
export function loadDefaultPricing(): PricingTable {
  const raw = readFileSync(new URL('./pricing.json', import.meta.url), 'utf8');
  return parsePricingTable(JSON.parse(raw) as unknown) ?? { models: {} };
}

function isPrice(v: unknown): v is ModelPrice {
  if (typeof v !== 'object' || v === null) return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.input === 'number' && Number.isFinite(p.input) && p.input >= 0 &&
    typeof p.output === 'number' && Number.isFinite(p.output) && p.output >= 0
  );
}

/** Validates an untrusted pricing table. Returns null if it is not a valid table. */
export function parsePricingTable(v: unknown): PricingTable | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.models !== 'object' || o.models === null || Array.isArray(o.models)) return null;
  const models: Record<string, ModelPrice> = {};
  for (const [k, p] of Object.entries(o.models as Record<string, unknown>)) {
    if (!k.trim() || !isPrice(p)) return null;
    models[k.trim()] = { input: p.input, output: p.output };
  }
  const table: PricingTable = { models };
  if (typeof o.note === 'string') table.note = o.note;
  if (typeof o.currency === 'string') table.currency = o.currency;
  if (typeof o.unit === 'string') table.unit = o.unit;
  return table;
}

export class CostEngine {
  private entries: [string, ModelPrice][] = [];
  private table: PricingTable = { models: {} };

  constructor(table: PricingTable) {
    this.setTable(table);
  }

  setTable(table: PricingTable): void {
    this.table = table;
    // Longest keys first so the most specific prefix wins.
    this.entries = Object.entries(table.models)
      .filter(([, p]) => isPrice(p))
      .map(([k, p]): [string, ModelPrice] => [k.toLowerCase(), p])
      .sort((a, b) => b[0].length - a[0].length);
  }

  getTable(): PricingTable {
    return this.table;
  }

  lookup(model: string | null | undefined): ModelPrice | null {
    if (!model) return null;
    let id = model.trim().toLowerCase();
    const slash = id.lastIndexOf('/');
    if (slash >= 0) id = id.slice(slash + 1);
    if (!id) return null;
    for (const [k, p] of this.entries) if (k === id) return p;
    for (const [k, p] of this.entries) if (id.startsWith(k)) return p;
    return null;
  }

  /** USD cost, or null if the model is unknown or no token counts exist. Never throws. */
  cost(model: string | null | undefined, inputTokens: number | null | undefined, outputTokens: number | null | undefined): number | null {
    const price = this.lookup(model);
    if (!price) return null;
    if (inputTokens == null && outputTokens == null) return null;
    return ((inputTokens ?? 0) * price.input + (outputTokens ?? 0) * price.output) / 1_000_000;
  }
}

/** Rough heuristic (~4 characters per token) used only when the provider reports no usage. */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}
