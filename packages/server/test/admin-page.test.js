import { test } from "node:test";
import assert from "node:assert/strict";
import { makeTestApp } from "./helpers.js";

test("the admin page is served and holds no data", async () => {
  const { app } = await makeTestApp({ resolveAdmin: () => false });
  const res = await app.inject({ method: "GET", url: "/admin" });
  assert.equal(res.statusCode, 200);
  assert.match(res.headers["content-type"], /text\/html/);
  assert.match(res.body, /<title>SiPSi hallinta<\/title>/);
  assert.ok(!res.body.includes("sha256"), "no hashes in the page");
  assert.ok(!/innerHTML/.test(res.body), "names are written with textContent only");
});

test("the page's data calls are still refused without an admin session", async () => {
  const { app } = await makeTestApp({ resolveAdmin: () => false });
  const res = await app.inject({ method: "GET", url: "/api/v1/admin/devices" });
  assert.equal(res.statusCode, 403);
});
