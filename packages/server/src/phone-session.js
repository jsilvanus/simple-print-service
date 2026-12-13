import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readCookie } from "./routes/admin-auth.js";

/**
 * Phone sessions and the scope resolver.
 *
 * GET /p/<token> sets the `sipsi_phone` cookie: "<id>.<expires>.<hex signature>", where id is random,
 * expires is Unix seconds (two hours after the page was opened) and the signature is an HMAC over
 * id, expiry and the current sticker token. Rotating the sticker token therefore ends every phone
 * session at once. Without a session secret (SIPSI_SESSION_SECRET) no cookie is issued.
 */

export const PHONE_COOKIE = "sipsi_phone";
export const PHONE_SESSION_SECONDS = 2 * 60 * 60;
const DOMAIN = "phone.v1";

/**
 * @param {{
 *   secret: string | null,
 *   currentStickerToken: () => Promise<string>,
 *   secure?: boolean,
 *   now?: () => number,
 * }} options
 */
export function createPhoneSessions({ secret, currentStickerToken, secure = false, now = () => Date.now() }) {
  /** @param {string} id @param {number} expires @param {string} sticker */
  function sign(id, expires, sticker) {
    return createHmac("sha256", secret).update(`${DOMAIN}|${id}|${expires}|${sticker}`).digest("hex");
  }

  return {
    enabled: Boolean(secret),

    /**
     * A new session for a page view.
     * @returns {Promise<{ id: string, setCookie: string } | null>} null when phone sessions are off
     */
    async issue() {
      if (!secret) return null;
      const id = randomBytes(16).toString("base64url");
      const expires = Math.floor(now() / 1000) + PHONE_SESSION_SECONDS;
      const sig = sign(id, expires, await currentStickerToken());
      const parts = [`${PHONE_COOKIE}=${id}.${expires}.${sig}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${PHONE_SESSION_SECONDS}`];
      if (secure) parts.push("Secure");
      return { id, setCookie: parts.join("; ") };
    },

    /**
     * The phone session id named by a Cookie header, when the cookie is valid and not expired.
     * @param {string | undefined} cookieHeader
     * @returns {Promise<string | null>}
     */
    async verify(cookieHeader) {
      if (!secret) return null;
      const value = readCookie(cookieHeader, PHONE_COOKIE);
      if (typeof value !== "string") return null;
      const parts = value.split(".");
      if (parts.length !== 3) return null;
      const [id, expiresText, signature] = parts;
      if (!/^[A-Za-z0-9_-]{22}$/.test(id) || !/^\d{1,12}$/.test(expiresText) || !/^[0-9a-f]{64}$/.test(signature)) {
        return null;
      }
      const expires = Number(expiresText);
      if (expires <= Math.floor(now() / 1000)) return null;
      const expected = Buffer.from(sign(id, expires, await currentStickerToken()), "hex");
      const given = Buffer.from(signature, "hex");
      if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
      return id;
    },
  };
}

/**
 * Who is asking for a print job: a device token (Authorization: Bearer, kiosk or tablet) gives
 * "device:<id>"; a phone session cookie gives "phone:<id>"; anything else gives null (401 on job
 * routes). A bearer header that is not a device token (for example an admin JWT) is ignored, so
 * the cookie can still count.
 * @param {{
 *   devices: { verify: (token: string) => Promise<{ id: string } | null> },
 *   sessions: ReturnType<typeof createPhoneSessions>,
 * }} deps
 * @returns {(request: import("fastify").FastifyRequest) => Promise<string | null>}
 */
export function createScopeResolver({ devices, sessions }) {
  return async (request) => {
    const auth = request.headers?.authorization;
    if (typeof auth === "string" && auth.startsWith("Bearer ")) {
      const device = await devices.verify(auth.slice(7).trim());
      if (device) return `device:${device.id}`;
    }
    const phone = await sessions.verify(request.headers?.cookie);
    return phone ? `phone:${phone}` : null;
  };
}
