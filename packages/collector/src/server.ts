import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './db.js';
import { Store } from './store.js';
import { CostEngine, loadDefaultPricing } from './pricing.js';
import { registerApi } from './api.js';
import { registerProxy } from './proxy/index.js';
import { registerReplay } from './proxy/replay.js';
import { ValidationError } from './validate.js';
import { seedDemo, startDemoTicker } from './demo.js';
import type { PricingTable } from './types.js';
import type { UpstreamOptions } from './proxy/config.js';

export interface ServerOptions {
  /** SQLite path, or ':memory:' (default). */
  dbPath?: string;
  /** Pricing table used until the user saves an override. Defaults to the bundled placeholder table. */
  pricing?: PricingTable;
  upstream?: UpstreamOptions;
  demo?: boolean;
  /** Directory with the built dashboard. null disables static serving. */
  staticDir?: string | null;
  /** Speed multiplier for the built-in mock provider's simulated latency (tests use 0). */
  mockSpeed?: number;
  /** In demo mode, emit a new fake trace every few seconds (default true). */
  demoTicker?: boolean;
}

export interface Built {
  app: FastifyInstance;
  store: Store;
}

export const DEFAULT_STATIC_DIR = fileURLToPath(new URL('../public', import.meta.url));

export async function buildServer(opts: ServerOptions = {}): Promise<Built> {
  const db = openDatabase(opts.dbPath ?? ':memory:');
  const store = new Store(db, new CostEngine(opts.pricing ?? loadDefaultPricing()));
  const upstream: UpstreamOptions = opts.upstream ?? { defaultProvider: 'mock', mock: true };

  // Logger is off on purpose: request/response bodies must never reach stdout.
  const app = Fastify({ logger: false, bodyLimit: 25 * 1024 * 1024 });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ValidationError) return reply.code(400).send({ error: err.message });
    const e = err as { statusCode?: unknown; message?: unknown };
    const message = typeof e.message === 'string' ? e.message : 'error';
    const status = typeof e.statusCode === 'number' && e.statusCode >= 400 ? e.statusCode : 500;
    if (status >= 500) console.error(`[llmscope] internal error: ${message}`);
    return reply.code(status).send({ error: status >= 500 ? 'internal error' : message });
  });

  registerApi(app, { store, upstream, demo: opts.demo ?? false });
  registerProxy(app, { store, upstream, mockSpeed: opts.mockSpeed });
  registerReplay(app, { store, upstream, mockSpeed: opts.mockSpeed });

  const retention = () => {
    const days = store.getSettings().retentionDays;
    if (days) store.prune(days);
  };
  retention();
  const timer = setInterval(retention, 3_600_000);
  timer.unref();

  const staticDir = opts.staticDir === undefined ? DEFAULT_STATIC_DIR : opts.staticDir;
  if (staticDir && existsSync(staticDir)) {
    await app.register(fastifyStatic, { root: staticDir, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      const url = req.url.split('?')[0] ?? '';
      // SPA fallback only for page routes; a missing asset (has an extension) must 404, not return HTML.
      if (req.method === 'GET' && !url.startsWith('/api') && !url.startsWith('/v1') && !/\.[a-z0-9]+$/i.test(url)) return reply.sendFile('index.html');
      return reply.code(404).send({ error: 'not found' });
    });
  }

  let stopTicker: (() => void) | null = null;
  if (opts.demo) {
    if (store.count() === 0) seedDemo(store);
    if (opts.demoTicker !== false) stopTicker = startDemoTicker(store);
  }

  app.addHook('onClose', async () => {
    stopTicker?.();
    clearInterval(timer);
    db.close();
  });

  return { app, store };
}
