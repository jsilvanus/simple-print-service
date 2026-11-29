import { HttpError } from "../errors.js";

/**
 * Leaflet routes under /api/v1/leaflets.
 * @param {import("fastify").FastifyInstance} app
 * @param {{ store: ReturnType<import("../leaflets.js").createLeafletStore>, maxPdfBytes: number }} deps
 */
export function registerLeafletRoutes(app, { store, maxPdfBytes }) {
  app.get("/api/v1/leaflets", async () => ({ items: store.list() }));

  app.post("/api/v1/leaflets", async (request, reply) => {
    const leaflet = store.create(request.body);
    return reply.code(201).send(leaflet);
  });

  app.get("/api/v1/leaflets/:id", async (request) => store.get(request.params.id));

  app.patch("/api/v1/leaflets/:id", async (request) => store.update(request.params.id, request.body));

  app.delete("/api/v1/leaflets/:id", async (request, reply) => {
    await store.delete(request.params.id);
    return reply.code(204).send();
  });

  app.put("/api/v1/leaflets/:id/pdf", async (request) => {
    const file = await request.file();
    if (!file) throw new HttpError(400, "send the PDF as multipart field 'file'");
    if (file.fieldname !== "file") throw new HttpError(400, "send the PDF as multipart field 'file'");
    // toBuffer() throws FST_REQ_FILE_TOO_LARGE above maxPdfBytes (mapped to 413 by the app).
    const data = await file.toBuffer();
    if (data.length > maxPdfBytes) throw new HttpError(413, "PDF is too large");
    return store.setPdf(request.params.id, data);
  });

  app.get("/api/v1/leaflets/:id/pdf", async (request, reply) => {
    const data = await store.getPdf(request.params.id);
    return reply
      .header("Content-Type", "application/pdf")
      .header("Content-Length", data.length)
      .header("Content-Disposition", `inline; filename="leaflet-${request.params.id}.pdf"`)
      .send(data);
  });
}
