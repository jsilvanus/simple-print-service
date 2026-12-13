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
      enable_on TEXT,
      disable_on TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      canva_design_id TEXT,
      page_count INTEGER,
      thumbnail_key TEXT,
      tags TEXT NOT NULL DEFAULT '[]',
      position INTEGER NOT NULL DEFAULT 0,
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
    CREATE TABLE IF NOT EXISTS vouchers (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      pin_hash TEXT NOT NULL,
      pin_salt TEXT NOT NULL,
      sheets_total INTEGER NOT NULL,
      sheets_used INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      purpose TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS voucher_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      voucher_id TEXT,
      event TEXT NOT NULL CHECK (event IN ('issue', 'redeem', 'use', 'revoke', 'reject')),
      device_scope TEXT,
      sheets INTEGER,
      job_id TEXT,
      reason TEXT
    );
    CREATE INDEX IF NOT EXISTS print_jobs_scope_created ON print_jobs (scope, created_at);
    CREATE INDEX IF NOT EXISTS print_jobs_created ON print_jobs (created_at);
    CREATE INDEX IF NOT EXISTS voucher_audit_voucher_at ON voucher_audit (voucher_id, at);
  `);
  const jobCols = db.prepare("PRAGMA table_info(print_jobs)").all();
  if (!jobCols.some((c) => c.name === "voucher_id")) {
    db.exec("ALTER TABLE print_jobs ADD COLUMN voucher_id TEXT");
  }
  const cols = db.prepare("PRAGMA table_info(leaflets)").all();
  if (!cols.some((c) => c.name === "sides")) {
    db.exec("ALTER TABLE leaflets ADD COLUMN sides TEXT NOT NULL DEFAULT 'one-sided'");
  }
  if (!cols.some((c) => c.name === "enable_on")) {
    db.exec("ALTER TABLE leaflets ADD COLUMN enable_on TEXT");
  }
  if (!cols.some((c) => c.name === "disable_on")) {
    db.exec("ALTER TABLE leaflets ADD COLUMN disable_on TEXT");
  }
  if (!cols.some((c) => c.name === "canva_design_id")) {
    db.exec("ALTER TABLE leaflets ADD COLUMN canva_design_id TEXT");
  }
  if (!cols.some((c) => c.name === "page_count")) {
    db.exec("ALTER TABLE leaflets ADD COLUMN page_count INTEGER");
  }
  if (!cols.some((c) => c.name === "thumbnail_key")) {
    db.exec("ALTER TABLE leaflets ADD COLUMN thumbnail_key TEXT");
  }
  if (!cols.some((c) => c.name === "tags")) {
    db.exec("ALTER TABLE leaflets ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'");
  }
  if (!cols.some((c) => c.name === "is_active")) {
    db.exec("ALTER TABLE leaflets ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1");
  }
  if (!cols.some((c) => c.name === "position")) {
    db.exec("ALTER TABLE leaflets ADD COLUMN position INTEGER NOT NULL DEFAULT 0");
  }
  return db;
}
