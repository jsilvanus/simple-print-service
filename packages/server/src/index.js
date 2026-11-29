import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { buildApp, DEFAULT_MAX_PDF_BYTES } from "./app.js";
import { openDatabase } from "./db.js";
import { LocalStorage } from "./storage.js";

// Environment (SIPSI_ prefix). No IPs or secrets are defaulted in the repo.
const dataDir = process.env.SIPSI_DATA_DIR ?? "./data";
const port = Number(process.env.SIPSI_PORT ?? 3000);
const host = process.env.SIPSI_HOST ?? "127.0.0.1";
const maxPdfBytes = Number(process.env.SIPSI_MAX_PDF_BYTES ?? DEFAULT_MAX_PDF_BYTES);

mkdirSync(dataDir, { recursive: true });
const db = openDatabase(process.env.SIPSI_DATABASE ?? join(dataDir, "sipsi.sqlite"));
const storage = new LocalStorage(join(dataDir, "media"));
const app = await buildApp({ db, storage, maxPdfBytes, logger: true });

await app.listen({ port, host });
