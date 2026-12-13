import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "@simple-print/server/src/app.js";
import { openDatabase } from "@simple-print/server/src/db.js";
import { LocalStorage } from "@simple-print/server/src/storage.js";
import { main } from "../src/cli.js";

/**
 * Starts the real SiPSi server app (packages/server) on an embedded PGlite database, listening on
 * port 0 of 127.0.0.1. The caller closes it with close(). Options go to buildApp (resolveAdmin,
 * verifyBearer, ...).
 * @param {Record<string, unknown>} [options]
 */
export async function startServer(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sipsi-cli-test-"));
  const db = await openDatabase({ url: null, dataDir: dir });
  const storage = new LocalStorage(join(dir, "media"));
  const app = await buildApp({ db, storage, ...options });
  const url = await app.listen({ port: 0, host: "127.0.0.1" });
  return {
    url,
    app,
    async close() {
      await app.close();
      await db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Collects written text. */
export function collector() {
  const chunks = [];
  return {
    write(text) {
      chunks.push(String(text));
    },
    text() {
      return chunks.join("");
    },
  };
}

/**
 * Runs the CLI in-process and captures its output.
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} env
 */
export async function runCli(argv, env) {
  const stdout = collector();
  const stderr = collector();
  const code = await main(argv, { env, stdout, stderr });
  return { code, stdout: stdout.text(), stderr: stderr.text() };
}

/** Writes a small PDF-looking file and returns its path. */
export function writeFakePdf(dir, name = "leaflet.pdf") {
  const path = join(dir, name);
  const body = Buffer.alloc(200, 0x20);
  body.write("%PDF-1.4\n", 0, "latin1");
  writeFileSync(path, body);
  return path;
}

/** A fresh temporary directory for files a test writes. */
export function tempDir() {
  return mkdtempSync(join(tmpdir(), "sipsi-cli-files-"));
}
