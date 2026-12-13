import { randomUUID, generateKeyPairSync, createSign } from "node:crypto";
import { createBearerAuth } from "../src/bearer-auth.js";
import { fakePdf, makeTestApp, multipartFile } from "./helpers.js";

/**
 * Shared fixtures for the service-caller tests: a fake Tunnus issuer with a real RS256 key, service
 * tokens signed with it, and the admin/phone helpers the tests need. The admin is the x-admin header.
 */
export const ISSUER = "https://tunnus.example";
export const RESOURCE = "https://sipsi.example/sipsi";
export const ADMIN = { "x-admin": "yes" };
export const SESSION_SECRET = "session-secret-for-tests-0123456789";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", use: "sig", alg: "RS256" };

/** An RS256 JWT signed with `key` (default: the issuer's key). */
export function sign(claims, { kid = "k1", key = privateKey } = {}) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid })).toString("base64url");
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${body}`);
  return `${header}.${body}.${signer.sign(key).toString("base64url")}`;
}

/** Fake Tunnus: discovery and JWKS only (service tokens need no token endpoint). */
export function fakeIssuerFetch() {
  return async (url) => {
    const u = String(url);
    const json = (body) => new Response(JSON.stringify(body), { status: 200 });
    if (u === `${ISSUER}/.well-known/openid-configuration`) {
      return json({ issuer: ISSUER, jwks_uri: `${ISSUER}/jwks` });
    }
    if (u === `${ISSUER}/jwks`) return json({ keys: [jwk] });
    throw new Error(`unexpected ${u}`);
  };
}

/** The verifier the app gets in production (createBearerAuth with the Tunnus issuer). */
export function makeBearer() {
  return createBearerAuth({ issuer: ISSUER, adminGroup: "sipsi-admins", fetchImpl: fakeIssuerFetch() });
}

/**
 * A service token for a client, as Tunnus issues it: 10 minutes, audience = SiPSi, sub = client id,
 * no user claims. `overrides` change any claim; a value of undefined removes it.
 */
export function serviceToken(overrides = {}, options = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: ISSUER,
    sub: "sissi",
    client_id: "sissi",
    aud: RESOURCE,
    scope: "print:submit print:read",
    iat: now,
    exp: now + 600,
    jti: randomUUID(),
    ...overrides,
  };
  for (const [name, value] of Object.entries(claims)) if (value === undefined) delete claims[name];
  return sign(claims, options);
}

/**
 * An app with service callers on: the issuer, the SiPSi resource and the admin sign-in (x-admin header).
 * @param {object} [options] passed to makeTestApp (e.g. servicePrinting, serviceResource)
 */
export function serviceApp(options = {}) {
  return makeTestApp({
    bearer: makeBearer(),
    serviceResource: RESOURCE,
    resolveAdmin: (request) => request.headers["x-admin"] === "yes",
    sessionSecret: SESSION_SECRET,
    rateLimitPerMinute: 10000,
    ...options,
  });
}

/**
 * A leaflet with a PDF, created through the admin routes.
 * @param {import("fastify").FastifyInstance} app
 * @param {{ title?: string, serviceAllowed?: boolean }} [input]
 * @returns {Promise<string>} leaflet id
 */
export async function leafletWithPdf(app, { title = "Kutsu", serviceAllowed = undefined } = {}) {
  const payload = serviceAllowed === undefined ? { title } : { title, serviceAllowed };
  const created = await app.inject({ method: "POST", url: "/api/v1/admin/leaflets", headers: ADMIN, payload });
  const { id } = created.json();
  const up = multipartFile("file", fakePdf(100));
  await app.inject({ method: "PUT", url: `/api/v1/admin/leaflets/${id}/pdf`, ...up, headers: { ...ADMIN, ...up.headers } });
  return id;
}

/** A phone session cookie (the sticker page sets it). */
export async function phoneCookie(app) {
  const { token } = (await app.inject({ method: "GET", url: "/api/v1/admin/sticker", headers: ADMIN })).json();
  const res = await app.inject({ method: "GET", url: `/p/${token}` });
  return [].concat(res.headers["set-cookie"]).find((c) => c.startsWith("sipsi_phone=")).split(";")[0];
}

/** POST /api/v1/jobs as a service client. */
export function submit(app, token, payload, headers = {}) {
  return app.inject({
    method: "POST",
    url: "/api/v1/jobs",
    headers: { authorization: `Bearer ${token}`, "idempotency-key": `key-${randomUUID()}`, ...headers },
    payload,
  });
}
