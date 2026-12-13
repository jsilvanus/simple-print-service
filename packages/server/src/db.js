import { mkdirSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { PGlite } from "@electric-sql/pglite";
import { MIGRATIONS } from "./migrations.js";

/**
 * Database access for SiPSi. Production uses PostgreSQL through DATABASE_URL; development and
 * tests use PGlite (Postgres in-process, same SQL dialect). Both are wrapped in one small adapter,
 * so the stores never see the difference.
 *
 * Adapter API (every method is async):
 *   query(sql, params?)  -> { rows, rowCount }        placeholders are $1, $2, ...
 *   tx(async (q) => ...) -> result of the callback      BEGIN/COMMIT on one connection; a throw rolls back
 *   close()              -> void
 *
 * Column types: int8 and numeric come back as JS numbers (not strings or BigInt). Timestamps are
 * TEXT columns holding ISO strings, as before.
 *
 * @typedef {(sql: string, params?: unknown[]) => Promise<{ rows: any[], rowCount: number }>} Query
 * @typedef {{
 *   kind: "postgres" | "pglite",
 *   query: Query,
 *   tx: <T>(fn: (q: Query) => Promise<T>) => Promise<T>,
 *   close: () => Promise<void>,
 * }} Database
 */

const INT8 = 20;
const NUMERIC = 1700;

/** Result parsers shared by both drivers: int8 and numeric become JS numbers. */
const PARSERS = Object.freeze({
  [INT8]: (value) => Number(value),
  [NUMERIC]: (value) => Number(value),
});

/** Options for every PGlite instance: the same result types as the pg Pool. */
export const PGLITE_OPTIONS = Object.freeze({ parsers: PARSERS });

/** @param {any} raw a driver result */
function toResult(raw) {
  const rows = raw.rows ?? [];
  return { rows, rowCount: raw.rowCount ?? raw.affectedRows ?? rows.length };
}

/**
 * Opens the database and brings the schema up to date (see migrations.js).
 *
 * - `url` (DATABASE_URL): PostgreSQL through a pg Pool.
 * - no url, `dataDir`: PGlite stored under `<dataDir>/pgdata`.
 * - neither: PGlite in memory (tests).
 *
 * @param {{ url?: string | null, dataDir?: string | null }} [options]
 * @returns {Promise<Database>}
 */
export async function openDatabase({ url = null, dataDir = null } = {}) {
  const db = url ? openPostgres(url) : openPglite(dataDir);
  try {
    await runMigrations(db);
  } catch (error) {
    await db.close();
    throw error;
  }
  return db;
}

/** @param {string} url */
function openPostgres(url) {
  const pool = new pg.Pool({
    connectionString: url,
    types: {
      getTypeParser: (oid, format) => (PARSERS[oid] ? PARSERS[oid] : pg.types.getTypeParser(oid, format)),
    },
  });
  // An idle connection that fails must not take the process down; the next query opens a new one.
  pool.on("error", (error) => console.error(`[sipsi] database connection error: ${error.message}`));

  /** @type {Query} */
  const query = async (sql, params = []) => toResult(await pool.query(sql, params));

  return {
    kind: "postgres",
    query,
    tx: async (fn) => {
      const client = await pool.connect();
      let broken = false;
      try {
        await client.query("BEGIN");
        const q = async (sql, params = []) => toResult(await client.query(sql, params));
        const result = await fn(q);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {
          broken = true;
        });
        throw error;
      } finally {
        client.release(broken || undefined);
      }
    },
    close: () => pool.end(),
  };
}

/** @param {string | null} dataDir */
function openPglite(dataDir) {
  if (dataDir) {
    const path = join(dataDir, "pgdata");
    mkdirSync(path, { recursive: true });
    return wrapPglite(new PGlite({ ...PGLITE_OPTIONS, dataDir: path }));
  }
  return wrapPglite(new PGlite(PGLITE_OPTIONS));
}

/**
 * Wraps a PGlite instance in the adapter (no migrations). Used by openDatabase and by tests, which
 * restore a migrated snapshot into a fresh instance (see test/helpers.js).
 * @param {import("@electric-sql/pglite").PGlite} pglite an instance created with PGLITE_OPTIONS
 * @returns {Database}
 */
export function wrapPglite(pglite) {
  /** @type {Query} */
  const query = async (sql, params = []) => toResult(await pglite.query(sql, params));

  return {
    kind: "pglite",
    query,
    tx: (fn) =>
      pglite.transaction((tx) =>
        fn(async (sql, params = []) => toResult(await tx.query(sql, params))),
      ),
    close: () => pglite.close(),
  };
}

/** Arbitrary constant for pg_advisory_xact_lock: one migration runner at a time, across replicas. */
const MIGRATION_LOCK = 730_011_001;

/**
 * Applies every migration that is not recorded in schema_migrations yet. The whole run holds a
 * transaction-scoped advisory lock, so two replicas starting together apply each migration once.
 * Safe to call on every start-up.
 * @param {Database} db
 * @param {ReadonlyArray<{ version: number, name: string, statements: string[] }>} [migrations]
 * @returns {Promise<number[]>} versions applied by this call
 */
export async function runMigrations(db, migrations = MIGRATIONS) {
  assertOrdered(migrations);
  return db.tx(async (q) => {
    await q("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK]);
    await q(
      "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
    );
    const { rows } = await q("SELECT version FROM schema_migrations");
    const done = new Set(rows.map((row) => row.version));
    const applied = [];
    for (const migration of migrations) {
      if (done.has(migration.version)) continue;
      for (const statement of migration.statements) await q(statement);
      const stamp = new Date().toISOString().replace("Z", "");
      await q("INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)", [migration.version, stamp]);
      applied.push(migration.version);
    }
    return applied;
  });
}

/** @param {ReadonlyArray<{ version: number }>} migrations */
function assertOrdered(migrations) {
  let previous = 0;
  for (const migration of migrations) {
    if (!Number.isInteger(migration.version) || migration.version <= previous) {
      throw new Error(`migrations must have increasing whole-number versions (version ${migration.version})`);
    }
    previous = migration.version;
  }
}
