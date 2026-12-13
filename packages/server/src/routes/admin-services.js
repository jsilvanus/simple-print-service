import { HttpError } from "../errors.js";

/**
 * Admin routes for service clients and the audit log. Every route asks `resolveAdmin` first.
 *   GET  /api/v1/admin/services                    who has printed, limits, the env kill switch state
 *   PUT  /api/v1/admin/services/:clientId/limits   per-client perHour / perDay (null clears the override)
 *   GET  /api/v1/admin/audit                       audit rows, newest first (actorType, limit, before)
 * @param {import("fastify").FastifyInstance} app
 * @param {{
 *   services: ReturnType<import("../services.js").createServiceAdmin>,
 *   audit: ReturnType<import("../audit.js").createAuditLog>,
 *   settings: ReturnType<import("../settings.js").createSettingsStore>,
 *   serviceResource: string | null,
 *   servicePrinting: "on" | "off",
 *   resolveAdmin: (request: import("fastify").FastifyRequest) => boolean,
 * }} deps
 */
export function registerAdminServiceRoutes(app, { services, audit, settings, serviceResource, servicePrinting, resolveAdmin }) {
  /** @param {import("fastify").FastifyRequest} request */
  function requireAdmin(request) {
    if (!resolveAdmin(request)) throw new HttpError(403, "admin sign-in required");
  }

  app.get("/api/v1/admin/services", async (request) => {
    requireAdmin(request);
    const { items } = await services.summary();
    return {
      // The kill switch lives in the environment (SIPSI_SERVICE_PRINTING); the page shows it, cannot change it.
      printing: servicePrinting,
      tokensEnabled: serviceResource !== null,
      limits: await settings.getLimits(),
      items,
    };
  });

  app.put("/api/v1/admin/services/:clientId/limits", async (request) => {
    requireAdmin(request);
    return services.setClientLimits(request.params.clientId, request.body);
  });

  app.get("/api/v1/admin/audit", async (request) => {
    requireAdmin(request);
    const query = request.query ?? {};
    const filterValue = (value) => (value === undefined || value === "" ? undefined : value);
    const limit = filterValue(query.limit);
    if (limit !== undefined && !/^\d+$/.test(String(limit))) throw new HttpError(400, "limit must be a whole number from 1 to 200");
    return audit.list({
      actorType: filterValue(query.actorType),
      limit: limit === undefined ? undefined : Number(limit),
      before: filterValue(query.before),
    });
  });
}
