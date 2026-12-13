import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../src/db.js";
import { HttpError } from "../src/errors.js";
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
  const { app } = await makeTestApp({ resolveScope: () => "phone:session1", resolveAdmin: (r) => r.headers["x-admin"] === "yes" });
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

  const allList = await app.inject({ method: "GET", url: "/api/v1/leaflets?includeInactive=true", headers: { "x-admin": "yes" } });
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

test("tags normalize, validate, persist, filter, and list via /api/v1/leaflets/tags", async () => {
  const { app } = await makeTestApp({ resolveAdmin: (r) => r.headers["x-admin"] === "yes" });

  // Omitting tags defaults to []
  const plain = await app.inject({
    method: "POST",
    url: "/api/v1/leaflets",
    payload: { title: "Plain" },
  });
  assert.equal(plain.statusCode, 201);
  assert.deepEqual(plain.json().tags, []);

  // Normalization: trim, drop empty, deduplicate case-insensitively preserving first casing
  const tagged = await app.inject({
    method: "POST",
    url: "/api/v1/leaflets",
    payload: {
      title: "Nuorten ilta",
      tags: ["  Nuoret ", "", "   ", "nuoret", "Keskuskirkko", "NUORET"],
    },
  });
  assert.equal(tagged.statusCode, 201);
  const taggedJson = tagged.json();
  assert.deepEqual(taggedJson.tags, ["Nuoret", "Keskuskirkko"]);

  // Inactive leaflet with its own tag
  await app.inject({
    method: "POST",
    url: "/api/v1/leaflets",
    payload: {
      title: "Tuleva tapahtuma",
      tags: ["Tuleva", "Nuoret"],
      enableOn: "2099-01-01",
    },
  });

  // Validation errors
  assert.equal(
    (await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "Bad1", tags: "not-array" } })).statusCode,
    400,
  );
  assert.equal(
    (await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "Bad2", tags: [123] } })).statusCode,
    400,
  );
  assert.equal(
    (await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "Bad3", tags: ["x".repeat(51)] } })).statusCode,
    400,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/v1/leaflets",
        payload: { title: "Bad4", tags: Array.from({ length: 21 }, (_, i) => `tag-${i}`) },
      })
    ).statusCode,
    400,
  );

  // Filter by ?tag= (case-insensitive)
  const byTag = await app.inject({ method: "GET", url: "/api/v1/leaflets?tag=nuoret" });
  assert.equal(byTag.statusCode, 200);
  assert.equal(byTag.json().items.length, 1);
  assert.equal(byTag.json().items[0].id, taggedJson.id);

  // Search by ?q= also matches tags
  const byQ = await app.inject({ method: "GET", url: "/api/v1/leaflets?q=keskus" });
  assert.equal(byQ.statusCode, 200);
  assert.equal(byQ.json().items.length, 1);
  assert.equal(byQ.json().items[0].id, taggedJson.id);

  // Tag listing endpoint (active only by default, sorted)
  const tagsActive = await app.inject({ method: "GET", url: "/api/v1/leaflets/tags" });
  assert.equal(tagsActive.statusCode, 200);
  assert.deepEqual(tagsActive.json().items, ["Keskuskirkko", "Nuoret"]);

  const tagsQ = await app.inject({ method: "GET", url: "/api/v1/leaflets/tags?q=nuo" });
  assert.deepEqual(tagsQ.json().items, ["Nuoret"]);

  const tagsAll = await app.inject({ method: "GET", url: "/api/v1/leaflets/tags?includeInactive=true", headers: { "x-admin": "yes" } });
  assert.deepEqual(tagsAll.json().items, ["Keskuskirkko", "Nuoret", "Tuleva"]);

  // PATCH without tags preserves existing tags
  const patchTitle = await app.inject({
    method: "PATCH",
    url: `/api/v1/leaflets/${taggedJson.id}`,
    payload: { title: "Nuorten ilta 2" },
  });
  assert.equal(patchTitle.statusCode, 200);
  assert.deepEqual(patchTitle.json().tags, ["Nuoret", "Keskuskirkko"]);

  // PATCH with tags replaces them
  const patchTags = await app.inject({
    method: "PATCH",
    url: `/api/v1/leaflets/${taggedJson.id}`,
    payload: { tags: ["  Perhe ", "perhe"] },
  });
  assert.equal(patchTags.statusCode, 200);
  assert.deepEqual(patchTags.json().tags, ["Perhe"]);

  // PATCH with null clears tags
  const clearTags = await app.inject({
    method: "PATCH",
    url: `/api/v1/leaflets/${taggedJson.id}`,
    payload: { tags: null },
  });
  assert.equal(clearTags.statusCode, 200);
  assert.deepEqual(clearTags.json().tags, []);
});

test("openDatabase safely migrates legacy leaflets table without tags column", () => {
  const dir = mkdtempSync(join(tmpdir(), "sipsi-db-migrate-"));
  const dbPath = join(dir, "legacy.sqlite");
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE leaflets (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      storage_key TEXT,
      size_bytes INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO leaflets (id, title, description, created_at, updated_at)
    VALUES ('legacy-1', 'Legacy', 'Desc', '2026-01-01T00:00:00', '2026-01-01T00:00:00');
  `);
  legacy.close();

  const migrated = openDatabase(dbPath);
  const row = migrated.prepare("SELECT tags FROM leaflets WHERE id = 'legacy-1'").get();
  assert.equal(row.tags, "[]");
  migrated.close();
});

test("inactive leaflets and tags need an admin session when no bearer verifier is set (403 otherwise)", async () => {
  const { app } = await makeTestApp({ resolveAdmin: (r) => r.headers["x-admin"] === "yes" });
  const created = await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "Piilo", tags: ["Nuoret"], isActive: false } });
  assert.equal(created.statusCode, 201);

  for (const url of ["/api/v1/leaflets?includeInactive=true", "/api/v1/leaflets/tags?includeInactive=true"]) {
    const anonymous = await app.inject({ method: "GET", url });
    assert.equal(anonymous.statusCode, 403, url);
    assert.equal(anonymous.json().error, "admin sign-in required");
    const admin = await app.inject({ method: "GET", url, headers: { "x-admin": "yes" } });
    assert.equal(admin.statusCode, 200, url);
  }
  // Active-only listings stay public.
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/leaflets" })).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/leaflets/tags" })).statusCode, 200);
});

test("without an admin resolver, inactive leaflets and tags are refused too", async () => {
  const { app } = await makeTestApp();
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/leaflets?includeInactive=true" })).statusCode, 403);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/leaflets/tags?includeInactive=true" })).statusCode, 403);
});

test("with a bearer verifier, includeInactive uses the bearer check as before", async () => {
  let calls = 0;
  const verifyBearer = async () => {
    calls += 1;
    throw new HttpError(401, "missing bearer token");
  };
  const { app } = await makeTestApp({ verifyBearer, resolveAdmin: () => true });
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/leaflets?includeInactive=true" })).statusCode, 401);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/leaflets/tags?includeInactive=true" })).statusCode, 401);
  assert.equal(calls, 2, "the verifier decides, even when the admin resolver would say yes");

  const open = await makeTestApp({ verifyBearer: async () => {} });
  assert.equal((await open.app.inject({ method: "GET", url: "/api/v1/leaflets?includeInactive=true" })).statusCode, 200);
});
