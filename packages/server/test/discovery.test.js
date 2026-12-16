import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSipsiDiscoveryPayload, startDiscoveryRegistration } from "../src/discovery.js";
import { makeTestApp } from "./helpers.js";

test("buildSipsiDiscoveryPayload builds print service with pdf_standard A4 export target", () => {
  const payload = buildSipsiDiscoveryPayload({
    publicUrl: "https://kehitys.riihimaenseurakunta.fi/sipsi/",
    clientId: "sipsi",
  });
  assert.equal(payload.id, "sipsi");
  assert.equal(payload.type, "print");
  assert.equal(payload.endpoint_url, "https://kehitys.riihimaenseurakunta.fi/sipsi");
  assert.equal(payload.ui_url, "https://kehitys.riihimaenseurakunta.fi/sipsi/admin");
  assert.equal(payload.openapi_url, "https://kehitys.riihimaenseurakunta.fi/sipsi/api/v1/openapi.json");
  assert.deepEqual(payload.endpoints, {
    health: "https://kehitys.riihimaenseurakunta.fi/sipsi/api/v1/health",
    admin: "https://kehitys.riihimaenseurakunta.fi/sipsi/admin",
    api: "https://kehitys.riihimaenseurakunta.fi/sipsi/api/v1",
  });
  assert.deepEqual(payload.capabilities, ["print_leaflet", "media_library", "export_target"]);
  assert.deepEqual(payload.metadata.media_library, {
    list_endpoint: "/api/v1/leaflets?includeInactive=true",
    thumbnail_endpoint: "/api/v1/leaflets/{id}/thumbnail",
    page_image_endpoint: "/api/v1/leaflets/{id}/pages/{page}/image",
    supports_overwrite: true,
  });
  assert.equal(payload.metadata.organization, "Riihimäen seurakunta");
  assert.equal(payload.metadata.export_targets.length, 1);
  assert.deepEqual(payload.metadata.export_targets[0], {
    id: "sipsi-leaflets",
    name: "Sipsi - Esitteiden itsetulostus (Riihimäen seurakunta)",
    description: "Esitteiden itsetulostus",
    category: "print",
    formats: ["pdf_standard"],
    document_size: "a4",
    multi_page: false,
    ingest: {
      path: "/api/v1/leaflets",
      method: "POST",
      content_type: "application/json",
    },
  });
});

test("startDiscoveryRegistration registers with Tunnus and deregisters on stop", async () => {
  const calls = [];
  const controller = startDiscoveryRegistration({
    tunnusUrl: "https://tunnus.example",
    clientId: "sipsi",
    clientSecret: "secret",
    publicUrl: "https://sipsi.example",
    heartbeatIntervalMs: 0,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), method: init.method, headers: init.headers });
      return { ok: true, status: 200, json: async () => ({}) };
    },
  });

  await controller.ready;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "PUT");
  assert.equal(calls[0].url, "https://tunnus.example/api/v1/discovery/services/sipsi");
  assert.match(calls[0].headers.Authorization, /^Basic /);

  await controller.stop();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].method, "DELETE");
});

test("CORS preflight and headers are present on /api/v1/leaflets for Canva", async () => {
  const { app } = await makeTestApp();
  const res = await app.inject({
    method: "OPTIONS",
    url: "/api/v1/leaflets",
  });
  assert.equal(res.statusCode, 204);
  assert.equal(res.headers["access-control-allow-origin"], "*");
  assert.match(res.headers["access-control-allow-methods"], /PUT/);
});
