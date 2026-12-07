import { getConfig } from './config.js';
import type { IngestPayload } from './types.js';

const pending = new Set<Promise<void>>();
let warned = false;

/** Ships a finished trace. Never throws into user code. */
export function send(payload: IngestPayload): void {
  const cfg = getConfig();
  if (!cfg.enabled) return;
  const p = (async () => {
    try {
      const res = await cfg.fetch(`${cfg.endpoint.replace(/\/+$/, '')}/api/ingest`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`llmscope collector responded ${res.status}`);
      await res.text().catch(() => undefined);
    } catch (err) {
      if (cfg.onError) cfg.onError(err);
      else if (!warned) {
        warned = true;
        console.warn(`[llmscope] could not reach collector at ${cfg.endpoint} (${err instanceof Error ? err.message : 'unknown error'}); traces are being dropped.`);
      }
    }
  })();
  pending.add(p);
  void p.finally(() => pending.delete(p));
}

/** Resolves once every in-flight trace has been delivered (or failed). Call before process exit. */
export async function flush(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}
