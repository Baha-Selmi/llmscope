#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { buildServer } from './server.js';
import { upstreamsFromEnv } from './proxy/config.js';
import type { ProviderName } from './types.js';
import { VERSION } from './version.js';

const HELP = `llmscope ${VERSION} — local-first LLM observability

Usage
  npx llmscope [options]

Options
  -p, --port <n>            Port to listen on (default 7337, env LLMSCOPE_PORT)
      --host <addr>         Interface to bind (default 127.0.0.1). Use 0.0.0.0 only on trusted networks.
      --db <path>           SQLite file (default ~/.llmscope/llmscope.db, env LLMSCOPE_DB)
      --demo                In-memory database seeded with realistic fake traces + live traffic
      --upstream <name>     Default proxy upstream: openai | anthropic | ollama | mock
                            (default openai; mock in --demo)
      --retention-days <n>  Delete traces older than n days
  -v, --version             Print version
  -h, --help                Show this help

Environment
  OPENAI_API_KEY, OPENAI_BASE_URL, ANTHROPIC_API_KEY, ANTHROPIC_BASE_URL, OLLAMA_BASE_URL

Point your OpenAI-compatible client at http://127.0.0.1:<port>/v1 to start tracing.
llmscope sends no telemetry; the only outbound calls go to the upstream you configure.`;

const PROVIDERS: readonly ProviderName[] = ['openai', 'anthropic', 'ollama', 'mock'];

function fail(msg: string): never {
  console.error(`llmscope: ${msg}\nRun "llmscope --help" for usage.`);
  process.exit(1);
}

async function main(): Promise<void> {
  let args;
  try {
    args = parseArgs({
      options: {
        port: { type: 'string', short: 'p' },
        host: { type: 'string' },
        db: { type: 'string' },
        demo: { type: 'boolean', default: false },
        upstream: { type: 'string' },
        'retention-days': { type: 'string' },
        version: { type: 'boolean', short: 'v' },
        help: { type: 'boolean', short: 'h' },
      },
      strict: true,
    }).values;
  } catch (e) {
    fail(e instanceof Error ? e.message : 'invalid arguments');
  }
  if (args.help) {
    console.log(HELP);
    return;
  }
  if (args.version) {
    console.log(VERSION);
    return;
  }

  const port = Number(args.port ?? process.env.LLMSCOPE_PORT ?? 7337);
  if (!Number.isInteger(port) || port < 0 || port > 65535) fail(`invalid port "${args.port}"`);
  const host = args.host ?? '127.0.0.1';
  const demo = args.demo === true;
  const upstreamName = (args.upstream ?? (demo ? 'mock' : 'openai')) as ProviderName;
  if (!PROVIDERS.includes(upstreamName)) fail(`--upstream must be one of ${PROVIDERS.join(', ')}`);
  const dbPath = demo ? ':memory:' : (args.db ?? process.env.LLMSCOPE_DB ?? join(homedir(), '.llmscope', 'llmscope.db'));
  let retention: number | undefined;
  if (args['retention-days'] !== undefined) {
    retention = Number(args['retention-days']);
    if (!Number.isInteger(retention) || retention < 1) fail('--retention-days must be a positive integer');
  }

  const { app, store } = await buildServer({
    dbPath,
    demo,
    upstream: upstreamsFromEnv(process.env, upstreamName, demo),
  });
  if (retention !== undefined) {
    store.updateSettings({ retentionDays: retention });
    store.prune(retention);
  }

  try {
    await app.listen({ port, host });
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    if (code === 'EADDRINUSE') fail(`port ${port} is already in use. Try --port ${port + 1}`);
    fail(e instanceof Error ? e.message : 'failed to start');
  }

  const addr = app.server.address();
  const actualPort = addr && typeof addr === 'object' ? addr.port : port;
  const shownHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const url = `http://${shownHost.includes(':') ? `[${shownHost}]` : shownHost}:${actualPort}`;
  const loopback = ['127.0.0.1', 'localhost', '::1'].includes(host);
  console.log(
    [
      '',
      `  llmscope ${VERSION}${demo ? '  (demo mode: in-memory data, mock upstream)' : ''}`,
      '',
      `  Dashboard   ${url}`,
      `  Proxy       ${url}/v1   (OpenAI-compatible; default upstream: ${upstreamName})`,
      `  SDK         configure({ endpoint: '${url}' })`,
      `  Database    ${dbPath === ':memory:' ? 'in-memory (discarded on exit)' : dbPath}`,
      '',
      '  No telemetry. Redaction is on. Prompts are never logged to this terminal.',
      loopback ? '' : `\n  WARNING: bound to ${host} — anyone on your network can read your traces.\n`,
    ].join('\n'),
  );

  const shutdown = () => {
    void app.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main();
