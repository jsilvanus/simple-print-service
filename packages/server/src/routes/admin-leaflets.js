import { HttpError } from "../errors.js";
import { readPdfUpload } from "./leaflets.js";

/**
 * Admin routes for the leaflet library: every leaflet (inactive too), create, edit, delete,
 * PDF upload and display order. The business rules live in the leaflet store; these routes
 * only check the admin session and map the request.
 * Every route asks `resolveAdmin` first. The default answers no, so nothing is open until
 * the admin sign-in is wired in.
 * @param {import("fastify").FastifyInstance} app
 * @param {{
 *   store: ReturnType<import("../leaflets.js").createLeafletStore>,
 *   maxPdfBytes: number,
 *   resolveAdmin: (request: import("fastify").FastifyRequest) => boolean,
 * }} deps
 */
export function registerAdminLeafletRoutes(app, { store, maxPdfBytes, resolveAdmin }) {
  /** @param {import("fastify").FastifyRequest} request */
  function requireAdmin(request) {
    if (!resolveAdmin(request)) throw new HttpError(403, "admin sign-in required");
  }

  // Voucher uploads (hidden one-off PDFs) are left out unless ?includeVoucherUploads=true.
  app.get("/api/v1/admin/leaflets", async (request) => {
    requireAdmin(request);
    const includeVoucherUploads = request.query?.includeVoucherUploads === "true";
    return { items: await store.list({ includeInactive: true, includeVoucherUploads }) };
  });

  app.post("/api/v1/admin/leaflets", async (request, reply) => {
    requireAdmin(request);
    return reply.code(201).send(await store.create(request.body));
  });

  // Declared before /:id so that "order" is never read as an id (no PUT /:id exists anyway).
  app.put("/api/v1/admin/leaflets/order", async (request) => {
    requireAdmin(request);
    const body = request.body ?? {};
    return { items: await store.reorder(body.ids) };
  });

  app.patch("/api/v1/admin/leaflets/:id", async (request) => {
    requireAdmin(request);
    return store.update(request.params.id, request.body);
  });

  app.delete("/api/v1/admin/leaflets/:id", async (request, reply) => {
    requireAdmin(request);
    try {
      await store.delete(request.params.id);
    } catch (error) {
      // print_jobs.leaflet_id is ON DELETE RESTRICT: a leaflet that has jobs cannot go.
      if (error instanceof HttpError) throw error;
      if (error.code === "23503" || /foreign key/i.test(error.message)) {
        throw new HttpError(409, "leaflet has print jobs and cannot be deleted");
      }
      throw error;
    }
    return reply.code(204).send();
  });

  app.put("/api/v1/admin/leaflets/:id/pdf", async (request) => {
    requireAdmin(request);
    const data = await readPdfUpload(request, maxPdfBytes);
    return store.setPdf(request.params.id, data);
  });
}
