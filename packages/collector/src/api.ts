import type { FastifyInstance } from 'fastify';
import type { Store } from './store.js';
import type { Health, TraceSummary } from './types.js';
import { parseFilters, parseIngest, parseRange, parseSettingsPatch, ValidationError } from './validate.js';
import { parsePricingTable } from './pricing.js';
import { describeUpstreams, type UpstreamOptions } from './proxy/config.js';
import { VERSION } from './version.js';
import { toOtlp } from './otel.js';

export interface ApiDeps {
  store: Store;
  upstream: UpstreamOptions;
  demo: boolean;
}

export function registerApi(app: FastifyInstance, { store, upstream, demo }: ApiDeps): void {
  app.get('/api/health', async (): Promise<Health> => ({ ok: true, version: VERSION, demo }));

  app.get('/api/traces', async (req) => store.listTraces(parseFilters(req.query)));

  app.get<{ Params: { id: string } }>('/api/traces/:id', async (req, reply) => {
    const t = store.getTrace(req.params.id);
    if (!t) return reply.code(404).send({ error: 'trace not found' });
    return t;
  });

  app.get<{ Params: { id: string } }>('/api/spans/:id', async (req, reply) => {
    const s = store.getSpan(req.params.id);
    if (!s) return reply.code(404).send({ error: 'span not found' });
    return s;
  });

  app.delete('/api/traces', async () => {
    store.clear();
    return { ok: true };
  });

  app.get('/api/stats', async (req) => store.stats(parseRange(req.query)));
  app.get('/api/facets', async () => store.facets());
  app.get('/api/upstreams', async () => describeUpstreams(upstream));

  app.post('/api/ingest', async (req, reply) => {
    const p = parseIngest(req.body);
    const t = store.recordTrace({ id: p.trace.id, name: p.trace.name, source: 'sdk', tags: p.trace.tags, metadata: p.trace.metadata, spans: p.spans });
    return reply.code(202).send({ id: t.id });
  });

  app.get('/api/settings', async () => store.getSettings());
  app.put('/api/settings', async (req) => store.updateSettings(parseSettingsPatch(req.body)));

  app.get('/api/pricing', async () => store.getPricing());
  app.put('/api/pricing', async (req) => {
    const table = parsePricingTable(req.body);
    if (!table) throw new ValidationError('pricing must be { models: { "<model>": { input: number>=0, output: number>=0 } } }');
    return store.setPricing(table);
  });

  app.get('/api/export', async (req, reply) => {
    const q = req.query as { format?: unknown };
    const format = q.format ?? 'json';
    if (format !== 'json' && format !== 'otlp') throw new ValidationError('format must be json or otlp');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    reply.header('content-type', 'application/json; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="llmscope-export-${format === 'otlp' ? 'otlp-' : ''}${stamp}.json"`);
    if (format === 'otlp') return toOtlp(store.iterateTraces());
    return { exportedAt: new Date().toISOString(), version: VERSION, traces: [...store.iterateTraces()] };
  });

  // Live updates for the dashboard (Server-Sent Events).
  app.get('/api/stream', (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    const onTrace = (t: TraceSummary) => res.write(`event: trace\ndata: ${JSON.stringify(t)}\n\n`);
    const onCleared = () => res.write('event: cleared\ndata: {}\n\n');
    const ping = setInterval(() => res.write('event: ping\ndata: {}\n\n'), 15_000);
    store.events.on('trace', onTrace);
    store.events.on('cleared', onCleared);
    req.raw.on('close', () => {
      clearInterval(ping);
      store.events.off('trace', onTrace);
      store.events.off('cleared', onCleared);
    });
  });
}
