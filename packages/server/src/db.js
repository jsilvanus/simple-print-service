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
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  return db;
}
