import { createPublicKey, createVerify } from "node:crypto";
import { HttpError } from "./errors.js";

const DISCOVERY_TTL_MS = 60 * 60 * 1000;
const JWKS_TTL_MS = 10 * 60 * 1000;

/**
 * Verifies an RS256 Bearer JWT against the Tunnus OIDC issuer's JWKS.
 * @param {object} options
 * @param {string} options.issuer
 * @param {string} [options.adminGroup]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {() => number} [options.now]
 */
export function createBearerAuth({ issuer, adminGroup = "", fetchImpl = fetch, now = Date.now }) {
  const base = issuer.replace(/\/+$/, "");
  /** @type {{ value: any, at: number } | null} */
  let discoveryCache = null;
  /** @type {{ value: any, at: number } | null} */
  let jwksCache = null;

  async function discovery() {
    if (!discoveryCache || now() - discoveryCache.at > DISCOVERY_TTL_MS) {
      const res = await fetchImpl(`${base}/.well-known/openid-configuration`);
      if (!res.ok) throw new Error(`discovery failed with ${res.status}`);
      discoveryCache = { value: await res.json(), at: now() };
    }
    return discoveryCache.value;
  }

  async function jwks() {
    if (!jwksCache || now() - jwksCache.at > JWKS_TTL_MS) {
      const doc = await discovery();
      const res = await fetchImpl(doc.jwks_uri);
      if (!res.ok) throw new Error(`jwks fetch failed with ${res.status}`);
      jwksCache = { value: await res.json(), at: now() };
    }
    return jwksCache.value;
  }

  /**
   * Verifies the Authorization: Bearer <token> header on a Fastify request.
   * Throws HttpError(401) on missing/invalid/expired token and HttpError(403) on insufficient rights.
   * @param {import("fastify").FastifyRequest} request
   */
  async function verifyRequest(request) {
    const auth = request.headers?.authorization;
    if (typeof auth !== "string" || !auth.startsWith("Bearer ")) {
      throw new HttpError(401, "missing bearer token");
    }
    const token = auth.slice(7).trim();
    if (!token) throw new HttpError(401, "missing bearer token");

    const parts = token.split(".");
    if (parts.length !== 3) throw new HttpError(401, "invalid or expired token");

    let claims;
    try {
      const [headerPart, payloadPart, signaturePart] = parts;
      const header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
      if (header.alg !== "RS256") throw new Error("unsupported alg");
      const { keys } = await jwks();
      const jwk = keys.find((k) => k.kid === header.kid && k.kty === "RSA");
      if (!jwk) throw new Error("unknown kid");
      const key = createPublicKey({ key: jwk, format: "jwk" });
      const verifier = createVerify("RSA-SHA256");
      verifier.update(`${headerPart}.${payloadPart}`);
      if (!verifier.verify(key, Buffer.from(signaturePart, "base64url"))) {
        throw new Error("bad signature");
      }
      claims = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
      if (claims.iss !== base) throw new Error("issuer mismatch");
      const nowSeconds = Math.floor(now() / 1000);
      if (typeof claims.exp !== "number" || claims.exp <= nowSeconds) throw new Error("expired");
    } catch {
      throw new HttpError(401, "invalid or expired token");
    }

    if (adminGroup) {
      const groups = Array.isArray(claims.groups) ? claims.groups : [];
      if (!groups.includes(adminGroup)) {
        throw new HttpError(403, "insufficient rights");
      }
    }
    return claims;
  }

  return { verifyRequest };
}
