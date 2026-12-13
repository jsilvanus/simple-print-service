import { HttpError } from "../errors.js";

/**
 * Admin routes for the sticker URL and the hourly limits. Every route asks `resolveAdmin` first.
 *   GET  /api/v1/admin/sticker         the token and the full sticker URL
 *   POST /api/v1/admin/sticker/rotate  a new token; the old URL answers 404 from now on
 *   GET  /api/v1/admin/limits          phonePerHour, devicePerHour, globalPerHour, servicePerHour, servicePerDay, serviceTotalPerHour
 *   PUT  /api/v1/admin/limits          change one or more of them (whole numbers 0 to 10000)
 * @param {import("fastify").FastifyInstance} app
 * @param {{
 *   stickers: ReturnType<import("../settings.js").createStickerStore>,
 *   settings: ReturnType<import("../settings.js").createSettingsStore>,
 *   publicUrl: string | null,
 *   resolveAdmin: (request: import("fastify").FastifyRequest) => boolean,
 * }} deps
 */
export function registerAdminSettingsRoutes(app, { stickers, settings, publicUrl, resolveAdmin }) {
  /** @param {import("fastify").FastifyRequest} request */
  function requireAdmin(request) {
    if (!resolveAdmin(request)) throw new HttpError(403, "admin sign-in required");
  }

  /** @param {string} token */
  function stickerView(token) {
    const base = publicUrl ? publicUrl.replace(/\/+$/, "") : "";
    return { token, url: `${base}/p/${token}` };
  }

  app.get("/api/v1/admin/sticker", async (request) => {
    requireAdmin(request);
    return stickerView(await stickers.current());
  });

  app.post("/api/v1/admin/sticker/rotate", async (request) => {
    requireAdmin(request);
    return stickerView(await stickers.rotate());
  });

  app.get("/api/v1/admin/limits", async (request) => {
    requireAdmin(request);
    return settings.getLimits();
  });

  app.put("/api/v1/admin/limits", async (request) => {
    requireAdmin(request);
    return settings.setLimits(request.body);
  });
}
