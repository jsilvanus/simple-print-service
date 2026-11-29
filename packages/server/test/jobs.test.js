import { test } from "node:test";
import assert from "node:assert/strict";
import { fakePdf, makeTestApp, multipartFile } from "./helpers.js";
import { verifyLeafletLink, signLeafletLink } from "../src/signing.js";

/** Scope resolver for tests: the x-test-scope header stands in for a phone session or device token. */
const resolveScope = (request) => request.headers["x-test-scope"] ?? null;

/** Creates a leaflet with a PDF and returns its id. */
async function leafletWithPdf(app) {
  const { id } = (await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "Juhlakutsu" } })).json();
  const up = multipartFile("file", fakePdf(100));
  await app.inject({ method: "PUT", url: `/api/v1/leaflets/${id}/pdf`, ...up });
  return id;
}

test("jobs need a scope; anonymous requests get 401", async () => {
  const { app } = await makeTestApp({ resolveScope });
  const id = await leafletWithPdf(app);
  const r = await app.inject({ method: "POST", url: "/api/v1/jobs", payload: { leafletId: id } });
  assert.equal(r.statusCode, 401);
});

test("a job is queued for its scope and only that scope can read it", async () => {
  const { app } = await makeTestApp({ resolveScope });
  const leafletId = await leafletWithPdf(app);

  const created = await app.inject({
    method: "POST",
    url: "/api/v1/jobs",
    headers: { "x-test-scope": "phone:a" },
    payload: { leafletId, copies: 2, color: false },
  });
  assert.equal(created.statusCode, 201);
  const job = created.json();
  assert.equal(job.status, "QUEUED");
  assert.equal(job.copies, 2);
  assert.equal(job.sheets, 2);
  assert.equal(job.color, false);

  const own = await app.inject({ method: "GET", url: `/api/v1/jobs/${job.id}`, headers: { "x-test-scope": "phone:a" } });
  assert.equal(own.statusCode, 200);
  const other = await app.inject({ method: "GET", url: `/api/v1/jobs/${job.id}`, headers: { "x-test-scope": "phone:b" } });
  assert.equal(other.statusCode, 404);

  const list = await app.inject({ method: "GET", url: "/api/v1/jobs", headers: { "x-test-scope": "phone:a" } });
  assert.equal(list.json().items.length, 1);
});

test("a job needs a leaflet that has a PDF and valid copies", async () => {
  const { app } = await makeTestApp({ resolveScope });
  const h = { "x-test-scope": "device:kiosk-1" };
  const noPdf = (await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "tyhjä" } })).json();

  const r1 = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: h, payload: { leafletId: noPdf.id } });
  assert.equal(r1.statusCode, 400);
  const leafletId = await leafletWithPdf(app);
  const r2 = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: h, payload: { leafletId, copies: 0 } });
  assert.equal(r2.statusCode, 400);
  const r3 = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: h, payload: { leafletId, copies: 11 } });
  assert.equal(r3.statusCode, 400);
});

test("phone quota is 10 sheets per hour; the 11th sheet is refused with 429", async () => {
  const { app } = await makeTestApp({ resolveScope });
  const leafletId = await leafletWithPdf(app);
  const h = { "x-test-scope": "phone:p1" };

  const first = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: h, payload: { leafletId, copies: 7 } });
  assert.equal(first.statusCode, 201);
  const second = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: h, payload: { leafletId, copies: 3 } });
  assert.equal(second.statusCode, 201);
  const refused = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: h, payload: { leafletId, copies: 1 } });
  assert.equal(refused.statusCode, 429);
  assert.equal(refused.json().error, "this device has reached its hourly sheet limit, try again later");

  // another phone is not affected by this phone's quota
  const other = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { "x-test-scope": "phone:p2" }, payload: { leafletId, copies: 5 } });
  assert.equal(other.statusCode, 201);
});

test("the global hourly cap applies across all scopes", async () => {
  const { app } = await makeTestApp({ resolveScope, limits: { globalPerHour: 6, devicePerHour: 20 } });
  const leafletId = await leafletWithPdf(app);
  const a = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { "x-test-scope": "device:k1" }, payload: { leafletId, copies: 4 } });
  assert.equal(a.statusCode, 201);
  const b = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { "x-test-scope": "device:k2" }, payload: { leafletId, copies: 3 } });
  assert.equal(b.statusCode, 429);
  assert.equal(b.json().error, "the printer has reached its hourly limit, try again later");
});

test("signed links verify until they expire and reject tampering", () => {
  const secret = "test-secret";
  const expires = Math.floor(Date.now() / 1000) + 600;
  const signature = signLeafletLink(secret, "abc", expires);
  assert.equal(verifyLeafletLink({ secret, leafletId: "abc", expires, signature }), true);
  assert.equal(verifyLeafletLink({ secret, leafletId: "abd", expires, signature }), false);
  assert.equal(verifyLeafletLink({ secret: "other", leafletId: "abc", expires, signature }), false);
  assert.equal(verifyLeafletLink({ secret, leafletId: "abc", expires, signature, now: expires + 1 }), false);
  assert.equal(verifyLeafletLink({ secret, leafletId: "abc", expires, signature: "00" }), false);
});
