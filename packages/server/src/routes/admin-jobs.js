import { HttpError } from "../errors.js";

/** Markers at or below this percentage are called low. */
export const LOW_LEVEL_PERCENT = 15;

/**
 * One device in the supplies view. The markers are the agent's report as stored: name, level
 * (0 to 100, or null when the printer does not know), color and type.
 * @param {{ id: string, name: string, lastSeenAt: string | null, supplies: { printer?: object, markers?: Array<{ name: string, level: number | null }>, at?: string } | null }} device
 * @param {{ online: boolean }} state online is true while the device holds an open socket
 */
export function supplyEntry(device, { online }) {
  const markers = device.supplies?.markers ?? [];
  return {
    id: device.id,
    name: device.name,
    lastSeenAt: device.lastSeenAt,
    online,
    printer: device.supplies?.printer ?? null,
    markers,
    suppliesAt: device.supplies?.at ?? null,
    low: markers.filter((m) => typeof m.level === "number" && m.level <= LOW_LEVEL_PERCENT).map((m) => m.name),
  };
}

/**
 * Admin routes for the print job log and the supplies view. Like the other admin routes, every
 * route asks `resolveAdmin` first.
 * @param {import("fastify").FastifyInstance} app
 * @param {{
 *   jobs: ReturnType<import("../jobs.js").createJobStore>,
 *   devices: ReturnType<import("../devices.js").createDeviceStore>,
 *   resolveAdmin: (request: import("fastify").FastifyRequest) => boolean,
 *   isConnected: (deviceId: string) => boolean,
 * }} deps
 */
export function registerAdminJobRoutes(app, { jobs, devices, resolveAdmin, isConnected }) {
  /** @param {import("fastify").FastifyRequest} request */
  function requireAdmin(request) {
    if (!resolveAdmin(request)) throw new HttpError(403, "admin sign-in required");
  }

  /** Empty query values (an unset select in the page) mean "no filter". */
  const filterValue = (value) => (value === undefined || value === "" ? undefined : value);

  app.get("/api/v1/admin/jobs", async (request) => {
    requireAdmin(request);
    const query = request.query ?? {};
    const limit = filterValue(query.limit);
    return jobs.listAll({
      status: filterValue(query.status),
      leafletId: filterValue(query.leafletId),
      scope: filterValue(query.scope),
      limit: limit === undefined ? undefined : Number(limit),
      before: filterValue(query.before),
    });
  });

  app.post("/api/v1/admin/jobs/:id/cancel", async (request) => {
    requireAdmin(request);
    return jobs.cancel(request.params.id);
  });

  app.get("/api/v1/admin/supplies", async (request) => {
    requireAdmin(request);
    const items = (await devices.list())
      .filter((device) => !device.revokedAt)
      .map((device) => supplyEntry(device, { online: isConnected(device.id) }));
    return { items };
  });
}
