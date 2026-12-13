import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createPhoneSessions, createScopeResolver, PHONE_SESSION_SECONDS } from "../src/phone-session.js";
import { fakePdf, makeTestApp, multipartFile } from "./helpers.js";

const SECRET = "session-secret-for-tests-0123456789";
const ADMIN = { resolveAdmin: () => true };

/** Opens the sticker page and returns the phone cookie pair ("sipsi_phone=...") and the raw header. */
async function openPhone(app) {
  const { token } = (await app.inject({ method: "GET", url: "/api/v1/admin/sticker" })).json();
  const res = await app.inject({ method: "GET", url: `/p/${token}` });
  const raw = [].concat(res.headers["set-cookie"] ?? []).find((c) => c.startsWith("sipsi_phone="));
  return { token, raw, pair: raw?.split(";")[0] };
}

async function leafletWithPdf(app) {
  const { id } = (await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "Kutsu" } })).json();
  await app.inject({ method: "PUT", url: `/api/v1/leaflets/${id}/pdf`, ...multipartFile("file", fakePdf(60)) });
  return id;
}

test("the phone cookie is HttpOnly, SameSite=Lax, two hours, Path=/ and not Secure over http", async () => {
  const { app } = await makeTestApp({ ...ADMIN, sessionSecret: SECRET });
  const { raw } = await openPhone(app);
  assert.match(raw, /^sipsi_phone=[A-Za-z0-9_-]{22}\.\d+\.[0-9a-f]{64};/);
  assert.match(raw, /; Path=\/;/);
  assert.match(raw, /; HttpOnly;/);
  assert.match(raw, /; SameSite=Lax;/);
  assert.match(raw, /; Max-Age=7200/);
  assert.ok(!/; Secure/.test(raw));
});

test("with an https public URL the phone cookie is Secure", async () => {
  const { app } = await makeTestApp({ ...ADMIN, sessionSecret: SECRET, secureCookies: true });
  const { raw } = await openPhone(app);
  assert.match(raw, /; Secure/);
});

test("a page view refreshes the session: each view sets a new expiry", async () => {
  const { app } = await makeTestApp({ ...ADMIN, sessionSecret: SECRET });
  const a = await openPhone(app);
  const b = await openPhone(app);
  assert.notEqual(a.pair, b.pair, "a new random session id on each view");
});

test("without a session secret the page is served but no phone cookie is set, and jobs are refused", async () => {
  const { app } = await makeTestApp(ADMIN);
  const { token, raw } = await openPhone(app);
  assert.equal(raw, undefined);
  assert.equal((await app.inject({ method: "GET", url: `/p/${token}` })).statusCode, 200);
  const leafletId = await leafletWithPdf(app);
  const res = await app.inject({ method: "POST", url: "/api/v1/jobs", payload: { leafletId } });
  assert.equal(res.statusCode, 401);
});

test("a phone session creates jobs in its own scope, and only that session can read them", async () => {
  const { app } = await makeTestApp({ ...ADMIN, sessionSecret: SECRET });
  const leafletId = await leafletWithPdf(app);
  const one = await openPhone(app);
  const two = await openPhone(app);
  const created = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { cookie: one.pair }, payload: { leafletId, copies: 2 } });
  assert.equal(created.statusCode, 201);
  const mine = await app.inject({ method: "GET", url: "/api/v1/jobs", headers: { cookie: one.pair } });
  assert.equal(mine.json().items.length, 1);
  const theirs = await app.inject({ method: "GET", url: "/api/v1/jobs", headers: { cookie: two.pair } });
  assert.equal(theirs.json().items.length, 0);
  const probe = await app.inject({ method: "GET", url: `/api/v1/jobs/${created.json().id}`, headers: { cookie: two.pair } });
  assert.equal(probe.statusCode, 404);
});

test("a forged, altered or expired phone cookie is not a scope", async () => {
  const { app } = await makeTestApp({ ...ADMIN, sessionSecret: SECRET });
  const leafletId = await leafletWithPdf(app);
  const { pair } = await openPhone(app);
  const [name, value] = pair.split("=");
  const [id, expires, sig] = value.split(".");

  const altered = `${name}=${id}.${expires}.${"0".repeat(64)}`;
  const otherId = `${name}=AAAAAAAAAAAAAAAAAAAAAA.${expires}.${sig}`;
  const past = Math.floor(Date.now() / 1000) - 10;
  const forgedExpired = `${name}=${id}.${past}.${createHmac("sha256", SECRET).update(`phone.v1|${id}|${past}|x`).digest("hex")}`;
  const wrongSecret = `${name}=${id}.${expires}.${createHmac("sha256", "other-secret-0123456789012345678901").update(`phone.v1|${id}|${expires}|x`).digest("hex")}`;
  for (const cookie of [altered, otherId, forgedExpired, wrongSecret, "sipsi_phone=garbage", `sipsi_phone=${id}`]) {
    const res = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { cookie }, payload: { leafletId } });
    assert.equal(res.statusCode, 401, `refused: ${cookie.slice(0, 40)}`);
  }
});

test("rotating the sticker token ends every phone session", async () => {
  const { app } = await makeTestApp({ ...ADMIN, sessionSecret: SECRET });
  const leafletId = await leafletWithPdf(app);
  const { pair } = await openPhone(app);
  const before = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { cookie: pair }, payload: { leafletId } });
  assert.equal(before.statusCode, 201);
  await app.inject({ method: "POST", url: "/api/v1/admin/sticker/rotate" });
  const after = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { cookie: pair }, payload: { leafletId } });
  assert.equal(after.statusCode, 401);
});

test("a device bearer token gives a device scope; an unknown token alone gives 401", async () => {
  const { app } = await makeTestApp({ ...ADMIN, sessionSecret: SECRET });
  const leafletId = await leafletWithPdf(app);
  const { token } = await app.sipsi.devices.create("Tabletti");
  const headers = { authorization: `Bearer ${token}` };
  const created = await app.inject({ method: "POST", url: "/api/v1/jobs", headers, payload: { leafletId, copies: 3 } });
  assert.equal(created.statusCode, 201);
  const listed = await app.inject({ method: "GET", url: "/api/v1/jobs", headers });
  assert.equal(listed.json().items.length, 1);
  const other = await app.inject({ method: "GET", url: "/api/v1/jobs", headers: { authorization: `Bearer ${"x".repeat(30)}` } });
  assert.equal(other.statusCode, 401);
});

test("a revoked device token no longer gives a scope", async () => {
  const { app } = await makeTestApp({ ...ADMIN, sessionSecret: SECRET });
  const leafletId = await leafletWithPdf(app);
  const { device, token } = await app.sipsi.devices.create("Kioski");
  await app.sipsi.devices.revoke(device.id);
  const res = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { authorization: `Bearer ${token}` }, payload: { leafletId } });
  assert.equal(res.statusCode, 401);
});

test("a phone session's jobs count against the phone quota, not the device quota", async () => {
  const { app } = await makeTestApp({ ...ADMIN, sessionSecret: SECRET });
  const leafletId = await leafletWithPdf(app);
  const { pair } = await openPhone(app);
  const { token } = await app.sipsi.devices.create("Tabletti");
  // Phone default: 10 sheets per hour.
  const full = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { cookie: pair }, payload: { leafletId, copies: 10 } });
  assert.equal(full.statusCode, 201);
  const over = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { cookie: pair }, payload: { leafletId, copies: 1 } });
  assert.equal(over.statusCode, 429);
  // The device has its own 20 sheets and still prints.
  const device = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { authorization: `Bearer ${token}` }, payload: { leafletId, copies: 5 } });
  assert.equal(device.statusCode, 201);
});

test("createPhoneSessions: a session is refused once its two hours are over", async () => {
  let t = Date.parse("2026-06-01T10:00:00Z");
  const sessions = createPhoneSessions({ secret: SECRET, currentStickerToken: async () => "tok", now: () => t });
  const { setCookie } = await sessions.issue();
  const value = setCookie.split(";")[0].slice("sipsi_phone=".length);
  const id = value.split(".")[0];
  assert.equal(await sessions.verify(`sipsi_phone=${value}`), id);
  t += (PHONE_SESSION_SECONDS - 1) * 1000;
  assert.equal(await sessions.verify(`sipsi_phone=${value}`), id, "still valid one second before the end");
  t += 2000;
  assert.equal(await sessions.verify(`sipsi_phone=${value}`), null, "expired");
});

test("createScopeResolver: a phone cookie beats no header, a device token beats a cookie", async () => {
  const sessions = createPhoneSessions({ secret: SECRET, currentStickerToken: async () => "tok" });
  const { setCookie } = await sessions.issue();
  const cookie = setCookie.split(";")[0];
  const id = cookie.slice("sipsi_phone=".length).split(".")[0];
  const devices = { verify: async (token) => (token === "device-token-0123456789" ? { id: "dev-1" } : null) };
  const resolve = createScopeResolver({ devices, sessions });
  assert.equal(await resolve({ headers: { cookie } }), `phone:${id}`);
  assert.equal(await resolve({ headers: { cookie, authorization: "Bearer device-token-0123456789" } }), "device:dev-1");
  assert.equal(await resolve({ headers: { authorization: "Bearer device-token-0123456789" } }), "device:dev-1");
  assert.equal(await resolve({ headers: {} }), null);
  // An admin JWT (or any non-device bearer) does not block the phone cookie.
  assert.equal(await resolve({ headers: { cookie, authorization: "Bearer aaa.bbb.ccc" } }), `phone:${id}`);
});
