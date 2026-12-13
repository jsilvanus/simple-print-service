import { createPublicKey, createVerify } from "node:crypto";
import { HttpError } from "./errors.js";

const DISCOVERY_TTL_MS = 60 * 60 * 1000;
const JWKS_TTL_MS = 10 * 60 * 1000;

/**
 * A bearer token that does not verify. Always 401 with the same text (the client learns nothing
 * about why); `reason` and the client id go to the audit log only.
 */
export class TokenRejected extends HttpError {
  /**
   * @param {string} reason malformed | signature | keys | issuer | expired
   * @param {{ clientId?: string | null, jti?: string | null }} [who] known only once the signature checked out
   */
  constructor(reason, who = {}) {
    super(401, "invalid or expired token");
    this.name = "TokenRejected";
    this.reason = reason;
    this.clientId = who.clientId ?? null;
    this.jti = who.jti ?? null;
  }
}

/** The bearer token of a request (trimmed), or null when there is no Bearer header. */
export function bearerTokenOf(request) {
  const auth = request.headers?.authorization;
  if (typeof auth !== "string" || !auth.startsWith("Bearer ")) return null;
  const token = auth.slice(7).trim();
  return token || null;
}

/**
 * Verifies RS256 JWTs from the Tunnus OIDC issuer (JWKS cache, issuer, expiry, signature).
 * Used for admin sign-in bearers (verifyRequest) and for service tokens (verifyToken, see caller.js).
 * @param {object} options
 * @param {string} options.issuer
 * @param {string} [options.adminGroup]
 * @param {string[]} [options.publishGroups] Extra groups (SIPSI_PUBLISH_GROUPS, e.g. the Canva write group) that may manage leaflets
 *   with a bearer token, like the admin group. They get no other admin rights.
 * @param {typeof fetch} [options.fetchImpl]
 * @param {() => number} [options.now]
 */
export function createBearerAuth({ issuer, adminGroup = "", publishGroups = [], fetchImpl = fetch, now = Date.now }) {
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
   * Verifies a token string and returns its claims. Checks the signature, the issuer and the expiry
   * only; audience and the kind of token are the caller's business.
   * @param {string} token
   * @returns {Promise<Record<string, any>>}
   * @throws {TokenRejected}
   */
  async function verifyToken(token) {
    const parts = typeof token === "string" ? token.split(".") : [];
    if (parts.length !== 3) throw new TokenRejected("malformed");
    const [headerPart, payloadPart, signaturePart] = parts;

    let header;
    try {
      header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
    } catch {
      throw new TokenRejected("malformed");
    }
    if (header.alg !== "RS256") throw new TokenRejected("malformed");

    let claims;
    try {
      const { keys } = await jwks();
      const jwk = keys.find((k) => k.kid === header.kid && k.kty === "RSA");
      if (!jwk) throw new Error("unknown kid");
      const key = createPublicKey({ key: jwk, format: "jwk" });
      const verifier = createVerify("RSA-SHA256");
      verifier.update(`${headerPart}.${payloadPart}`);
      if (!verifier.verify(key, Buffer.from(signaturePart, "base64url"))) throw new Error("bad signature");
    } catch {
      throw new TokenRejected("signature");
    }

    try {
      claims = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
    } catch {
      throw new TokenRejected("malformed");
    }
    // From here the signature is good, so the claims can name who sent the token (for the audit log).
    const who = {
      clientId: typeof claims.client_id === "string" ? claims.client_id : null,
      jti: typeof claims.jti === "string" ? claims.jti : null,
    };
    if (claims.iss !== base) throw new TokenRejected("issuer", who);
    const nowSeconds = Math.floor(now() / 1000);
    if (typeof claims.exp !== "number" || claims.exp <= nowSeconds) throw new TokenRejected("expired", who);
    return claims;
  }

  /**
   * Verifies the Authorization: Bearer <token> header on a Fastify request (admin use).
   * Throws HttpError(401) on missing/invalid/expired token and HttpError(403) on insufficient rights.
   * @param {import("fastify").FastifyRequest} request
   */
  async function verifyRequest(request) {
    const token = bearerTokenOf(request);
    if (!token) throw new HttpError(401, "missing bearer token");
    const claims = await verifyToken(token);

    const allowed = [adminGroup, ...publishGroups].filter(Boolean);
    if (allowed.length > 0) {
      const groups = Array.isArray(claims.groups) ? claims.groups : [];
      if (!allowed.some((g) => groups.includes(g))) {
        throw new HttpError(403, "insufficient rights");
      }
    }
    return claims;
  }

  return { verifyRequest, verifyToken };
}
