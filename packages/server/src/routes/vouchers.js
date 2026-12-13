import { HttpError } from "../errors.js";
import { signVoucherToken, verifyVoucherToken } from "../signing.js";

/** How long a voucher token lasts. Short on purpose: the phone asks again after a while. */
export const VOUCHER_TOKEN_TTL_SECONDS = 15 * 60;

/**
 * Voucher redeem and token check. POST /api/v1/vouchers/redeem exchanges a code and PIN for a
 * token. The token comes back in the X-Voucher-Token header; a valid one sets request.voucher
 * ({ id, expires }) for the routes that use it. A token that is present but not valid is refused
 * with 401 rather than quietly ignored. Without voucherSecret the feature is off: redeem answers 404
 * and the header is never read.
 * @param {import("fastify").FastifyInstance} app
 * @param {{
 *   vouchers: ReturnType<import("../vouchers.js").createVoucherStore>,
 *   voucherSecret: string | null,
 *   now?: () => number,
 * }} deps
 */
export function registerVoucherRoutes(app, { vouchers, voucherSecret, now = () => Date.now() }) {
  app.decorateRequest("voucher", null);

  app.addHook("onRequest", async (request) => {
    if (!voucherSecret) return;
    const header = request.headers["x-voucher-token"];
    if (header === undefined) return;
    const claims = verifyVoucherToken({
      secret: voucherSecret,
      token: typeof header === "string" ? header.trim() : "",
      now: Math.floor(now() / 1000),
    });
    if (!claims) throw new HttpError(401, "voucher token is not valid or has expired");
    request.voucher = { id: claims.voucherId, expires: claims.expires };
  });

  app.post("/api/v1/vouchers/redeem", async (request) => {
    if (!voucherSecret) throw new HttpError(404, "not found");
    const body = request.body ?? {};
    if (typeof body.code !== "string" || typeof body.pin !== "string") {
      throw new HttpError(400, "send code and pin as text");
    }
    // A wrong code or PIN, an expired, revoked or used-up voucher all give the store's generic 401.
    const voucher = await vouchers.redeem(body.code, body.pin);
    const expires = Math.floor(now() / 1000) + VOUCHER_TOKEN_TTL_SECONDS;
    return {
      token: signVoucherToken(voucherSecret, voucher.id, expires),
      expiresAt: new Date(expires * 1000).toISOString(),
      sheetsLeft: voucher.sheetsLeft,
    };
  });
}
