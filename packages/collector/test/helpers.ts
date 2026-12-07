import { openDatabase } from '../src/db.js';
import { Store } from '../src/store.js';
import { CostEngine } from '../src/pricing.js';
import type { IngestSpan } from '../src/types.js';

export const TEST_PRICING = {
  note: 'test',
  models: {
    'gpt-4o': { input: 2.5, output: 10 },
    'gpt-4o-mini': { input: 0.15, output: 0.6 },
    'claude-sonnet-4': { input: 3, output: 15 },
  },
};

export function makeStore(): Store {
  const db = openDatabase(':memory:');
  return new Store(db, new CostEngine(TEST_PRICING));
}

let n = 0;
export function llmSpan(over: Partial<IngestSpan> = {}): IngestSpan {
  n += 1;
  return {
    id: `span-${n}-${Math.random().toString(16).slice(2)}`,
    name: 'chat.completions',
    kind: 'llm',
    model: 'gpt-4o',
    provider: 'openai',
    startTime: 1_700_000_000_000,
    endTime: 1_700_000_001_000,
    inputTokens: 1000,
    outputTokens: 500,
    status: 'ok',
    prompt: { messages: [{ role: 'user', content: 'hello' }], params: {} },
    response: { text: 'hi there', finishReason: 'stop' },
    ...over,
  };
}
