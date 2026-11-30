import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createSign } from "node:crypto";
import { createAdminAuth, verifyIdToken, signPayload, readSignedPayload } from "../src/admin-auth.js";
import { readCookie, SESSION_COOKIE, STATE_COOKIE } from "../src/routes/admin-auth.js";
import { makeTestApp } from "./helpers.js";

const ISSUER = "https://issuer.example";
const CLIENT = "sipsi";
const SECRET = "s".repeat(40);
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", use: "sig", alg: "RS256" };

/** Value of a Set-Cookie for `name` from a response, or undefined. */
function setCookieValue(res, name) {
  const all = [].concat(res.headers["set-cookie"] ?? []);
  const hit = all.find((c) => c.startsWith(`${name}=`));
  return hit ? hit.slice(name.length + 1).split(";")[0] : undefined;
}

function sign(claims, { kid = "k1", key = privateKey } = {}) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid })).toString("base64url");
  const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${body}`);
  return `${header}.${body}.${signer.sign(key).toString("base64url")}`;
}

/** Fake Tunnus: discovery, JWKS and token endpoint. `state` carries the nonce and PKCE check. */
function fakeIssuer({ groups = ["sipsi-admin"], nonceOverride } = {}) {
  const seen = { exchange: null };
  const fetchImpl = async (url, init) => {
    const u = String(url);
    const json = (body) => new Response(JSON.stringify(body), { status: 200 });
    if (u === `${ISSUER}/.well-known/openid-configuration`) {
      return json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
      });
    }
    if (u === `${ISSUER}/jwks`) return json({ keys: [jwk] });
    if (u === `${ISSUER}/token`) {
      seen.exchange = Object.fromEntries(new URLSearchParams(init.body));
      const nonce = seen.nonce;
      const id_token = sign({
        iss: ISSUER,
        aud: CLIENT,
        sub: "member-1",
        exp: Math.floor(Date.now() / 1000) + 300,
        nonce: nonceOverride ?? nonce,
        groups,
      });
      return json({ id_token });
    }
    throw new Error(`unexpected ${u}`);
  };
  return { fetchImpl, seen };
}

function makeAuth(fetchImpl, extra = {}) {
  return createAdminAuth({
    issuer: ISSUER,
    clientId: CLIENT,
    clientSecret: "client-secret",
    redirectUri: "https://print.example/api/auth/callback",
    adminGroup: "sipsi-admin",
    sessionSecret: SECRET,
    fetchImpl,
    ...extra,
  });
}

test("verifyIdToken accepts a good token and rejects bad audience, nonce, expiry and signature", () => {
  const now = Math.floor(Date.now() / 1000);
  const base = { iss: ISSUER, aud: CLIENT, sub: "a", exp: now + 60, nonce: "n" };
  const ctx = { jwks: { keys: [jwk] }, issuer: ISSUER, clientId: CLIENT, nonce: "n", nowSeconds: now };
  assert.equal(verifyIdToken(sign(base), ctx).sub, "a");
  assert.throws(() => verifyIdToken(sign({ ...base, aud: "other" }), ctx), /audience/);
  assert.throws(() => verifyIdToken(sign({ ...base, nonce: "m" }), ctx), /nonce/);
  assert.throws(() => verifyIdToken(sign({ ...base, exp: now - 1 }), ctx), /expired/);
  const forged = sign(base, { key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey });
  assert.throws(() => verifyIdToken(forged, ctx), /signature/);
});

test("signed payloads reject tampering and expiry", () => {
  const token = signPayload({ sub: "a", exp: 100 }, SECRET);
  assert.ok(readSignedPayload(token, SECRET, 50));
  assert.equal(readSignedPayload(token, SECRET, 100), null);
  const flipped = (token[0] === "A" ? "B" : "A") + token.slice(1);
  assert.equal(readSignedPayload(flipped, SECRET, 50), null);
  assert.equal(readSignedPayload(token, "t".repeat(40), 50), null);
});

test("full sign-in opens the admin routes; the session cookie is required", async () => {
  const issuer = fakeIssuer();
  const auth = makeAuth(issuer.fetchImpl);
  const { app } = await makeTestApp({
    adminAuth: { auth, secure: true },
    resolveAdmin: (r) => auth.isAdminSession(readCookie(r.headers.cookie, SESSION_COOKIE)),
  });

  const login = await app.inject({ method: "GET", url: "/admin/login" });
  assert.equal(login.statusCode, 302);
  const location = new URL(login.headers.location);
  assert.equal(location.origin + location.pathname, `${ISSUER}/authorize`);
  assert.equal(location.searchParams.get("code_challenge_method"), "S256");
  const state = location.searchParams.get("state");
  issuer.seen.nonce = location.searchParams.get("nonce");
  const stateCookie = setCookieValue(login, STATE_COOKIE);
  assert.ok(stateCookie, "state cookie set");
  assert.match(login.headers["set-cookie"], /HttpOnly; SameSite=Lax/);
  assert.match(login.headers["set-cookie"], /Secure/);

  const denied = await app.inject({ method: "GET", url: "/api/v1/admin/devices" });
  assert.equal(denied.statusCode, 403);

  const back = await app.inject({
    method: "GET",
    url: `/api/auth/callback?code=abc&state=${state}`,
    headers: { cookie: `${STATE_COOKIE}=${stateCookie}` },
  });
  assert.equal(back.statusCode, 302);
  assert.equal(back.headers.location, "/admin");
  assert.equal(issuer.seen.exchange.code_verifier.length > 20, true);
  const session = setCookieValue(back, SESSION_COOKIE);
  assert.ok(session);

  const listed = await app.inject({
    method: "GET",
    url: "/api/v1/admin/devices",
    headers: { cookie: `${SESSION_COOKIE}=${session}` },
  });
  assert.equal(listed.statusCode, 200);
});

test("an account outside the admin group gets no session", async () => {
  const issuer = fakeIssuer({ groups: ["parish"] });
  const auth = makeAuth(issuer.fetchImpl);
  const { app } = await makeTestApp({ adminAuth: { auth, secure: false } });
  const login = await app.inject({ method: "GET", url: "/admin/login" });
  const location = new URL(login.headers.location);
  issuer.seen.nonce = location.searchParams.get("nonce");
  const stateCookie = setCookieValue(login, STATE_COOKIE);
  const back = await app.inject({
    method: "GET",
    url: `/api/auth/callback?code=abc&state=${location.searchParams.get("state")}`,
    headers: { cookie: `${STATE_COOKIE}=${stateCookie}` },
  });
  assert.equal(back.statusCode, 403);
  assert.equal(back.headers["set-cookie"], undefined);
});

test("a callback whose state does not match the cookie is refused", async () => {
  const issuer = fakeIssuer();
  const auth = makeAuth(issuer.fetchImpl);
  const { app } = await makeTestApp({ adminAuth: { auth, secure: false } });
  const login = await app.inject({ method: "GET", url: "/admin/login" });
  const stateCookie = setCookieValue(login, STATE_COOKIE);
  const back = await app.inject({
    method: "GET",
    url: "/api/auth/callback?code=abc&state=wrong",
    headers: { cookie: `${STATE_COOKIE}=${stateCookie}` },
  });
  assert.equal(back.statusCode, 403);
  assert.equal(issuer.seen.exchange, null, "no token exchange without a matching state");
});

test("logout clears the session cookie", async () => {
  const auth = makeAuth(fakeIssuer().fetchImpl);
  const { app } = await makeTestApp({ adminAuth: { auth, secure: false } });
  const out = await app.inject({ method: "POST", url: "/admin/logout" });
  assert.equal(out.statusCode, 204);
  assert.match(out.headers["set-cookie"], /sipsi_admin=;.*Max-Age=0/);
});
