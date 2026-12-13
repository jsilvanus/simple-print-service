import { HttpError } from "../errors.js";

/**
 * Admin routes for print vouchers: list, issue (code and PIN shown once), revoke and the audit log.
 * Every route asks `resolveAdmin` first, like the other admin routes.
 * @param {import("fastify").FastifyInstance} app
 * @param {{
 *   vouchers: ReturnType<import("../vouchers.js").createVoucherStore>,
 *   resolveAdmin: (request: import("fastify").FastifyRequest) => boolean,
 * }} deps
 */
export function registerAdminVoucherRoutes(app, { vouchers, resolveAdmin }) {
  /** @param {import("fastify").FastifyRequest} request */
  function requireAdmin(request) {
    if (!resolveAdmin(request)) throw new HttpError(403, "admin sign-in required");
  }

  app.get("/api/v1/admin/vouchers", async (request) => {
    requireAdmin(request);
    return { items: await vouchers.list() };
  });

  app.post("/api/v1/admin/vouchers", async (request, reply) => {
    requireAdmin(request);
    const body = request.body ?? {};
    const issued = await vouchers.issue({ sheets: body.sheets, expiresInDays: body.expiresInDays, purpose: body.purpose });
    // The code and PIN are returned here only; the list never shows the PIN.
    return reply.code(201).send({ voucher: await vouchers.find(issued.id), code: issued.code, pin: issued.pin });
  });

  app.post("/api/v1/admin/vouchers/:id/revoke", async (request) => {
    requireAdmin(request);
    return vouchers.revoke(request.params.id);
  });

  // Declared with the other fixed paths; there is no GET /api/v1/admin/vouchers/:id.
  app.get("/api/v1/admin/vouchers/audit", async (request) => {
    requireAdmin(request);
    const voucherId = request.query?.voucherId;
    if (voucherId === undefined || voucherId === "") return { items: await vouchers.audit(null) };
    if (typeof voucherId !== "string") throw new HttpError(400, "voucherId must be one id");
    if (!(await vouchers.find(voucherId))) throw new HttpError(404, "voucher not found");
    return { items: await vouchers.audit(voucherId) };
  });
}
