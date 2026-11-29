import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Signed PDF links: a leaflet PDF can be fetched without a session until the link expires.
 * The signature covers the leaflet id and the expiry time (Unix seconds).
 */

/**
 * @param {string} secret HMAC key (SIPSI_LINK_SECRET). Never logged.
 * @param {string} leafletId
 * @param {number} expires Unix seconds.
 * @returns {string} Hex signature.
 */
export function signLeafletLink(secret, leafletId, expires) {
  return createHmac("sha256", secret).update(`${leafletId}.${expires}`).digest("hex");
}

/**
 * Checks a signed link. Uses a constant-time comparison.
 * @param {{ secret: string, leafletId: string, expires: number, signature: string, now?: number }} input
 * @returns {boolean}
 */
export function verifyLeafletLink({ secret, leafletId, expires, signature, now = Math.floor(Date.now() / 1000) }) {
  if (!Number.isInteger(expires) || expires < now) return false;
  if (typeof signature !== "string" || !/^[0-9a-f]{64}$/.test(signature)) return false;
  const expected = Buffer.from(signLeafletLink(secret, leafletId, expires), "hex");
  const given = Buffer.from(signature, "hex");
  return expected.length === given.length && timingSafeEqual(expected, given);
}
