/**
 * Admin routes for the generators (church-year sheet, event list). Every route asks `resolveAdmin` first.
 *   GET  /api/v1/admin/generators              every generator: enabled, config, leaflet, last run, last error
 *   PUT  /api/v1/admin/generators/:id          enabled and/or config (checked; a bad config is refused, nothing saved)
 *   POST /api/v1/admin/generators/:id/run      run now (409 when disabled or already running)
 * @param {import("fastify").FastifyInstance} app
 * @param {{
 *   generators: ReturnType<import("../generators/index.js").createGenerators>,
 *   resolveAdmin: (request: import("fastify").FastifyRequest) => boolean,
 * }} deps
 */
import { HttpError } from "../errors.js";

export function registerAdminGeneratorRoutes(app, { generators, resolveAdmin }) {
  /** @param {import("fastify").FastifyRequest} request */
  function requireAdmin(request) {
    if (!resolveAdmin(request)) throw new HttpError(403, "admin sign-in required");
  }

  app.get("/api/v1/admin/generators", async (request) => {
    requireAdmin(request);
    return { items: await generators.list() };
  });

  app.put("/api/v1/admin/generators/:id", async (request) => {
    requireAdmin(request);
    return generators.update(request.params.id, request.body);
  });

  app.post("/api/v1/admin/generators/:id/run", async (request) => {
    requireAdmin(request);
    return generators.run(request.params.id);
  });
}
