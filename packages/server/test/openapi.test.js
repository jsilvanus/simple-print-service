import { test } from "node:test";
import assert from "node:assert/strict";
import { makeTestApp } from "./helpers.js";

test("served OpenAPI document lists every leaflet route", async () => {
  const { app } = await makeTestApp();
  const res = await app.inject({ method: "GET", url: "/api/v1/openapi.json" });
  assert.equal(res.statusCode, 200);
  const doc = res.json();
  assert.equal(doc.openapi, "3.1.0");
  for (const path of ["/api/v1/leaflets", "/api/v1/leaflets/tags", "/api/v1/leaflets/{id}", "/api/v1/leaflets/{id}/pdf", "/api/v1/leaflets/{id}/thumbnail", "/api/v1/leaflets/{id}/pages/{page}/image", "/api/v1/health", "/api/v1/jobs", "/api/v1/jobs/{id}", "/api/v1/admin/devices", "/api/v1/admin/devices/{id}/revoke"]) {
    assert.ok(doc.paths[path], `missing ${path}`);
  }
});
