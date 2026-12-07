// Deterministic fake data for `llmscope --demo`. Nothing here touches the network.
import type { Store } from './store.js';
import type { IngestSpan, LlmPrompt, ProviderName, SpanKind } from './types.js';
import { estimateTokens } from './pricing.js';

/** Small seeded PRNG (mulberry32) so demo data is reproducible. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Rand = () => number;
const pick = <T>(r: Rand, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T;
const between = (r: Rand, lo: number, hi: number) => Math.round(lo + r() * (hi - lo));
const hex = (r: Rand, n: number) => Array.from({ length: n }, () => Math.floor(r() * 16).toString(16)).join('');

interface ModelSpec {
  model: string;
  provider: ProviderName;
  /** ms per output token */
  speed: number;
  ttft: [number, number];
  weight: number;
  reportsUsage: boolean;
}

const MODELS: ModelSpec[] = [
  { model: 'gpt-4o-mini', provider: 'openai', speed: 9, ttft: [180, 450], weight: 30, reportsUsage: true },
  { model: 'gpt-4o', provider: 'openai', speed: 16, ttft: [300, 800], weight: 18, reportsUsage: true },
  { model: 'gpt-4.1-nano', provider: 'openai', speed: 6, ttft: [120, 300], weight: 8, reportsUsage: true },
  { model: 'claude-sonnet-4', provider: 'anthropic', speed: 14, ttft: [400, 1100], weight: 16, reportsUsage: true },
  { model: 'claude-3-5-haiku', provider: 'anthropic', speed: 8, ttft: [250, 600], weight: 12, reportsUsage: true },
  { model: 'llama3.1', provider: 'ollama', speed: 28, ttft: [600, 2200], weight: 9, reportsUsage: false },
  { model: 'acme-finetune-v2', provider: 'openai', speed: 12, ttft: [300, 700], weight: 3, reportsUsage: true },
];

const QA: readonly (readonly [string, string])[] = [
  ['How do I reset my password if I no longer have access to my email?', 'You can reset it from the sign-in page: choose "Forgot password", then "I cannot access this email". We will verify your identity with your last invoice number and send a reset link to a new address.'],
  ['Summarize the attached incident report in three bullet points.', `- Root cause: an expired TLS certificate on the edge proxy
- Impact: 23 minutes of elevated 5xx errors for EU customers
- Follow-up: automate certificate rotation and add expiry alerts`],
  ['What is the refund policy for annual plans cancelled after 30 days?', 'Annual plans cancelled after 30 days are refunded pro rata for the unused months, minus any discount applied at purchase (policy KB-114).'],
  ['Translate "Your order has shipped" into French, German and Spanish.', `French: "Votre commande a été expédiée."
German: "Ihre Bestellung wurde versandt."
Spanish: "Tu pedido ha sido enviado."`],
  ['Write a SQL query that returns the top 10 customers by revenue this quarter.', `SELECT customer_id, SUM(amount) AS revenue
FROM orders
WHERE created_at >= date_trunc('quarter', now())
GROUP BY customer_id
ORDER BY revenue DESC
LIMIT 10;`],
  ['Classify this ticket: "The app crashes when I upload a PNG larger than 5MB".', 'Category: bug · Severity: high · Component: media-uploader. Likely an unhandled size limit in the image pipeline.'],
  ['Explain the difference between a mutex and a semaphore to a junior engineer.', 'A mutex is a lock with exactly one owner: whoever locks it must unlock it. A semaphore is a counter that lets up to N callers in at once, and any caller can signal it.'],
  ['Draft a polite reply declining the meeting invite for Thursday.', 'Thanks for the invitation! Unfortunately I have a conflict on Thursday, but I would be glad to find another time next week. Would Tuesday afternoon work?'],
  ['Extract the invoice number, total and due date from this text.', '{ "invoiceNumber": "INV-20931", "total": 1249.00, "currency": "EUR", "dueDate": "2026-12-31" }'],
  ['My email is jane.cooper@example.com, why was my card declined?', 'I am sorry about that. The decline came from your bank (code 51: insufficient funds). Please try another card or contact your bank; no charge was made on our side.'],
  ['Generate five product name ideas for a solar-powered phone charger.', `1. SunSip
2. Lumen Pocket
3. Daycharge
4. Solstice Go
5. Brightcell`],
  ['Is it safe to store API keys like sk-live-51Habcdefghijklmnopqrstuv in the frontend?', 'No. Anything shipped to the browser is public. Keep secret keys on the server and expose only a narrowly scoped endpoint or a publishable key to the client.'],
  ['What are the main risks in this vendor contract clause?', 'Two risks stand out: the unlimited liability for data breaches falls entirely on you, and the 12-month auto-renewal has a 90-day notice window that is easy to miss.'],
];

const SYSTEMS = [
  'You are a helpful customer support assistant for Acme Inc. Be concise and cite policy documents.',
  'You are an expert data analyst. Answer with SQL when appropriate.',
  'You classify support tickets. Reply with category, severity and component.',
];

const ERRORS = [
  { msg: 'HTTP 429: Rate limit reached for requests per minute. Please retry after 20s.', weight: 5 },
  { msg: 'HTTP 529: Overloaded', weight: 2 },
  { msg: 'HTTP 400: This model\'s maximum context length is 128000 tokens. However, your messages resulted in 131072 tokens.', weight: 2 },
  { msg: 'upstream unreachable: fetch failed (ECONNRESET)', weight: 1 },
  { msg: 'client disconnected before the stream finished', weight: 1 },
];

function weighted<T extends { weight: number }>(r: Rand, xs: readonly T[]): T {
  const total = xs.reduce((a, x) => a + x.weight, 0);
  let n = r() * total;
  for (const x of xs) {
    n -= x.weight;
    if (n <= 0) return x;
  }
  return xs[xs.length - 1] as T;
}

interface LlmOpts {
  r: Rand;
  start: number;
  parentId: string | null;
  name?: string;
  spec?: ModelSpec;
  question?: string;
  forceError?: boolean;
  slow?: boolean;
}

function llmSpan(o: LlmOpts): IngestSpan {
  const { r } = o;
  const spec = o.spec ?? weighted(r, MODELS);
  const qa = o.question ? (QA.find((x) => x[0] === o.question) ?? pick(r, QA)) : pick(r, QA);
  const question = qa[0];
  const system = pick(r, SYSTEMS);
  const answer = qa[1];
  const streaming = r() < 0.55;
  const prompt: LlmPrompt = {
    messages: [{ role: 'system', content: system }, { role: 'user', content: question }],
    params: { temperature: pick(r, [0, 0.2, 0.7, 1]), max_tokens: pick(r, [256, 512, 1024]) },
  };
  const inTok = estimateTokens(system + question) + between(r, 20, 1800);
  const outTok = estimateTokens(answer) + between(r, 10, 600);
  const ttft = between(r, spec.ttft[0], spec.ttft[1]);
  let latency = ttft + Math.round(outTok * spec.speed * (0.7 + r() * 0.6));
  if (o.slow) latency = between(r, 12_000, 38_000);
  const failed = o.forceError ?? r() < 0.06;
  const err = failed ? weighted(r, ERRORS) : null;
  if (err && err.msg.includes('429')) latency = between(r, 80, 400);
  const span: IngestSpan = {
    id: hex(r, 16),
    parentId: o.parentId,
    name: o.name ?? 'chat.completions',
    kind: 'llm',
    model: spec.model,
    provider: spec.provider,
    startTime: o.start,
    endTime: o.start + latency,
    streaming,
    prompt,
    status: err ? 'error' : 'ok',
    errorMessage: err?.msg ?? null,
  };
  if (!err) {
    span.response = { text: answer, finishReason: r() < 0.95 ? 'stop' : 'length' };
    if (streaming) span.ttftMs = ttft;
    if (spec.reportsUsage) {
      span.inputTokens = inTok;
      span.outputTokens = outTok;
    }
  } else if (err.msg.includes('disconnected')) {
    span.ttftMs = ttft;
    span.response = { text: answer.slice(0, 40) };
  }
  return span;
}

function child(r: Rand, parentId: string, name: string, kind: SpanKind, start: number, dur: number, input: unknown, output: unknown): IngestSpan {
  return { id: hex(r, 16), parentId, name, kind, startTime: start, endTime: start + dur, status: 'ok', prompt: input, response: output };
}

export interface DemoTrace {
  id: string;
  name: string;
  source: 'proxy' | 'sdk';
  tags: string[];
  metadata: Record<string, unknown>;
  spans: IngestSpan[];
}

/** Builds one realistic trace that starts at `start`. */
export function makeTrace(r: Rand, start: number): DemoTrace {
  const env = r() < 0.8 ? 'prod' : 'staging';
  const roll = r();
  const id = hex(r, 32);
  const user = `user_${between(r, 100, 999)}`;

  if (roll < 0.45) {
    // Single proxied call.
    const slow = r() < 0.04;
    const s = llmSpan({ r, start, parentId: null, slow });
    return { id, name: pick(r, ['chat.completions', 'chat.completions', 'summarize', 'translate', 'classify-ticket']), source: 'proxy', tags: [env, pick(r, ['web', 'api', 'batch'])], metadata: { demo: true }, spans: [s] };
  }

  if (roll < 0.75) {
    // RAG question answering: retrieve -> rerank -> llm
    const root = hex(r, 16);
    const q = pick(r, QA)[0];
    let t = start + 2;
    const retrieve = child(r, root, 'vector_search', 'retrieval', t, between(r, 25, 180), { query: q, topK: 8, index: 'kb-articles' }, { hits: between(r, 3, 8), bestScore: Number((0.7 + r() * 0.25).toFixed(3)) });
    t = retrieve.endTime! + 1;
    const rerank = child(r, root, 'rerank', 'retrieval', t, between(r, 40, 220), { candidates: 8 }, { kept: 3 });
    t = rerank.endTime! + 1;
    const llm = llmSpan({ r, start: t, parentId: root, name: 'answer', question: q });
    const end = llm.endTime! + between(r, 1, 15);
    const rootSpan: IngestSpan = { id: root, parentId: null, name: 'rag-qa', kind: 'chain', startTime: start, endTime: end, status: llm.status, errorMessage: null, prompt: { question: q } };
    return { id, name: 'rag-qa', source: 'sdk', tags: [env, 'rag'], metadata: { demo: true, userId: user }, spans: [rootSpan, retrieve, rerank, llm] };
  }

  // Multi-step support agent with tools.
  const root = hex(r, 16);
  const q = pick(r, QA)[0];
  const spans: IngestSpan[] = [];
  let t = start + 3;
  const plan = llmSpan({ r, start: t, parentId: root, name: 'plan', question: q, spec: pick(r, MODELS.slice(0, 5)), forceError: false });
  spans.push(plan);
  t = plan.endTime! + 2;
  const steps = between(r, 1, 3);
  let failed = false;
  for (let i = 0; i < steps; i++) {
    const tool = pick(r, ['lookup_order', 'search_docs', 'get_customer', 'issue_refund', 'create_ticket']);
    const toolFail = r() < 0.05;
    const dur = between(r, 30, tool === 'issue_refund' ? 1400 : 500);
    const s = child(r, root, `tool:${tool}`, 'tool', t, dur, { args: { id: `A-${between(r, 1000, 9999)}` } }, toolFail ? undefined : { ok: true });
    if (toolFail) {
      s.status = 'error';
      s.errorMessage = `ToolError: ${tool} timed out after ${dur}ms`;
      failed = true;
    }
    spans.push(s);
    t = s.endTime! + 2;
    const think = llmSpan({ r, start: t, parentId: root, name: `step-${i + 1}`, question: q, spec: plan.model === 'llama3.1' ? MODELS[0] : undefined });
    spans.push(think);
    if (think.status === 'error') failed = true;
    t = think.endTime! + 2;
  }
  const rootSpan: IngestSpan = {
    id: root, parentId: null, name: 'support-agent', kind: 'agent', startTime: start, endTime: t + 5,
    status: failed ? 'error' : 'ok', errorMessage: null, prompt: { task: q }, response: failed ? undefined : { resolved: true },
  };
  return { id, name: 'support-agent', source: 'sdk', tags: [env, 'agent'], metadata: { demo: true, userId: user, agentVersion: '1.4.2' }, spans: [rootSpan, ...spans] };
}

/** Seeds `count` traces spread over the last `days` days, weighted toward recent working hours. */
export function seedDemo(store: Store, opts: { count?: number; days?: number; now?: number; seed?: number } = {}): number {
  const r = rng(opts.seed ?? 42);
  const now = opts.now ?? Date.now();
  const days = opts.days ?? 7;
  const count = opts.count ?? 320;
  const starts: number[] = [];
  while (starts.length < count) {
    const ago = Math.pow(r(), 1.35) * days * 86_400_000; // more recent traffic
    const t = now - ago - 60_000;
    const hour = new Date(t).getHours();
    const busy = hour >= 8 && hour <= 20 ? 1 : 0.35;
    if (r() < busy) starts.push(Math.round(t));
  }
  starts.sort((a, b) => a - b);
  for (const s of starts) {
    const t = makeTrace(r, s);
    store.recordTrace({ id: t.id, name: t.name, source: t.source, tags: t.tags, metadata: t.metadata, spans: t.spans });
  }
  return count;
}

/** Emits a fresh trace every few seconds so the live views move. Returns a stop function. */
export function startDemoTicker(store: Store, opts: { minMs?: number; maxMs?: number; seed?: number } = {}): () => void {
  const r = rng(opts.seed ?? Date.now() % 100_000);
  const min = opts.minMs ?? 2500;
  const max = opts.maxMs ?? 7000;
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    const t = makeTrace(r, Date.now());
    // Shift so the trace ends "now".
    const end = Math.max(...t.spans.map((s) => s.endTime ?? s.startTime));
    const shift = end - Date.now();
    for (const s of t.spans) {
      s.startTime -= shift;
      if (s.endTime != null) s.endTime -= shift;
    }
    store.recordTrace({ id: t.id, name: t.name, source: t.source, tags: t.tags, metadata: t.metadata, spans: t.spans });
    timer = setTimeout(tick, between(r, min, max));
    timer.unref();
  };
  timer = setTimeout(tick, between(r, min, max));
  timer.unref();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
