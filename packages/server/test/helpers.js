import { after } from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { buildApp } from "../src/app.js";
import { PGLITE_OPTIONS, runMigrations, wrapPglite } from "../src/db.js";
import { LocalStorage } from "../src/storage.js";

/**
 * One PGlite (in-process Postgres) per test file: node --test runs each file in its own process,
 * and the tests of a file run one after another. Every test starts from empty tables (see makeDb).
 * It is closed when the file's tests end: an open instance keeps the process alive for about 10 s.
 */
let shared = null;

function sharedDb() {
  shared ??= (async () => {
    const db = wrapPglite(new PGlite(PGLITE_OPTIONS));
    await runMigrations(db);
    return db;
  })();
  return shared;
}

// Registered when this module loads, so it is a hook of the whole test file (not of one test).
after(async () => {
  if (shared) await (await shared).close();
});

/** Empties every table the schema has (not schema_migrations), so the next test starts clean. */
async function truncateAll(db) {
  const { rows } = await db.query(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'",
  );
  if (rows.length) {
    const names = rows.map((row) => `"${row.tablename}"`).join(", ");
    await db.query(`TRUNCATE ${names} RESTART IDENTITY`);
  }
}

/**
 * The migrated, empty database of this test file.
 * @returns {Promise<import("../src/db.js").Database>}
 */
export async function makeDb() {
  const db = await sharedDb();
  await truncateAll(db);
  return db;
}

/**
 * Builds an app on the test database and a temporary storage directory.
 * @param {object} [options]
 * @param {number} [options.maxPdfBytes]
 */
export async function makeTestApp(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sipsi-test-"));
  const db = await makeDb();
  const storage = new LocalStorage(dir);
  const app = await buildApp({ db, storage, ...options });
  return { app, db, storage, dir };
}

/**
 * Builds a multipart/form-data body with one file field.
 * @param {string} fieldName
 * @param {Buffer} content
 * @param {string} filename
 * @returns {{ payload: Buffer, headers: Record<string, string> }}
 */
export function multipartFile(fieldName, content, filename = "leaflet.pdf") {
  const boundary = "----sipsi-test-boundary";
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\nContent-Type: application/pdf\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    payload: Buffer.concat([head, content, tail]),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  };
}

/** A minimal PDF-looking buffer (signature plus padding). */
export function fakePdf(size = 200) {
  const body = Buffer.alloc(size, 0x20);
  body.write("%PDF-1.4\n", 0, "latin1");
  return body;
}
