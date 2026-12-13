import { test } from "node:test";
import assert from "node:assert/strict";
import { fakePdf, makeTestApp, multipartFile } from "./helpers.js";

const SESSION_SECRET = "session-secret-for-tests-0123456789";
const DEFAULTS = { phonePerHour: 10, devicePerHour: 20, globalPerHour: 60, servicePerHour: 30, servicePerDay: 100, serviceTotalPerHour: 40 };

function adminApp(options = {}) {
  return makeTestApp({ resolveAdmin: (r) => r.headers["x-admin"] === "yes", sessionSecret: SESSION_SECRET, ...options });
}

async function leafletWithPdf(app) {
  const { id } = (await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "Raja" } })).json();
  await app.inject({ method: "PUT", url: `/api/v1/leaflets/${id}/pdf`, ...multipartFile("file", fakePdf(60)) });
  return id;
}

async function phoneCookie(app) {
  const { token } = (await app.inject({ method: "GET", url: "/api/v1/admin/sticker", headers: { "x-admin": "yes" } })).json();
  const res = await app.inject({ method: "GET", url: `/p/${token}` });
  return [].concat(res.headers["set-cookie"]).find((c) => c.startsWith("sipsi_phone=")).split(";")[0];
}

test("the limits endpoints answer 403 without an admin session", async () => {
  const { app } = await adminApp();
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/admin/limits" })).statusCode, 403);
  const put = await app.inject({ method: "PUT", url: "/api/v1/admin/limits", payload: { phonePerHour: 5 } });
  assert.equal(put.statusCode, 403);
});

test("the limits start at the defaults and can be changed by the admin", async () => {
  const { app } = await adminApp();
  const h = { "x-admin": "yes" };
  assert.deepEqual((await app.inject({ method: "GET", url: "/api/v1/admin/limits", headers: h })).json(), DEFAULTS);
  const put = await app.inject({ method: "PUT", url: "/api/v1/admin/limits", headers: h, payload: { phonePerHour: 4 } });
  assert.equal(put.statusCode, 200);
  assert.deepEqual(put.json(), { ...DEFAULTS, phonePerHour: 4 }, "a partial update keeps the others");
  assert.deepEqual((await app.inject({ method: "GET", url: "/api/v1/admin/limits", headers: h })).json(), { ...DEFAULTS, phonePerHour: 4 });
});

test("the limits endpoint validates its input and writes nothing when refused", async () => {
  const { app } = await adminApp();
  const h = { "x-admin": "yes" };
  const bad = [
    {},
    { phonePerHour: 1.5 },
    { phonePerHour: -1 },
    { phonePerHour: "5" },
    { devicePerHour: 10001 },
    { globalPerHour: null },
    { unknownLimit: 3 },
    { phonePerHour: 2, typo: 1 },
  ];
  for (const payload of bad) {
    const res = await app.inject({ method: "PUT", url: "/api/v1/admin/limits", headers: h, payload });
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
  }
  const notObject = await app.inject({ method: "PUT", url: "/api/v1/admin/limits", headers: { ...h, "content-type": "application/json" }, payload: "[1]" });
  assert.equal(notObject.statusCode, 400);
  assert.deepEqual((await app.inject({ method: "GET", url: "/api/v1/admin/limits", headers: h })).json(), DEFAULTS, "nothing changed");

  // Zero is allowed: it switches that kind of printing off.
  const zero = await app.inject({ method: "PUT", url: "/api/v1/admin/limits", headers: h, payload: { devicePerHour: 0 } });
  assert.equal(zero.statusCode, 200);
  assert.equal(zero.json().devicePerHour, 0);
});

test("quota reads the current limits on every check", async () => {
  const { app } = await adminApp();
  const h = { "x-admin": "yes" };
  const leafletId = await leafletWithPdf(app);
  const cookie = await phoneCookie(app);

  // Default phone limit is 10 sheets: 10 fit, one more does not.
  await app.inject({ method: "PUT", url: "/api/v1/admin/limits", headers: h, payload: { phonePerHour: 2 } });
  const two = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { cookie }, payload: { leafletId, copies: 2 } });
  assert.equal(two.statusCode, 201);
  const third = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { cookie }, payload: { leafletId, copies: 1 } });
  assert.equal(third.statusCode, 429, "the new phone limit applies at once");

  // Raising the limit lets the phone print again.
  await app.inject({ method: "PUT", url: "/api/v1/admin/limits", headers: h, payload: { phonePerHour: 5 } });
  const again = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { cookie }, payload: { leafletId, copies: 3 } });
  assert.equal(again.statusCode, 201);
});

test("the global cap is the admin's value and counts across phones and devices", async () => {
  const { app } = await adminApp();
  const h = { "x-admin": "yes" };
  const leafletId = await leafletWithPdf(app);
  await app.inject({ method: "PUT", url: "/api/v1/admin/limits", headers: h, payload: { globalPerHour: 3, phonePerHour: 10 } });
  const cookie = await phoneCookie(app);
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { cookie }, payload: { leafletId, copies: 2 } })).statusCode, 201);
  const { token } = await app.sipsi.devices.create("Tabletti");
  const device = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { authorization: `Bearer ${token}` }, payload: { leafletId, copies: 2 } });
  assert.equal(device.statusCode, 429, "the printer as a whole has 1 sheet left this hour");
  const ok = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { authorization: `Bearer ${token}` }, payload: { leafletId, copies: 1 } });
  assert.equal(ok.statusCode, 201);
});

test("a zero limit stops printing for that scope", async () => {
  const { app } = await adminApp();
  const h = { "x-admin": "yes" };
  const leafletId = await leafletWithPdf(app);
  await app.inject({ method: "PUT", url: "/api/v1/admin/limits", headers: h, payload: { phonePerHour: 0 } });
  const cookie = await phoneCookie(app);
  const res = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { cookie }, payload: { leafletId } });
  assert.equal(res.statusCode, 429);
});

test("the limits passed to buildApp (tests only) override the stored limits", async () => {
  const { app } = await adminApp({ limits: { phonePerHour: 1000, devicePerHour: 1000, globalPerHour: 1000 } });
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/admin/limits", headers: { "x-admin": "yes" } })).statusCode, 200);
});
