import Fastify from "fastify";
import multipart from "@fastify/multipart";
import websocket from "@fastify/websocket";
import { HttpError } from "./errors.js";
import { createLeafletStore } from "./leaflets.js";
import { registerLeafletRoutes } from "./routes/leaflets.js";
import { openapiDocument } from "./openapi.js";
import { createQuota, DEFAULT_LIMITS } from "./quota.js";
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
import { registerVoucherRoutes } from "./routes/vouchers.js";
import { registerAdminVoucherRoutes } from "./routes/admin-vouchers.js";

export const DEFAULT_MAX_PDF_BYTES = 20 * 1024 * 1024;

/**
 * Builds the SiPSi HTTP app. Nothing listens until the caller calls listen().
 * @param {object} options
 * @param {import("./db.js").Database} options.db PostgreSQL or PGlite adapter (see db.js)
 * @param {import("./storage.js").LocalStorage} options.storage
 * @param {number} [options.maxPdfBytes]
 * @param {boolean} [options.logger]
 * @param {(request: import("fastify").FastifyRequest) => string | null} [options.resolveScope]
 *   Maps a request to who prints ("phone:..." or "device:..."). Default: nobody (401 on job routes).
 * @param {Partial<typeof DEFAULT_LIMITS>} [options.limits]
 * @param {(request: import("fastify").FastifyRequest) => boolean} [options.resolveAdmin]
 *   True for an admin session. Default: nobody, so the admin routes answer 403.
 * @param {{ auth: object, secure: boolean, basePath?: string, log?: (m: string) => void } | null} [options.adminAuth]
 *   Tunnus sign-in routes (/admin/login, /api/auth/callback, /admin/logout). Null: none registered.
 * @param {string | null} [options.linkSecret] HMAC key for signed leaflet links (SIPSI_LINK_SECRET). Null disables them.
 * @param {string | null} [options.voucherSecret] HMAC key for voucher tokens (SIPSI_VOUCHER_SECRET). Null turns
 *   the voucher redeem route off (404).
 */
export async function buildApp({
  db,
  storage,
  maxPdfBytes = DEFAULT_MAX_PDF_BYTES,
  logger = false,
  resolveScope = () => null,
  limits = {},
  linkSecret = null,
  voucherSecret = null,
  resolveAdmin = () => false,
  adminAuth = null,
  verifyBearer = null,
  pdfRenderer = undefined,
}) {
  const app = Fastify({ logger, bodyLimit: 64 * 1024 });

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

  const quota = createQuota(db, { ...DEFAULT_LIMITS, ...limits });
  const devices = createDeviceStore({ db });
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
  registerSignedRoutes(app, { store, secret: linkSecret });

  app.get("/api/v1/agent/socket", { websocket: true }, (socket) => hub.handle(socket));
  registerAdminDeviceRoutes(app, { devices, resolveAdmin });
  registerAdminLeafletRoutes(app, { store, maxPdfBytes, resolveAdmin });
  registerAdminJobRoutes(app, { jobs, devices, resolveAdmin, isConnected: (id) => hub.isConnected(id) });
  registerAdminVoucherRoutes(app, { vouchers, resolveAdmin });
  if (adminAuth) registerAdminAuthRoutes(app, adminAuth);
  registerAdminPage(app);
  app.decorate("sipsi", { devices, jobs, hub, vouchers });

  return app;
}
