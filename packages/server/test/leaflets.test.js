import { test } from "node:test";
import assert from "node:assert/strict";
import { fakePdf, makeTestApp, multipartFile } from "./helpers.js";

test("create, list, get, update and delete a leaflet", async () => {
  const { app } = await makeTestApp();
  const created = await app.inject({
    method: "POST",
    url: "/api/v1/leaflets",
    payload: { title: "  Kesäjuhla  ", description: "Kutsu" },
  });
  assert.equal(created.statusCode, 201);
  const leaflet = created.json();
  assert.equal(leaflet.title, "Kesäjuhla");
  assert.equal(leaflet.hasPdf, false);
  assert.equal(leaflet.sizeBytes, null);

  const list = await app.inject({ method: "GET", url: "/api/v1/leaflets" });
  assert.equal(list.json().items.length, 1);

  const got = await app.inject({ method: "GET", url: `/api/v1/leaflets/${leaflet.id}` });
  assert.equal(got.json().id, leaflet.id);

  const patched = await app.inject({
    method: "PATCH",
    url: `/api/v1/leaflets/${leaflet.id}`,
    payload: { title: "Juhla" },
  });
  assert.equal(patched.json().title, "Juhla");
  assert.equal(patched.json().description, "Kutsu");

  const deleted = await app.inject({ method: "DELETE", url: `/api/v1/leaflets/${leaflet.id}` });
  assert.equal(deleted.statusCode, 204);
  const missing = await app.inject({ method: "GET", url: `/api/v1/leaflets/${leaflet.id}` });
  assert.equal(missing.statusCode, 404);
});

test("title is required and limited", async () => {
  const { app } = await makeTestApp();
  const empty = await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "  " } });
  assert.equal(empty.statusCode, 400);
  const tooLong = await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "x".repeat(201) } });
  assert.equal(tooLong.statusCode, 400);
  const wrongType = await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: 5 } });
  assert.equal(wrongType.statusCode, 400);
});

test("upload, download and replace a PDF; old file is removed", async () => {
  const { app } = await makeTestApp();
  const json = (await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "A5" } })).json();

  const first = multipartFile("file", fakePdf(300));
  const up1 = await app.inject({ method: "PUT", url: `/api/v1/leaflets/${json.id}/pdf`, ...first });
  assert.equal(up1.statusCode, 200);
  assert.equal(up1.json().hasPdf, true);
  assert.equal(up1.json().sizeBytes, 300);

  const down = await app.inject({ method: "GET", url: `/api/v1/leaflets/${json.id}/pdf` });
  assert.equal(down.statusCode, 200);
  assert.equal(down.headers["content-type"], "application/pdf");
  assert.equal(down.rawPayload.length, 300);

  const second = multipartFile("file", fakePdf(120));
  const up2 = await app.inject({ method: "PUT", url: `/api/v1/leaflets/${json.id}/pdf`, ...second });
  assert.equal(up2.json().sizeBytes, 120);
  const down2 = await app.inject({ method: "GET", url: `/api/v1/leaflets/${json.id}/pdf` });
  assert.equal(down2.rawPayload.length, 120);
});

test("upload rejects non-PDF content and wrong field name", async () => {
  const { app } = await makeTestApp();
  const { id } = (await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "B" } })).json();

  const notPdf = multipartFile("file", Buffer.from("hello world, not a pdf"));
  const r1 = await app.inject({ method: "PUT", url: `/api/v1/leaflets/${id}/pdf`, ...notPdf });
  assert.equal(r1.statusCode, 415);

  const wrongField = multipartFile("upload", fakePdf());
  const r2 = await app.inject({ method: "PUT", url: `/api/v1/leaflets/${id}/pdf`, ...wrongField });
  assert.equal(r2.statusCode, 400);
});

test("upload above the size limit answers 413", async () => {
  const { app } = await makeTestApp({ maxPdfBytes: 1000 });
  const { id } = (await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "C" } })).json();
  const big = multipartFile("file", fakePdf(5000));
  const r = await app.inject({ method: "PUT", url: `/api/v1/leaflets/${id}/pdf`, ...big });
  assert.equal(r.statusCode, 413);
});

test("download before any upload is 404; unknown leaflet is 404", async () => {
  const { app } = await makeTestApp();
  const { id } = (await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "D" } })).json();
  assert.equal((await app.inject({ method: "GET", url: `/api/v1/leaflets/${id}/pdf` })).statusCode, 404);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/leaflets/nope/pdf" })).statusCode, 404);
});

test("unknown routes answer JSON 404", async () => {
  const { app } = await makeTestApp();
  const r = await app.inject({ method: "GET", url: "/api/v1/nothing" });
  assert.equal(r.statusCode, 404);
  assert.deepEqual(r.json(), { error: "not found" });
});

test("leaflet sides defaults to one-sided and validates folded two-sided-short-edge", async () => {
  const { app } = await makeTestApp();
  const def = await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "Single" } });
  assert.equal(def.statusCode, 201);
  assert.equal(def.json().sides, "one-sided");

  const folded = await app.inject({
    method: "POST",
    url: "/api/v1/leaflets",
    payload: { title: "Folded", sides: "two-sided-short-edge" },
  });
  assert.equal(folded.statusCode, 201);
  assert.equal(folded.json().sides, "two-sided-short-edge");

  const bad = await app.inject({
    method: "POST",
    url: "/api/v1/leaflets",
    payload: { title: "Bad", sides: "booklet-magic" },
  });
  assert.equal(bad.statusCode, 400);
});

test("timed gate (enableOn / disableOn) hides inactive leaflets and blocks print jobs", async () => {
  const { app } = await makeTestApp({ resolveScope: () => "phone:session1" });
  const future = await app.inject({
    method: "POST",
    url: "/api/v1/leaflets",
    payload: { title: "Future", enableOn: "2099-01-01", disableOn: "2099-01-10" },
  });
  assert.equal(future.statusCode, 201);
  const futureLeaflet = future.json();
  assert.equal(futureLeaflet.enableOn, "2099-01-01");
  assert.equal(futureLeaflet.disableOn, "2099-01-10");
  assert.equal(futureLeaflet.isActive, false);

  await app.inject({ method: "PUT", url: `/api/v1/leaflets/${futureLeaflet.id}/pdf`, ...multipartFile("file", fakePdf()) });

  const defaultList = await app.inject({ method: "GET", url: "/api/v1/leaflets" });
  assert.equal(defaultList.json().items.length, 0);

  const allList = await app.inject({ method: "GET", url: "/api/v1/leaflets?includeInactive=true" });
  assert.equal(allList.json().items.length, 1);

  const blockedJob = await app.inject({
    method: "POST",
    url: "/api/v1/jobs",
    headers: { cookie: "sipsi_phone=session1" },
    payload: { leafletId: futureLeaflet.id },
  });
  assert.equal(blockedJob.statusCode, 400);

  const invalidWindow = await app.inject({
    method: "POST",
    url: "/api/v1/leaflets",
    payload: { title: "Backwards", enableOn: "2026-12-10", disableOn: "2026-12-01" },
  });
  assert.equal(invalidWindow.statusCode, 400);
});
