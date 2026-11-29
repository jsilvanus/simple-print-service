import Fastify from "fastify";
import multipart from "@fastify/multipart";
import { HttpError } from "./errors.js";
import { createLeafletStore } from "./leaflets.js";
import { registerLeafletRoutes } from "./routes/leaflets.js";
import { openapiDocument } from "./openapi.js";
import { createQuota, DEFAULT_LIMITS } from "./quota.js";
import { createJobStore } from "./jobs.js";
import { registerJobRoutes } from "./routes/jobs.js";
import { registerSignedRoutes } from "./routes/signed.js";

export const DEFAULT_MAX_PDF_BYTES = 20 * 1024 * 1024;

/**
 * Builds the SiPSi HTTP app. Nothing listens until the caller calls listen().
 * @param {object} options
 * @param {import("node:sqlite").DatabaseSync} options.db
 * @param {import("./storage.js").LocalStorage} options.storage
 * @param {number} [options.maxPdfBytes]
 * @param {boolean} [options.logger]
 * @param {(request: import("fastify").FastifyRequest) => string | null} [options.resolveScope]
 *   Maps a request to who prints ("phone:..." or "device:..."). Default: nobody (401 on job routes).
 * @param {Partial<typeof DEFAULT_LIMITS>} [options.limits]
 * @param {string | null} [options.linkSecret] HMAC key for signed leaflet links (SIPSI_LINK_SECRET). Null disables them.
 */
export async function buildApp({
  db,
  storage,
  maxPdfBytes = DEFAULT_MAX_PDF_BYTES,
  logger = false,
  resolveScope = () => null,
  limits = {},
  linkSecret = null,
}) {
  const app = Fastify({ logger, bodyLimit: 64 * 1024 });

  await app.register(multipart, { limits: { fileSize: maxPdfBytes, files: 1, fields: 0 } });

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

  app.get("/api/v1/health", async () => ({ status: "ok" }));
  app.get("/api/v1/openapi.json", async () => openapiDocument);

  const store = createLeafletStore({ db, storage });
  registerLeafletRoutes(app, { store, maxPdfBytes });

  const quota = createQuota(db, { ...DEFAULT_LIMITS, ...limits });
  const jobs = createJobStore({ db, quota, leaflets: store });
  registerJobRoutes(app, { jobs, resolveScope });
  registerSignedRoutes(app, { store, secret: linkSecret });

  return app;
}
