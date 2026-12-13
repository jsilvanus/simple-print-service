import { HttpError } from "../errors.js";

/**
 * Admin routes for print agent devices: list, create (token shown once) and revoke.
 * Every route asks `resolveAdmin` first. The default answers no, so nothing is open until
 * the admin sign-in (Tunnus OIDC, a later task) is wired in.
 * @param {import("fastify").FastifyInstance} app
 * @param {{ devices: ReturnType<import("../devices.js").createDeviceStore>, resolveAdmin: (request: import("fastify").FastifyRequest) => boolean }} deps
 */
export function registerAdminDeviceRoutes(app, { devices, resolveAdmin }) {
  /** @param {import("fastify").FastifyRequest} request */
  function requireAdmin(request) {
    if (!resolveAdmin(request)) throw new HttpError(403, "admin sign-in required");
  }

  app.get("/api/v1/admin/devices", async (request) => {
    requireAdmin(request);
    return { items: await devices.list() };
  });

  app.post("/api/v1/admin/devices", async (request, reply) => {
    requireAdmin(request);
    const body = request.body ?? {};
    const { device, token } = await devices.create(body.name);
    return reply.code(201).send({ device, token });
  });

  app.post("/api/v1/admin/devices/:id/revoke", async (request) => {
    requireAdmin(request);
    return devices.revoke(request.params.id);
  });
}
