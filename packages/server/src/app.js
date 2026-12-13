import Fastify from "fastify";
import multipart from "@fastify/multipart";
import websocket from "@fastify/websocket";
import { HttpError } from "./errors.js";
import { createLeafletStore } from "./leaflets.js";
import { registerLeafletRoutes } from "./routes/leaflets.js";
import { openapiDocument } from "./openapi.js";
import { createQuota } from "./quota.js";
import { createSettingsStore, createStickerStore } from "./settings.js";
import { createPhoneSessions, createScopeResolver } from "./phone-session.js";
import { createRateLimiter } from "./rate-limit.js";
import { registerPhoneRoutes } from "./routes/phone-page.js";
import { registerAdminSettingsRoutes } from "./routes/admin-settings.js";
import { createJobStore } from "./jobs.js";
import { registerJobRoutes } from "./routes/jobs.js";
import { registerSignedRoutes } from "./routes/signed.js";
import { createDeviceStore } from "./devices.js";
import { createAgentHub } from "./agent-hub.js";
import { registerAdminDeviceRoutes } from "./routes/admin-devices.js";
import { registerAdminLeafletRoutes } from "./routes/admin-leaflets.js";
import { registerAdminPage } from "./routes/admin-page.js";
import { registerAdminAuthRoutes } from "./routes/admin-auth.js";
import { registerAdminJobRoutes } from "./routes/admin-jobs.js";
import { createVoucherStore } from "./vouchers.js";
import { registerVoucherRoutes, registerVoucherUploadRoutes } from "./routes/vouchers.js";
import { createVoucherUploads, DEFAULT_MAX_VOUCHER_PDF_BYTES, DEFAULT_MAX_VOUCHER_PDF_PAGES } from "./voucher-upload.js";
import { registerAdminVoucherRoutes } from "./routes/admin-vouchers.js";
import { createGenerators } from "./generators/index.js";
import { registerAdminGeneratorRoutes } from "./routes/admin-generators.js";

export const DEFAULT_MAX_PDF_BYTES = 20 * 1024 * 1024;

/**
 * Builds the SiPSi HTTP app. Nothing listens until the caller calls listen().
 * @param {object} options
 * @param {import("./db.js").Database} options.db PostgreSQL or PGlite adapter (see db.js)
 * @param {import("./storage.js").LocalStorage} options.storage
 * @param {number} [options.maxPdfBytes]
 * @param {boolean} [options.logger]
 * @param {(request: import("fastify").FastifyRequest) => Promise<string | null>} [options.resolveScope]
 *   Maps a request to who prints ("phone:..." or "device:..."). Default: the phone session cookie
 *   and the device bearer tokens (see phone-session.js).
 * @param {Partial<import("./quota.js").DEFAULT_LIMITS>} [options.limits]
 *   Fixed hourly limits for tests. Without it, the limits are read from the settings (admin page).
 * @param {string | null} [options.sessionSecret] HMAC key for phone session cookies (SIPSI_SESSION_SECRET).
 *   Null: no phone sessions, so phones cannot print.
 * @param {string | null} [options.publicUrl] Public base URL (SIPSI_PUBLIC_URL), used for the sticker URL.
 * @param {boolean} [options.secureCookies] Phone cookie gets the Secure flag (public URL is https).
 * @param {number} [options.rateLimitPerMinute] Per-IP limit on /p/* and POST /api/v1/jobs (default 60).
 * @param {boolean} [options.trustProxy] Trust X-Forwarded-For (behind the reverse proxy).
 * @param {(request: import("fastify").FastifyRequest) => boolean} [options.resolveAdmin]
 *   True for an admin session. Default: nobody, so the admin routes answer 403.
 * @param {{ auth: object, secure: boolean, basePath?: string, log?: (m: string) => void } | null} [options.adminAuth]
 *   Tunnus sign-in routes (/admin/login, /api/auth/callback, /admin/logout). Null: none registered.
 * @param {string | null} [options.linkSecret] HMAC key for signed leaflet links (SIPSI_LINK_SECRET). Null disables them.
 * @param {string | null} [options.voucherSecret] HMAC key for voucher tokens (SIPSI_VOUCHER_SECRET). Null turns
 *   the voucher redeem route off (404).
 * @param {boolean} [options.phonePdfUpload] SIPSI_PHONE_PDF_UPLOAD=on: vouchers may upload a PDF (needs voucherSecret).
 * @param {number} [options.maxVoucherPdfBytes] SIPSI_MAX_VOUCHER_PDF_BYTES (default 10 MB).
 * @param {number} [options.maxVoucherPdfPages] SIPSI_MAX_VOUCHER_PDF_PAGES (default 20).
 * @param {{ annoUrl?: string | null, annoToken?: string }} [options.generatorSources] church-year source
 *   (SIPSI_ANNO_URL, SIPSI_ANNO_TOKEN). The event list reads its own URL from its generator config.
 * @param {typeof fetch} [options.generatorFetch] fetch used by the generators (tests pass a fake source)
 * @param {(message: string) => void} [options.generatorLog]
 */
export async function buildApp({
  db,
  storage,
  maxPdfBytes = DEFAULT_MAX_PDF_BYTES,
  logger = false,
  limits = {},
  linkSecret = null,
  voucherSecret = null,
  phonePdfUpload = false,
  maxVoucherPdfBytes = DEFAULT_MAX_VOUCHER_PDF_BYTES,
  maxVoucherPdfPages = DEFAULT_MAX_VOUCHER_PDF_PAGES,
  generatorSources = {},
  generatorFetch = fetch,
  generatorLog = () => {},
  resolveAdmin = () => false,
  adminAuth = null,
  verifyBearer = null,
  pdfRenderer = undefined,
  resolveScope: resolveScopeOption = null,
  sessionSecret = null,
  publicUrl = null,
  secureCookies = false,
  rateLimitPerMinute = 60,
  trustProxy = false,
}) {
  const app = Fastify({ logger, bodyLimit: 64 * 1024, trustProxy });

  await app.register(multipart, { limits: { fileSize: maxPdfBytes, files: 1, fields: 0 } });
  await app.register(websocket);

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HttpError) {
      return reply.code(error.status).send({ error: error.message });
    }
    if (error.code === "FST_REQ_FILE_TOO_LARGE") {
      return reply.code(413).send({ error: "PDF is too large" });
    }
    if (error.statusCode && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: error.message });
    }
    request.log.error({ err: error }, "request failed");
    return reply.code(500).send({ error: "internal error" });
  });

  // Rate limit for the public entry points: the sticker page (/p/*) and job creation. Per client IP.
  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?")[0];
    const limited =
      path.startsWith("/p/") ||
      (request.method === "POST" && (path === "/api/v1/jobs" || path === "/api/v1/vouchers/print"));
    if (!limited) return;
    const verdict = limiter.hit(request.ip);
    if (!verdict.ok) {
      reply.header("Retry-After", String(verdict.retryAfterSeconds));
      return reply.code(429).send({ error: "too many requests, try again in a minute" });
    }
  });

  app.setNotFoundHandler((request, reply) => reply.code(404).send({ error: "not found" }));

  app.addHook("onRequest", async (request, reply) => {
    if (!request.url.startsWith("/api/v1/")) return;
    reply.header("Access-Control-Allow-Origin", "*");
    reply.header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    reply.header("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, X-Voucher-Token");
    if (request.method === "OPTIONS") {
      return reply.code(204).send();
    }
  });

  app.get("/api/v1/health", async () => ({ status: "ok" }));
  app.get("/api/v1/openapi.json", async () => openapiDocument);

  // Before any route, so that every request's X-Voucher-Token is read (request.voucher).
  const vouchers = createVoucherStore({ db });
  registerVoucherRoutes(app, { vouchers, voucherSecret });

  const store = createLeafletStore({ db, storage, pdfRenderer });
  registerLeafletRoutes(app, { store, maxPdfBytes, verifyBearer, resolveAdmin });
  const generators = createGenerators({
    db,
    leaflets: store,
    sources: generatorSources,
    fetchImpl: generatorFetch,
    log: generatorLog,
  });
  await generators.ensure();

  const settings = createSettingsStore({ db });
  const stickers = createStickerStore({ db, settings });
  await stickers.ensure();
  const quota = createQuota(db, limits && Object.keys(limits).length ? limits : (q) => settings.getLimits(q));
  const devices = createDeviceStore({ db });
  const sessions = createPhoneSessions({
    secret: sessionSecret,
    currentStickerToken: () => stickers.current(),
    secure: secureCookies,
  });
  const resolveScope = resolveScopeOption ?? createScopeResolver({ devices, sessions });
  const limiter = createRateLimiter({ limit: rateLimitPerMinute });
  /** @type {ReturnType<typeof createAgentHub> | null} */
  let hub = null;
  const jobs = createJobStore({
    db,
    quota,
    leaflets: store,
    vouchers,
    onCreated: () => hub?.dispatch(),
    isDispatched: (id) => hub?.isSent(id) ?? false,
  });
  hub = createAgentHub({ jobs, devices, linkSecret, log: (m) => app.log.info(m) });
  registerJobRoutes(app, { jobs, resolveScope });
  // Always built: the purge also clears uploads made while the feature was on. Routes need the switch too.
  const uploads = createVoucherUploads({
    db,
    store,
    storage,
    vouchers,
    jobs,
    maxBytes: maxVoucherPdfBytes,
    maxPages: maxVoucherPdfPages,
    log: (m) => app.log.warn(m),
  });
  registerVoucherUploadRoutes(app, {
    uploads: phonePdfUpload && voucherSecret !== null ? uploads : null,
    voucherSecret,
    resolveScope,
  });
  const scopeOf = async (request) => {
    const scope = await resolveScope(request);
    if (!scope) throw new HttpError(401, "sign in with a phone session or a device token");
    return scope;
  };
  registerPhoneRoutes(app, {
    stickers,
    sessions,
    scopeOf,
    store,
    linkSecret,
    voucherEnabled: voucherSecret !== null,
    uploadEnabled: phonePdfUpload && voucherSecret !== null,
  });
  registerAdminSettingsRoutes(app, { stickers, settings, publicUrl, resolveAdmin });
  registerSignedRoutes(app, { store, secret: linkSecret });

  app.get("/api/v1/agent/socket", { websocket: true }, (socket) => hub.handle(socket));
  registerAdminDeviceRoutes(app, { devices, resolveAdmin });
  registerAdminLeafletRoutes(app, { store, maxPdfBytes, resolveAdmin });
  registerAdminJobRoutes(app, { jobs, devices, resolveAdmin, isConnected: (id) => hub.isConnected(id) });
  registerAdminVoucherRoutes(app, { vouchers, resolveAdmin });
  registerAdminGeneratorRoutes(app, { generators, resolveAdmin });
  if (adminAuth) registerAdminAuthRoutes(app, adminAuth);
  registerAdminPage(app);
  app.decorate("sipsi", { devices, jobs, hub, vouchers, settings, stickers, generators, uploads });

  return app;
}
