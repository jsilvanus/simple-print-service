import { DatabaseSync } from "node:sqlite";

/**
 * Opens the SQLite database and creates the schema if it is missing.
 * Postgres is planned for production; this module is the SQLite dev path.
 * @param {string} [file=":memory:"] Database file, or ":memory:" for tests.
 * @returns {DatabaseSync}
 */
export function openDatabase(file = ":memory:") {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS leaflets (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      storage_key TEXT,
      size_bytes INTEGER,
      sides TEXT NOT NULL DEFAULT 'one-sided',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS print_jobs (
      id TEXT PRIMARY KEY,
      leaflet_id TEXT NOT NULL REFERENCES leaflets(id) ON DELETE RESTRICT,
      scope TEXT NOT NULL,
      copies INTEGER NOT NULL,
      color INTEGER NOT NULL,
      sheets INTEGER NOT NULL,
      status TEXT NOT NULL,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS device_tokens (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL,
      revoked_at TEXT,
      last_seen_at TEXT,
      supplies_json TEXT,
      supplies_at TEXT
    );
    CREATE INDEX IF NOT EXISTS print_jobs_scope_created ON print_jobs (scope, created_at);
    CREATE INDEX IF NOT EXISTS print_jobs_created ON print_jobs (created_at);
  `);
  const cols = db.prepare("PRAGMA table_info(leaflets)").all();
  if (!cols.some((c) => c.name === "sides")) {
    db.exec("ALTER TABLE leaflets ADD COLUMN sides TEXT NOT NULL DEFAULT 'one-sided'");
  }
  return db;
}
