import { HttpError } from "../errors.js";
import { verifyLeafletLink } from "../signing.js";

/**
 * Signed leaflet downloads: GET /api/v1/signed/leaflets/{id}?exp=<unix seconds>&sig=<hex>.
 * No session is needed; the signature and expiry are the access check. Links are made by
 * signLeafletLink() (admin and phone routes come later). Without a secret the route is off.
 * @param {import("fastify").FastifyInstance} app
 * @param {{ store: { getPdf: (id: string) => Promise<Buffer> }, secret: string | null }} deps
 */
export function registerSignedRoutes(app, { store, secret }) {
  app.get("/api/v1/signed/leaflets/:id", async (request, reply) => {
    if (!secret) throw new HttpError(404, "not found");
    const { exp, sig } = request.query ?? {};
    const expires = Number(exp);
    const ok = verifyLeafletLink({
      secret,
      leafletId: request.params.id,
      expires,
      signature: typeof sig === "string" ? sig : "",
    });
    if (!ok) throw new HttpError(403, "link is invalid or has expired");
    const data = await store.getPdf(request.params.id);
    return reply
      .header("Content-Type", "application/pdf")
      .header("Content-Length", data.length)
      .header("Cache-Control", "no-store")
      .send(data);
  });
}
