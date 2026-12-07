import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type DB = Database.Database;

const METRIC_COLUMNS = `
  model TEXT,
  provider TEXT,
  start_time INTEGER NOT NULL,
  end_time INTEGER,
  latency_ms INTEGER,
  ttft_ms INTEGER,
  input_tokens INTEGER,
  output_tokens INTEGER,
  tokens_estimated INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL,
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','error')),
  error_message TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  metadata TEXT NOT NULL DEFAULT '{}'`;

/** Append-only. Never edit a shipped migration; add a new one. */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE traces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    source TEXT NOT NULL,
    span_count INTEGER NOT NULL DEFAULT 0,
    ${METRIC_COLUMNS}
  );
  CREATE TABLE spans (
    id TEXT PRIMARY KEY,
    trace_id TEXT NOT NULL REFERENCES traces(id) ON DELETE CASCADE,
    parent_id TEXT,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'custom',
    streaming INTEGER NOT NULL DEFAULT 0,
    prompt TEXT,
    response TEXT,
    ${METRIC_COLUMNS}
  );
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE INDEX idx_traces_start ON traces(start_time DESC);
  CREATE INDEX idx_traces_model ON traces(model);
  CREATE INDEX idx_traces_status ON traces(status);
  CREATE INDEX idx_spans_trace ON spans(trace_id);
  CREATE INDEX idx_spans_start ON spans(start_time);
  CREATE INDEX idx_spans_kind_start ON spans(kind, start_time);
  `,
];

/** Applies pending migrations. Returns how many were applied. */
export function migrate(db: DB): number {
  const current = db.pragma('user_version', { simple: true }) as number;
  let applied = 0;
  for (let v = current; v < MIGRATIONS.length; v++) {
    const sql = MIGRATIONS[v];
    if (sql === undefined) break;
    db.transaction(() => {
      db.exec(sql);
      db.pragma(`user_version = ${v + 1}`);
    })();
    applied++;
  }
  return applied;
}

export function openDatabase(path: string): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  if (path !== ':memory:') db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 3000');
  migrate(db);
  return db;
}
