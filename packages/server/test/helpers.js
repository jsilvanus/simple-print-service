import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildApp } from "../src/app.js";
import { openDatabase } from "../src/db.js";
import { LocalStorage } from "../src/storage.js";

/**
 * Builds an app with an in-memory database and a temporary storage directory.
 * @param {object} [options]
 * @param {number} [options.maxPdfBytes]
 */
export async function makeTestApp(options = {}) {
  const dir = mkdtempSync(join(tmpdir(), "sipsi-test-"));
  const db = openDatabase(":memory:");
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
