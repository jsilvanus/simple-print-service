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

/** Domain prefix so that a voucher token can never be read as a leaflet link (or the reverse). */
const VOUCHER_DOMAIN = "voucher.v1";

/**
 * Short-lived voucher token, returned by POST /api/v1/vouchers/redeem and sent back in the
 * X-Voucher-Token header. Format: "<voucherId>.<expires>.<hex signature>".
 * @param {string} secret HMAC key (SIPSI_VOUCHER_SECRET). Never logged.
 * @param {string} voucherId
 * @param {number} expires Unix seconds.
 * @returns {string}
 */
export function signVoucherToken(secret, voucherId, expires) {
  const sig = createHmac("sha256", secret).update(`${VOUCHER_DOMAIN}|${voucherId}|${expires}`).digest("hex");
  return `${voucherId}.${expires}.${sig}`;
}

/**
 * Checks a voucher token. Returns the voucher id and expiry, or null when the token is malformed,
 * forged or expired. Uses a constant-time comparison.
 * @param {{ secret: string, token: string, now?: number }} input
 * @returns {{ voucherId: string, expires: number } | null}
 */
export function verifyVoucherToken({ secret, token, now = Math.floor(Date.now() / 1000) }) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [voucherId, expiresText, signature] = parts;
  if (!/^[0-9a-f-]{36}$/.test(voucherId) || !/^\d{1,12}$/.test(expiresText)) return null;
  const expires = Number(expiresText);
  if (expires < now) return null;
  if (!/^[0-9a-f]{64}$/.test(signature)) return null;
  const expected = Buffer.from(signVoucherToken(secret, voucherId, expires).split(".")[2], "hex");
  const given = Buffer.from(signature, "hex");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return { voucherId, expires };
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
