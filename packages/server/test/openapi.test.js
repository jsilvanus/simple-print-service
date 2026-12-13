import { test } from "node:test";
import assert from "node:assert/strict";
import { makeTestApp } from "./helpers.js";

test("served OpenAPI document lists every leaflet route", async () => {
  const { app } = await makeTestApp();
  const res = await app.inject({ method: "GET", url: "/api/v1/openapi.json" });
  assert.equal(res.statusCode, 200);
  const doc = res.json();
  assert.equal(doc.openapi, "3.1.0");
  for (const path of ["/api/v1/leaflets", "/api/v1/leaflets/tags", "/api/v1/leaflets/{id}", "/api/v1/leaflets/{id}/pdf", "/api/v1/leaflets/{id}/thumbnail", "/api/v1/leaflets/{id}/pages/{page}/image", "/api/v1/health", "/api/v1/jobs", "/api/v1/jobs/{id}", "/api/v1/admin/devices", "/api/v1/admin/devices/{id}/revoke", "/api/v1/admin/leaflets", "/api/v1/admin/leaflets/order", "/api/v1/admin/leaflets/{id}", "/api/v1/admin/leaflets/{id}/pdf", "/api/v1/admin/jobs", "/api/v1/admin/jobs/{id}/cancel", "/api/v1/admin/supplies", "/api/v1/vouchers/redeem", "/api/v1/admin/vouchers", "/api/v1/admin/vouchers/{id}/revoke", "/api/v1/admin/vouchers/audit", "/api/v1/admin/sticker", "/api/v1/admin/sticker/rotate", "/api/v1/admin/limits", "/api/v1/phone/leaflets/{id}/download-link", "/api/v1/admin/generators", "/api/v1/admin/generators/{id}", "/api/v1/admin/generators/{id}/run"]) {
    assert.ok(doc.paths[path], `missing ${path}`);
  }
  assert.ok(doc.components.schemas.Leaflet.properties.position, "Leaflet documents position");
  assert.ok(doc.components.schemas.AdminJobList, "admin job list is documented");
  assert.ok(doc.components.schemas.SupplyDevice.properties.low, "supplies document low markers");
  assert.ok(!doc.components.schemas.Job.properties.scope, "the public job schema has no scope");
  assert.ok(doc.components.schemas.Voucher.properties.pin === undefined, "the voucher schema never has a PIN");
  assert.ok(doc.components.schemas.VoucherIssued.required.includes("pin"), "the PIN is documented on issue only");
  assert.ok(doc.components.schemas.Sticker.required.includes("url"), "the sticker schema documents the URL");
  assert.ok(doc.components.schemas.LimitsInput.additionalProperties === false, "unknown limit names are refused in the schema");
  assert.ok(doc.components.schemas.Leaflet.properties.generatedKind, "generated leaflets are flagged in the schema");
  assert.ok(doc.paths["/api/v1/jobs"].post.parameters.some((p) => p.name === "X-Voucher-Token"), "job create documents the voucher header");
});
