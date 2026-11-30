import { createHmac, createPublicKey, createVerify, randomBytes, timingSafeEqual, createHash } from "node:crypto";

/**
 * Admin sign-in through Tunnus (OpenID Connect, authorization code + PKCE).
 *
 * Nothing here touches the network except through the injected `fetchImpl`, so tests can
 * run a fake issuer. The browser only ever holds two cookies: a short-lived login state
 * cookie during the redirect round trip, and a signed admin session cookie afterwards.
 * Both are HMAC-signed with SIPSI_SESSION_SECRET, which is separate from the leaflet link key.
 */

const DISCOVERY_TTL_MS = 60 * 60 * 1000;
const JWKS_TTL_MS = 10 * 60 * 1000;
const LOGIN_TTL_SECONDS = 10 * 60;

/** @param {string} value */
export function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

/** @param {Buffer} buffer */
export function sha256Base64url(buffer) {
  return createHash("sha256").update(buffer).digest("base64url");
}

/**
 * Signs a JSON payload as `<base64url(json)>.<base64url(hmac)>`.
 * @param {object} payload
 * @param {string} secret
 */
export function signPayload(payload, secret) {
  const body = base64url(JSON.stringify(payload));
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${mac}`;
}

/**
 * Returns the payload when the signature matches and it has not expired, else null.
 * @param {string | undefined} token
 * @param {string} secret
 * @param {number} nowSeconds
 * @returns {Record<string, any> | null}
 */
export function readSignedPayload(token, secret, nowSeconds) {
  if (typeof token !== "string") return null;
  const dot = token.indexOf(".");
  if (dot < 1) return null;
  const body = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1));
  const expected = Buffer.from(createHmac("sha256", secret).update(body).digest("base64url"));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof payload?.exp !== "number" || payload.exp <= nowSeconds) return null;
  return payload;
}

/**
 * Verifies an RS256 JWT against the issuer's JWKS. Checks signature, issuer, audience,
 * expiry and nonce. Returns the claims or throws.
 * @param {string} jwt
 * @param {{ jwks: { keys: any[] }, issuer: string, clientId: string, nonce: string, nowSeconds: number }} expect
 */
export function verifyIdToken(jwt, expect) {
  const parts = String(jwt).split(".");
  if (parts.length !== 3) throw new Error("malformed id token");
  const [headerPart, payloadPart, signaturePart] = parts;
  const header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
  if (header.alg !== "RS256") throw new Error("unsupported id token algorithm");
  const jwk = expect.jwks.keys.find((key) => key.kid === header.kid && key.kty === "RSA");
  if (!jwk) throw new Error("no signing key for id token");
  const key = createPublicKey({ key: jwk, format: "jwk" });
  const verifier = createVerify("RSA-SHA256");
  verifier.update(`${headerPart}.${payloadPart}`);
  if (!verifier.verify(key, Buffer.from(signaturePart, "base64url"))) {
    throw new Error("id token signature does not match");
  }
  const claims = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
  if (claims.iss !== expect.issuer) throw new Error("id token issuer mismatch");
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audience.includes(expect.clientId)) throw new Error("id token audience mismatch");
  if (typeof claims.exp !== "number" || claims.exp <= expect.nowSeconds) throw new Error("id token expired");
  if (claims.nonce !== expect.nonce) throw new Error("id token nonce mismatch");
  return claims;
}

/**
 * @param {object} options
 * @param {string} options.issuer           Tunnus issuer URL (SIPSI_TUNNUS_ISSUER), no trailing slash needed
 * @param {string} options.clientId         SIPSI_TUNNUS_CLIENT_ID
 * @param {string} options.clientSecret     SIPSI_TUNNUS_CLIENT_SECRET
 * @param {string} options.redirectUri      Absolute callback URL, e.g. https://host/api/auth/callback
 * @param {string} options.adminGroup       Group claim that grants admin (SIPSI_ADMIN_GROUP)
 * @param {string} options.sessionSecret    HMAC key for cookies (SIPSI_SESSION_SECRET, >= 32 chars)
 * @param {number} [options.sessionTtlSeconds]
 * @param {typeof fetch} [options.fetchImpl]
 * @param {() => number} [options.now]      Milliseconds
 */
export function createAdminAuth({
  issuer,
  clientId,
  clientSecret,
  redirectUri,
  adminGroup,
  sessionSecret,
  sessionTtlSeconds = 8 * 60 * 60,
  fetchImpl = fetch,
  now = Date.now,
}) {
  if (!issuer || !clientId || !clientSecret || !redirectUri || !adminGroup) {
    throw new Error("admin sign-in needs issuer, client id, client secret, redirect URI and admin group");
  }
  if (!sessionSecret || sessionSecret.length < 32) {
    throw new Error("SIPSI_SESSION_SECRET must be at least 32 characters");
  }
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

  return {
    /**
     * Starts a login: returns the URL to redirect to and the signed state cookie value.
     * @returns {Promise<{ location: string, stateCookie: string }>}
     */
    async beginLogin() {
      const doc = await discovery();
      const verifier = randomBytes(32).toString("base64url");
      const state = randomBytes(16).toString("base64url");
      const nonce = randomBytes(16).toString("base64url");
      const nowSeconds = Math.floor(now() / 1000);
      const url = new URL(doc.authorization_endpoint);
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: "openid profile groups",
        state,
        nonce,
        code_challenge: sha256Base64url(Buffer.from(verifier)),
        code_challenge_method: "S256",
      }).toString();
      const stateCookie = signPayload(
        { state, nonce, verifier, exp: nowSeconds + LOGIN_TTL_SECONDS },
        sessionSecret,
      );
      return { location: url.toString(), stateCookie };
    },

    /**
     * Finishes a login. Throws when state, code, token or group do not check out.
     * @returns {Promise<{ sessionCookie: string, subject: string }>}
     */
    async finishLogin({ code, state, stateCookie }) {
      const nowSeconds = Math.floor(now() / 1000);
      const saved = readSignedPayload(stateCookie, sessionSecret, nowSeconds);
      if (!saved || saved.state !== state) throw new Error("login state does not match");
      const doc = await discovery();
      const res = await fetchImpl(doc.token_endpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          client_id: clientId,
          client_secret: clientSecret,
          code_verifier: saved.verifier,
        }),
      });
      if (!res.ok) throw new Error(`token exchange failed with ${res.status}`);
      const tokens = await res.json();
      const claims = verifyIdToken(tokens.id_token, {
        jwks: await jwks(),
        issuer: doc.issuer ?? base,
        clientId,
        nonce: saved.nonce,
        nowSeconds,
      });
      const groups = Array.isArray(claims.groups) ? claims.groups : [];
      if (!groups.includes(adminGroup)) throw new Error("account is not in the admin group");
      const payload = { sub: String(claims.sub), exp: nowSeconds + sessionTtlSeconds };
      return { sessionCookie: signPayload(payload, sessionSecret), subject: payload.sub };
    },

    /**
     * @param {string | undefined} cookieValue
     * @returns {boolean}
     */
    isAdminSession(cookieValue) {
      return readSignedPayload(cookieValue, sessionSecret, Math.floor(now() / 1000)) !== null;
    },
  };
}
