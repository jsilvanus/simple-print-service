import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { buildApp, DEFAULT_MAX_PDF_BYTES } from "./app.js";
import { openDatabase } from "./db.js";
import { adminFromEnv } from "./admin-env.js";
import { createBearerAuth } from "./bearer-auth.js";
import { startDiscoveryRegistration } from "./discovery.js";
import { LocalStorage } from "./storage.js";
import { createPdfRendererFromEnv } from "./pdf-render.js";

// Environment (SIPSI_ prefix). No IPs or secrets are defaulted in the repo.
const dataDir = process.env.SIPSI_DATA_DIR ?? "./data";
// PostgreSQL in production (shared-Postgres pattern: one database owned by the app role). Absent: PGlite
// under SIPSI_DATA_DIR/pgdata, for local development only. See docs/DATABASE.md.
const databaseUrl = process.env.DATABASE_URL || null;
const port = Number(process.env.SIPSI_PORT ?? 3000);
const host = process.env.SIPSI_HOST ?? "127.0.0.1";
const maxPdfBytes = Number(process.env.SIPSI_MAX_PDF_BYTES ?? DEFAULT_MAX_PDF_BYTES);
const linkSecret = process.env.SIPSI_LINK_SECRET || null;
// Print vouchers are off without this (the redeem route answers 404).
const voucherSecret = process.env.SIPSI_VOUCHER_SECRET || null;
// PDF upload for voucher holders (docs/VOUCHERS.md). Off unless SIPSI_PHONE_PDF_UPLOAD=on; needs the voucher secret.
const phonePdfUpload = process.env.SIPSI_PHONE_PDF_UPLOAD === "on";
const maxVoucherPdfBytes = wholeEnv("SIPSI_MAX_VOUCHER_PDF_BYTES", 10 * 1024 * 1024);
const maxVoucherPdfPages = wholeEnv("SIPSI_MAX_VOUCHER_PDF_PAGES", 20);
// Signs the phone session cookie (and the admin session). Without it phones cannot print.
const sessionSecret = process.env.SIPSI_SESSION_SECRET || null;
// Public base URL: the sticker URL is <SIPSI_PUBLIC_URL>/p/<token>. https makes the phone cookie Secure.
const publicUrl = process.env.SIPSI_PUBLIC_URL || null;
const secureCookies = publicUrl !== null && new URL(publicUrl).protocol === "https:";
// Per-IP limit on the sticker page and job creation, per minute. Behind the reverse proxy set
// SIPSI_TRUST_PROXY=1 so that the client address comes from X-Forwarded-For, not the proxy.
const rateLimitPerMinute = Number(process.env.SIPSI_RATE_LIMIT_PER_MINUTE ?? 60);
const trustProxy = process.env.SIPSI_TRUST_PROXY === "1";
// Service callers (Tunnus client_credentials tokens, docs/SERVICES.md). Unset: service tokens are refused.
// The audience must be the SiPSi resource URI the Tunnus service clients are allowed to use.
const serviceResource = process.env.SIPSI_SERVICE_RESOURCE || null;
// Hard kill switch for service printing: "off" answers 503 to every service caller. Anything but on/off is an error.
const servicePrintingText = process.env.SIPSI_SERVICE_PRINTING ?? "on";
if (servicePrintingText !== "on" && servicePrintingText !== "off") {
  throw new Error("SIPSI_SERVICE_PRINTING must be on or off");
}
const servicePrinting = servicePrintingText;
// Audit rows (who printed, refusals, rejected tokens) are kept this many days, then purged hourly.
const auditRetentionDays = wholeEnv("SIPSI_AUDIT_RETENTION_DAYS", 90);
if (!sessionSecret) {
  console.warn("[sipsi] SIPSI_SESSION_SECRET is not set: phone sessions are off and phones cannot print.");
}

/** A whole number of at least 1 from the environment, or the default when unset. */
function wholeEnv(name, fallback) {
  const text = process.env[name];
  if (text === undefined || text === "") return fallback;
  if (!/^\d+$/.test(text) || Number(text) < 1) throw new Error(`${name} must be a whole number of at least 1`);
  return Number(text);
}

mkdirSync(dataDir, { recursive: true });
if (!databaseUrl) {
  console.warn(
    `[sipsi] DATABASE_URL is not set: using PGlite (embedded Postgres) in ${join(dataDir, "pgdata")}. This is for local development, not for production.`,
  );
}
// Opens the database and applies pending migrations before the server listens.
const db = await openDatabase({ url: databaseUrl, dataDir });
const storage = new LocalStorage(join(dataDir, "media"));

// Admin sign-in (Tunnus). Without the settings, every admin route answers 403.
const admin = adminFromEnv(process.env, { log: (message) => console.warn(`[sipsi] ${message}`) });
if (serviceResource && !process.env.SIPSI_TUNNUS_ISSUER) {
  console.warn("[sipsi] SIPSI_SERVICE_RESOURCE is set but SIPSI_TUNNUS_ISSUER is not: service tokens are refused.");
}
const bearerAuth = process.env.SIPSI_TUNNUS_ISSUER
  ? createBearerAuth({
      issuer: process.env.SIPSI_TUNNUS_ISSUER,
      adminGroup: process.env.SIPSI_ADMIN_GROUP || "",
      publishGroups: (process.env.SIPSI_PUBLISH_GROUPS || "").split(",").map((g) => g.trim()).filter(Boolean),
    })
  : null;

// Fails at start-up when WORK_BACKEND=local and poppler is missing, or WORK_BACKEND=fleet is misconfigured.
const pdfRenderer = await createPdfRendererFromEnv(process.env);

// Generators (docs/GENERATORS.md). The church-year source is an env setting; the event list has its URL in its
// generator config. Interval in minutes for the scheduler; 0 turns it off.
const generatorIntervalText = process.env.SIPSI_GENERATORS_INTERVAL_MIN ?? "60";
const generatorIntervalMin = Number(generatorIntervalText);
if (!/^\d+$/.test(generatorIntervalText) || !Number.isSafeInteger(generatorIntervalMin)) {
  throw new Error("SIPSI_GENERATORS_INTERVAL_MIN must be a whole number of minutes (0 turns the generators off)");
}
const generatorSources = {
  annoUrl: process.env.SIPSI_ANNO_URL || null,
  annoToken: process.env.SIPSI_ANNO_TOKEN || "",
};

const app = await buildApp({
  db,
  storage,
  pdfRenderer,
  maxPdfBytes,
  linkSecret,
  voucherSecret,
  phonePdfUpload,
  maxVoucherPdfBytes,
  maxVoucherPdfPages,
  sessionSecret,
  publicUrl,
  secureCookies,
  rateLimitPerMinute: Number.isInteger(rateLimitPerMinute) && rateLimitPerMinute > 0 ? rateLimitPerMinute : 60,
  trustProxy,
  logger: true,
  resolveAdmin: admin?.resolveAdmin,
  adminAuth: admin?.adminAuth ?? null,
  verifyBearer: bearerAuth?.verifyRequest ?? null,
  bearer: serviceResource ? bearerAuth : null,
  serviceResource,
  servicePrinting,
  auditRetentionDays,
  generatorSources,
  generatorLog: (message) => console.warn(`[sipsi] ${message}`),
});

await app.listen({ port, host });
const generatorsRunning = app.sipsi.generators.start(generatorIntervalMin);
if (generatorsRunning) console.log(`[sipsi] generators run every ${generatorIntervalMin} min`);

// Voucher uploads older than a day (and printed) are removed. Once at start-up, then hourly.
const purgeUploads = () =>
  app.sipsi.uploads.purge().catch((error) => console.warn(`[sipsi] voucher upload purge failed: ${error.message}`));
void purgeUploads();
// Audit rows past their retention and idempotency keys past 24 hours. Same schedule as the uploads.
const purgeRecords = () =>
  app.sipsi.purgeRecords().catch((error) => console.warn(`[sipsi] audit purge failed: ${error.message}`));
void purgeRecords();
const purgeTimer = setInterval(() => {
  void purgeUploads();
  void purgeRecords();
}, 60 * 60 * 1000);
purgeTimer.unref?.();

let discovery = null;
if (
  process.env.SIPSI_TUNNUS_ISSUER &&
  process.env.SIPSI_TUNNUS_CLIENT_ID &&
  process.env.SIPSI_TUNNUS_CLIENT_SECRET &&
  process.env.SIPSI_PUBLIC_URL
) {
  discovery = startDiscoveryRegistration({
    tunnusUrl: process.env.SIPSI_TUNNUS_ISSUER,
    clientId: process.env.SIPSI_TUNNUS_CLIENT_ID,
    clientSecret: process.env.SIPSI_TUNNUS_CLIENT_SECRET,
    publicUrl: process.env.SIPSI_PUBLIC_URL,
    serviceId: process.env.SIPSI_DISCOVERY_SERVICE_ID || "sipsi",
    serviceName:
      process.env.SIPSI_DISCOVERY_SERVICE_NAME ||
      `Sipsi (${process.env.SIPSI_DISCOVERY_ORGANIZATION || "Riihimäen seurakunta"})`,
    venue: process.env.SIPSI_DISCOVERY_VENUE || "parish-wide",
    organization: process.env.SIPSI_DISCOVERY_ORGANIZATION || "Riihimäen seurakunta",
    log: (message) => console.log(`[sipsi] ${message}`),
  });
}

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    app.sipsi.generators.stop();
    clearInterval(purgeTimer);
    void Promise.resolve(discovery?.stop())
      .then(() => db.close())
      .catch((error) => console.error(`[sipsi] shutdown: ${error.message}`))
      .finally(() => process.exit(0));
  });
}
