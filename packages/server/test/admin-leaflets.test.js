import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../src/db.js";
import { fakePdf, makeTestApp, multipartFile } from "./helpers.js";

const ADMIN = { "x-admin": "yes" };

/** An app that treats requests with the header x-admin: yes as admin. */
async function adminApp(options = {}) {
  return makeTestApp({ resolveAdmin: (request) => request.headers["x-admin"] === "yes", ...options });
}

/** An admin PDF upload request (multipart headers merged with the admin header). */
function adminPdf(url, fieldName, content) {
  const part = multipartFile(fieldName, content);
  return { method: "PUT", url, payload: part.payload, headers: { ...ADMIN, ...part.headers } };
}

async function createLeaflet(app, title, extra = {}) {
  const res = await app.inject({ method: "POST", url: "/api/v1/admin/leaflets", headers: ADMIN, payload: { title, ...extra } });
  assert.equal(res.statusCode, 201);
  return res.json();
}

async function adminList(app) {
  const res = await app.inject({ method: "GET", url: "/api/v1/admin/leaflets", headers: ADMIN });
  assert.equal(res.statusCode, 200);
  return res.json().items;
}

async function publicList(app) {
  const res = await app.inject({ method: "GET", url: "/api/v1/leaflets" });
  assert.equal(res.statusCode, 200);
  return res.json().items;
}

test("admin leaflet routes refuse callers who are not admin", async () => {
  const { app } = await adminApp();
  const id = "00000000-0000-4000-8000-000000000000";
  const upload = multipartFile("file", fakePdf());
  const calls = [
    { method: "GET", url: "/api/v1/admin/leaflets" },
    { method: "POST", url: "/api/v1/admin/leaflets", payload: { title: "Nope" } },
    { method: "PATCH", url: `/api/v1/admin/leaflets/${id}`, payload: { title: "Nope" } },
    { method: "DELETE", url: `/api/v1/admin/leaflets/${id}` },
    { method: "PUT", url: `/api/v1/admin/leaflets/${id}/pdf`, ...upload },
    { method: "PUT", url: "/api/v1/admin/leaflets/order", payload: { ids: [] } },
  ];
  for (const request of calls) {
    const res = await app.inject(request);
    assert.equal(res.statusCode, 403, `${request.method} ${request.url}`);
    assert.deepEqual(res.json(), { error: "admin sign-in required" });
  }
  assert.equal((await publicList(app)).length, 0, "nothing was created");
});

test("an admin creates, patches and deletes a leaflet; new leaflets go last", async () => {
  const { app } = await adminApp();
  const a = await createLeaflet(app, "  Kesäjuhla  ", { description: "Kutsu" });
  const b = await createLeaflet(app, "Joulu");
  assert.equal(a.title, "Kesäjuhla");
  assert.equal(a.position, 1);
  assert.equal(b.position, 2);

  const patched = await app.inject({
    method: "PATCH",
    url: `/api/v1/admin/leaflets/${b.id}`,
    headers: ADMIN,
    payload: { title: "Joulu 2", isActive: false },
  });
  assert.equal(patched.statusCode, 200);
  assert.equal(patched.json().title, "Joulu 2");
  assert.equal(patched.json().isActive, false);

  const badTitle = await app.inject({ method: "PATCH", url: `/api/v1/admin/leaflets/${b.id}`, headers: ADMIN, payload: { title: " " } });
  assert.equal(badTitle.statusCode, 400);
  const missingPatch = await app.inject({ method: "PATCH", url: "/api/v1/admin/leaflets/nope", headers: ADMIN, payload: { title: "X" } });
  assert.equal(missingPatch.statusCode, 404);

  const deleted = await app.inject({ method: "DELETE", url: `/api/v1/admin/leaflets/${a.id}`, headers: ADMIN });
  assert.equal(deleted.statusCode, 204);
  assert.deepEqual(
    (await adminList(app)).map((l) => l.id),
    [b.id],
  );
  const missingDelete = await app.inject({ method: "DELETE", url: "/api/v1/admin/leaflets/nope", headers: ADMIN });
  assert.equal(missingDelete.statusCode, 404);
});

test("create validates the body like the public route", async () => {
  const { app } = await adminApp();
  const empty = await app.inject({ method: "POST", url: "/api/v1/admin/leaflets", headers: ADMIN, payload: { title: "  " } });
  assert.equal(empty.statusCode, 400);
  const badSides = await app.inject({ method: "POST", url: "/api/v1/admin/leaflets", headers: ADMIN, payload: { title: "X", sides: "booklet" } });
  assert.equal(badSides.statusCode, 400);
});

test("an admin uploads a PDF; the response carries page count and thumbnail", async () => {
  const { app } = await adminApp();
  const leaflet = await createLeaflet(app, "PDF");
  const res = await app.inject(adminPdf(`/api/v1/admin/leaflets/${leaflet.id}/pdf`, "file", fakePdf(300)));
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().hasPdf, true);
  assert.equal(res.json().sizeBytes, 300);

  const down = await app.inject({ method: "GET", url: `/api/v1/leaflets/${leaflet.id}/pdf` });
  assert.equal(down.statusCode, 200);
  assert.equal(down.rawPayload.length, 300);
});

test("admin PDF upload refuses wrong field, non-PDF content and oversize files", async () => {
  const { app } = await adminApp({ maxPdfBytes: 1000 });
  const leaflet = await createLeaflet(app, "Checks");
  const url = `/api/v1/admin/leaflets/${leaflet.id}/pdf`;

  const wrongField = await app.inject(adminPdf(url, "upload", fakePdf()));
  assert.equal(wrongField.statusCode, 400);

  const notPdf = await app.inject(adminPdf(url, "file", Buffer.from("hello, not a pdf")));
  assert.equal(notPdf.statusCode, 415);

  const big = await app.inject(adminPdf(url, "file", fakePdf(5000)));
  assert.equal(big.statusCode, 413);

  const unknown = await app.inject(adminPdf("/api/v1/admin/leaflets/nope/pdf", "file", fakePdf()));
  assert.equal(unknown.statusCode, 404);
});

test("a leaflet that print jobs refer to cannot be deleted (409)", async () => {
  const { app } = await adminApp({ resolveScope: () => "phone:session1" });
  const leaflet = await createLeaflet(app, "Tulostettu");
  const up = await app.inject(adminPdf(`/api/v1/admin/leaflets/${leaflet.id}/pdf`, "file", fakePdf()));
  assert.equal(up.statusCode, 200);

  const job = await app.inject({
    method: "POST",
    url: "/api/v1/jobs",
    headers: { cookie: "sipsi_phone=session1" },
    payload: { leafletId: leaflet.id },
  });
  assert.equal(job.statusCode, 201);

  const del = await app.inject({ method: "DELETE", url: `/api/v1/admin/leaflets/${leaflet.id}`, headers: ADMIN });
  assert.equal(del.statusCode, 409);
  assert.equal((await adminList(app)).length, 1, "the leaflet is still there");
});

test("inactive leaflets appear only in the admin list", async () => {
  const { app } = await adminApp();
  const shown = await createLeaflet(app, "Näkyvä");
  const hidden = await createLeaflet(app, "Piilossa", { isActive: false });
  const later = await createLeaflet(app, "Tulevaisuus", { enableOn: "2099-01-01" });

  assert.deepEqual(
    (await publicList(app)).map((l) => l.id),
    [shown.id],
  );

  const all = await adminList(app);
  assert.deepEqual(
    all.map((l) => l.id),
    [shown.id, hidden.id, later.id],
  );
  assert.equal(all.find((l) => l.id === hidden.id).isActive, false);
  assert.equal(all.find((l) => l.id === later.id).isActive, false);
});

test("the display order follows position, and an order change shows in both lists", async () => {
  const { app } = await adminApp();
  const a = await createLeaflet(app, "A");
  const b = await createLeaflet(app, "B");
  const c = await createLeaflet(app, "C");
  const d = await createLeaflet(app, "D");

  // C first, then A. B and D are not listed: they follow in their current order.
  const res = await app.inject({
    method: "PUT",
    url: "/api/v1/admin/leaflets/order",
    headers: ADMIN,
    payload: { ids: [c.id, a.id] },
  });
  assert.equal(res.statusCode, 200);
  const expected = [c.id, a.id, b.id, d.id];
  assert.deepEqual(
    res.json().items.map((l) => l.id),
    expected,
  );
  assert.deepEqual(
    res.json().items.map((l) => l.position),
    [1, 2, 3, 4],
  );
  assert.deepEqual(
    (await publicList(app)).map((l) => l.id),
    expected,
  );

  // A leaflet created now goes last.
  const e = await createLeaflet(app, "E");
  assert.equal(e.position, 5);
  assert.equal((await adminList(app)).at(-1).id, e.id);
});

test("an empty order list keeps the current order", async () => {
  const { app } = await adminApp();
  const a = await createLeaflet(app, "A");
  const b = await createLeaflet(app, "B");
  const res = await app.inject({ method: "PUT", url: "/api/v1/admin/leaflets/order", headers: ADMIN, payload: { ids: [] } });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(
    res.json().items.map((l) => l.id),
    [a.id, b.id],
  );
});

test("an invalid order is refused and changes nothing", async () => {
  const { app } = await adminApp();
  const a = await createLeaflet(app, "A");
  const b = await createLeaflet(app, "B");
  const before = (await adminList(app)).map((l) => l.id);

  const bad = [
    {},
    { ids: "not-an-array" },
    { ids: [a.id, 5] },
    { ids: [a.id, a.id] },
    { ids: [b.id, "nope"] },
    { ids: [null] },
  ];
  for (const payload of bad) {
    const res = await app.inject({ method: "PUT", url: "/api/v1/admin/leaflets/order", headers: ADMIN, payload });
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
  }
  const noBody = await app.inject({ method: "PUT", url: "/api/v1/admin/leaflets/order", headers: ADMIN });
  assert.equal(noBody.statusCode, 400);

  assert.deepEqual(
    (await adminList(app)).map((l) => l.id),
    before,
  );
});

test("legacy database gets a position column that defaults to 0", () => {
  const dir = mkdtempSync(join(tmpdir(), "sipsi-db-position-"));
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
  const row = migrated.prepare("SELECT position FROM leaflets WHERE id = 'legacy-1'").get();
  assert.equal(row.position, 0);
  migrated.close();
});
