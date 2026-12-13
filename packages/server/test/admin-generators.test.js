import { test } from "node:test";
import assert from "node:assert/strict";
import { makeTestApp } from "./helpers.js";

function adminApp() {
  return makeTestApp({ resolveAdmin: (r) => r.headers["x-admin"] === "yes" });
}

test("the generator routes answer 403 without an admin session", async () => {
  const { app } = await adminApp();
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/admin/generators" })).statusCode, 403);
  assert.equal((await app.inject({ method: "PUT", url: "/api/v1/admin/generators/church-year", payload: { enabled: true } })).statusCode, 403);
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/admin/generators/event-list/run" })).statusCode, 403);
  const denied = await app.inject({ method: "GET", url: "/api/v1/admin/generators" });
  assert.equal(denied.json().error, "admin sign-in required");
});

test("both generators are listed with their defaults, off, and no leaflet yet", async () => {
  const { app } = await adminApp();
  const res = await app.inject({ method: "GET", url: "/api/v1/admin/generators", headers: { "x-admin": "yes" } });
  assert.equal(res.statusCode, 200);
  const items = res.json().items;
  assert.deepEqual(items.map((g) => g.id), ["church-year", "event-list"]);
  for (const gen of items) {
    assert.equal(gen.enabled, false);
    assert.equal(gen.leafletId, null);
    assert.equal(gen.lastRunAt, null);
    assert.equal(gen.lastError, null);
  }
  assert.equal(items[0].config.mapping.gospel, "readings.gospel", "the church-year mapping default is shown");
  assert.equal(items[1].config.query.days, 14, "the event list default is 14 days");
  assert.equal(items[1].sourceConfigured, false, "no event list URL yet (placeholder)");
});

test("unknown generators are 404 and a bad body is 400, for the admin", async () => {
  const { app } = await adminApp();
  const h = { "x-admin": "yes" };
  assert.equal((await app.inject({ method: "PUT", url: "/api/v1/admin/generators/nope", headers: h, payload: { enabled: true } })).statusCode, 404);
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/admin/generators/nope/run", headers: h })).statusCode, 404);
  const notBool = await app.inject({ method: "PUT", url: "/api/v1/admin/generators/church-year", headers: h, payload: { enabled: "yes" } });
  assert.equal(notBool.statusCode, 400);
  const runDisabled = await app.inject({ method: "POST", url: "/api/v1/admin/generators/church-year/run", headers: h });
  assert.equal(runDisabled.statusCode, 409);
});

test("the admin page has the Generaattorit section, accessible and textContent-only", async () => {
  const { app } = await makeTestApp({ resolveAdmin: () => false });
  const html = (await app.inject({ method: "GET", url: "/admin" })).body;
  assert.match(html, /<h2 id="generators-heading">Generaattorit<\/h2>/);
  assert.match(html, /<div id="generators-error" class="status warn" role="status" aria-live="polite"><\/div>/);
  assert.match(html, /const GAPI = "\/api\/v1\/admin\/generators";/);
  assert.match(html, /configText\.value/);
  assert.match(html, /Aja nyt/);
  assert.match(html, /Asetukset \(JSON\)/);
  assert.ok(!/innerHTML/.test(html), "generator data is written with textContent only");
});
