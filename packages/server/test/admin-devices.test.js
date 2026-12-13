import { test } from "node:test";
import assert from "node:assert/strict";
import { makeTestApp } from "./helpers.js";

/** An app that treats requests with the header x-admin: yes as admin. */
async function adminApp() {
  return makeTestApp({ resolveAdmin: (request) => request.headers["x-admin"] === "yes" });
}

test("device admin routes refuse callers who are not admin", async () => {
  const { app } = await adminApp();
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/admin/devices" })).statusCode, 403);
  const created = await app.inject({ method: "POST", url: "/api/v1/admin/devices", payload: { name: "kirkonpi" } });
  assert.equal(created.statusCode, 403);
  assert.equal((await app.sipsi.devices.list()).length, 0);
});

test("an admin creates a device; the token is shown once and only its hash is kept", async () => {
  const { app } = await adminApp();
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/admin/devices",
    headers: { "x-admin": "yes" },
    payload: { name: "kirkonpi" },
  });
  assert.equal(res.statusCode, 201);
  const { device, token } = res.json();
  assert.equal(device.name, "kirkonpi");
  assert.ok(token.length >= 32);

  const list = await app.inject({ method: "GET", url: "/api/v1/admin/devices", headers: { "x-admin": "yes" } });
  const text = list.body;
  assert.ok(!text.includes(token), "the token must not appear in later listings");
  assert.equal(list.json().items.length, 1);
  assert.equal((await app.sipsi.devices.verify(token)).id, device.id);
});

test("a device name must be 1 to 64 characters", async () => {
  const { app } = await adminApp();
  const empty = await app.inject({ method: "POST", url: "/api/v1/admin/devices", headers: { "x-admin": "yes" }, payload: { name: "  " } });
  assert.equal(empty.statusCode, 400);
  const long = await app.inject({ method: "POST", url: "/api/v1/admin/devices", headers: { "x-admin": "yes" }, payload: { name: "x".repeat(65) } });
  assert.equal(long.statusCode, 400);
});

test("revoking a device stops its token from verifying", async () => {
  const { app } = await adminApp();
  const created = await app.inject({ method: "POST", url: "/api/v1/admin/devices", headers: { "x-admin": "yes" }, payload: { name: "pi-zero" } });
  const { device, token } = created.json();
  const res = await app.inject({ method: "POST", url: `/api/v1/admin/devices/${device.id}/revoke`, headers: { "x-admin": "yes" } });
  assert.equal(res.statusCode, 200);
  assert.ok(res.json().revokedAt);
  assert.equal(await app.sipsi.devices.verify(token), null);
});

test("revoking an unknown device answers 404", async () => {
  const { app } = await adminApp();
  const res = await app.inject({ method: "POST", url: "/api/v1/admin/devices/nope/revoke", headers: { "x-admin": "yes" } });
  assert.equal(res.statusCode, 404);
});
