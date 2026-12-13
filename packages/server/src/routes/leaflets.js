import { HttpError } from "../errors.js";

/**
 * Reads the PDF bytes from a multipart request (field 'file'), with the size check.
 * Shared with the admin leaflet routes.
 * @param {import("fastify").FastifyRequest} request
 * @param {number} maxPdfBytes
 * @returns {Promise<Buffer>}
 */
export async function readPdfUpload(request, maxPdfBytes) {
  const file = await request.file();
  if (!file) throw new HttpError(400, "send the PDF as multipart field 'file'");
  if (file.fieldname !== "file") throw new HttpError(400, "send the PDF as multipart field 'file'");
  // toBuffer() throws FST_REQ_FILE_TOO_LARGE above maxPdfBytes (mapped to 413 by the app).
  const data = await file.toBuffer();
  if (data.length > maxPdfBytes) throw new HttpError(413, "PDF is too large");
  return data;
}

/**
 * Leaflet routes under /api/v1/leaflets.
 * @param {import("fastify").FastifyInstance} app
 * @param {{
 *   store: ReturnType<import("../leaflets.js").createLeafletStore>,
 *   maxPdfBytes: number,
 *   verifyBearer?: ((request: import("fastify").FastifyRequest) => Promise<void>) | null,
 *   resolveAdmin?: (request: import("fastify").FastifyRequest) => boolean,
 * }} deps
 */
export function registerLeafletRoutes(app, { store, maxPdfBytes, verifyBearer = null, resolveAdmin = () => false }) {
  async function requireAuth(request) {
    if (verifyBearer) await verifyBearer(request);
  }

  /**
   * Inactive leaflets are not for the public. With a bearer verifier the caller's token decides;
   * without one, only an admin session may see them (403 otherwise).
   * @param {import("fastify").FastifyRequest} request
   */
  async function requireInactiveAccess(request) {
    if (verifyBearer) return verifyBearer(request);
    if (!resolveAdmin(request)) throw new HttpError(403, "admin sign-in required");
  }

  app.get("/api/v1/leaflets", async (request) => {
    const includeInactive = request.query?.includeInactive === "true";
    if (includeInactive) await requireInactiveAccess(request);
    return {
      items: await store.list({ includeInactive, q: request.query?.q, tag: request.query?.tag }),
    };
  });

  app.get("/api/v1/leaflets/tags", async (request) => {
    const includeInactive = request.query?.includeInactive === "true";
    if (includeInactive) await requireInactiveAccess(request);
    return {
      items: await store.listTags({ includeInactive, q: request.query?.q }),
    };
  });

  /** Voucher uploads are read only through the signed link (the agent and the phone's download), never here. */
  async function refuseUpload(id) {
    if (await store.isVoucherUpload(id)) throw new HttpError(404, "leaflet not found");
  }

  app.post("/api/v1/leaflets", async (request, reply) => {
    await requireAuth(request);
    const leaflet = await store.create(request.body);
    return reply.code(201).send(leaflet);
  });

  app.get("/api/v1/leaflets/:id", async (request) => {
    await refuseUpload(request.params.id);
    return store.get(request.params.id);
  });

  app.patch("/api/v1/leaflets/:id", async (request) => {
    await requireAuth(request);
    return store.update(request.params.id, request.body);
  });

  app.delete("/api/v1/leaflets/:id", async (request, reply) => {
    await requireAuth(request);
    await store.delete(request.params.id);
    return reply.code(204).send();
  });

  app.put("/api/v1/leaflets/:id/pdf", async (request) => {
    await requireAuth(request);
    const data = await readPdfUpload(request, maxPdfBytes);
    return store.setPdf(request.params.id, data);
  });

  app.get("/api/v1/leaflets/:id/pdf", async (request, reply) => {
    await refuseUpload(request.params.id);
    const data = await store.getPdf(request.params.id);
    return reply
      .header("Content-Type", "application/pdf")
      .header("Content-Length", data.length)
      .header("Content-Disposition", `inline; filename="leaflet-${request.params.id}.pdf"`)
      .send(data);
  });

  app.get("/api/v1/leaflets/:id/thumbnail", async (request, reply) => {
    await refuseUpload(request.params.id);
    const data = await store.getThumbnail(request.params.id);
    return reply.header("Content-Type", "image/png").header("Content-Length", data.length).send(data);
  });

  app.get("/api/v1/leaflets/:id/pages/:page/image", async (request, reply) => {
    await refuseUpload(request.params.id);
    const page = Number(request.params.page);
    const data = await store.getPageImage(request.params.id, page);
    return reply.header("Content-Type", "image/png").header("Content-Length", data.length).send(data);
  });
}
