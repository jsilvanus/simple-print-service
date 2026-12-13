import { test, after } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { MIGRATIONS } from "../src/migrations.js";
import { openDatabase, PGLITE_OPTIONS, runMigrations, wrapPglite } from "../src/db.js";

/** Databases opened by the tests of this file; all are closed when the file ends. */
const opened = [];

/** A fresh, empty in-process database for one test. */
function freshDb() {
  const db = wrapPglite(new PGlite(PGLITE_OPTIONS));
  opened.push(db);
  return db;
}

after(async () => {
  for (const db of opened) await db.close().catch(() => {});
});

/** Migration v1 as it was before print vouchers and leaflet tags existed. */
const LEGACY_LEAFLETS = {
  version: 1,
  name: "leaflets before tags",
  statements: [
    `CREATE TABLE leaflets (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      storage_key TEXT,
      size_bytes INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`,
    `INSERT INTO leaflets (id, title, description, created_at, updated_at)
     VALUES ('legacy-1', 'Legacy', 'Desc', '2026-01-01T00:00:00', '2026-01-01T00:00:00')`,
  ],
};

test("start-up migrations create the schema and record every version once", async () => {
  const db = await openDatabase({});
  opened.push(db);
  const { rows } = await db.query("SELECT version, applied_at FROM schema_migrations ORDER BY version");
  assert.deepEqual(rows.map((row) => row.version), MIGRATIONS.map((m) => m.version));
  assert.match(rows[0].applied_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/, "applied_at is an ISO text stamp");

  const tables = await db.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename");
  const names = tables.rows.map((row) => row.tablename);
  for (const table of ["leaflets", "print_jobs", "device_tokens", "vouchers", "voucher_audit", "schema_migrations"]) {
    assert.ok(names.includes(table), `table ${table} exists`);
  }
});

test("migrations are idempotent: a second start-up applies nothing and changes nothing", async () => {
  const db = freshDb();
  assert.deepEqual(await runMigrations(db), MIGRATIONS.map((m) => m.version));
  assert.deepEqual(await runMigrations(db), [], "nothing new the second time");
  const { rows } = await db.query("SELECT COUNT(*) AS n FROM schema_migrations");
  assert.equal(rows[0].n, MIGRATIONS.length);
});

test("int8 and numeric results come back as JS numbers, not strings or BigInt", async () => {
  const db = freshDb();
  await runMigrations(db);
  await db.query("INSERT INTO leaflets (id, title, created_at, updated_at) VALUES ('l1', 'Kutsu', '2026-01-01', '2026-01-01')");
  await db.query(
    "INSERT INTO print_jobs (id, leaflet_id, scope, copies, color, sheets, status, created_at, updated_at) VALUES ('j1', 'l1', 'device:x', 3, 1, 3, 'DONE', '2026-01-01', '2026-01-01')",
  );
  const { rows } = await db.query(
    "SELECT COUNT(*) AS n, SUM(copies) AS total, 9007199254740 ::int8 AS big, 2.5 ::numeric AS fraction FROM print_jobs",
  );
  assert.equal(typeof rows[0].n, "number");
  assert.equal(rows[0].n, 1);
  assert.equal(typeof rows[0].total, "number");
  assert.equal(rows[0].total, 3);
  assert.equal(rows[0].big, 9007199254740);
  assert.equal(typeof rows[0].fraction, "number");
  assert.equal(rows[0].fraction, 2.5);
});

test("a failed transaction leaves nothing behind", async () => {
  const db = freshDb();
  await runMigrations(db);
  await assert.rejects(
    db.tx(async (q) => {
      await q("INSERT INTO leaflets (id, title, created_at, updated_at) VALUES ('t1', 'Tilapäinen', '2026-01-01', '2026-01-01')");
      throw new Error("refused");
    }),
    /refused/,
  );
  const { rows } = await db.query("SELECT COUNT(*) AS n FROM leaflets");
  assert.equal(rows[0].n, 0);
});

test("a failing migration rolls the whole run back and records nothing", async () => {
  const db = freshDb();
  const broken = [
    { version: 1, name: "ok", statements: ["CREATE TABLE a (id INTEGER)"] },
    { version: 2, name: "broken", statements: ["CREATE TABLE b (id INTEGER)", "ALTER TABLE missing ADD COLUMN c INTEGER"] },
  ];
  await assert.rejects(runMigrations(db, broken));
  const { rows } = await db.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('a', 'b', 'schema_migrations')");
  assert.deepEqual(rows, [], "no table from the run is left and no version is recorded");
});

test("an upgrade keeps existing rows and gives new columns their defaults", async () => {
  const db = freshDb();
  // The database as the first release left it: only version 1 applied.
  await runMigrations(db, [LEGACY_LEAFLETS]);

  const upgrade = [
    LEGACY_LEAFLETS,
    { version: 2, name: "leaflet tags", statements: ["ALTER TABLE leaflets ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'"] },
    { version: 3, name: "leaflet position", statements: ["ALTER TABLE leaflets ADD COLUMN position INTEGER NOT NULL DEFAULT 0"] },
    {
      version: 4,
      name: "voucher id on jobs",
      statements: [
        "CREATE TABLE print_jobs (id TEXT PRIMARY KEY, leaflet_id TEXT NOT NULL)",
        "INSERT INTO print_jobs (id, leaflet_id) VALUES ('old-job', 'legacy-1')",
        "ALTER TABLE print_jobs ADD COLUMN voucher_id TEXT",
      ],
    },
  ];
  assert.deepEqual(await runMigrations(db, upgrade), [2, 3, 4]);

  const row = (await db.query("SELECT tags, position FROM leaflets WHERE id = 'legacy-1'")).rows[0];
  assert.equal(row.tags, "[]");
  assert.equal(row.position, 0);
  const job = (await db.query("SELECT voucher_id FROM print_jobs WHERE id = 'old-job'")).rows[0];
  assert.equal(job.voucher_id, null);
  assert.deepEqual(await runMigrations(db, upgrade), [], "reopening after the upgrade is safe");
  assert.equal((await db.query("SELECT COUNT(*) AS n FROM print_jobs")).rows[0].n, 1);
});

test("migration versions must increase", async () => {
  const db = freshDb();
  await assert.rejects(runMigrations(db, [{ version: 2, statements: [] }, { version: 2, statements: [] }]), /increasing/);
});

// Opt-in: runs the same checks on a real PostgreSQL. Set TEST_DATABASE_URL to a scratch database
// (the migrations are applied to it). Without the variable the test is skipped.
test(
  "migrations and types work on a real PostgreSQL (TEST_DATABASE_URL)",
  { skip: process.env.TEST_DATABASE_URL ? false : "set TEST_DATABASE_URL to run against PostgreSQL" },
  async () => {
    const db = await openDatabase({ url: process.env.TEST_DATABASE_URL });
    try {
      assert.equal(db.kind, "postgres");
      await runMigrations(db);
      assert.deepEqual(await runMigrations(db), []);
      const { rows } = await db.query("SELECT COUNT(*) AS n, 9007199254740 ::int8 AS big FROM schema_migrations");
      assert.equal(typeof rows[0].n, "number");
      assert.equal(rows[0].big, 9007199254740);
    } finally {
      await db.close();
    }
  },
);
