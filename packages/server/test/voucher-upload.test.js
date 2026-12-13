import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { makeTestApp, multipartFile } from "./helpers.js";

const SECRET = "voucher-upload-test-secret-0123456789";
const ADMIN = { "x-admin": "yes" };
const SCOPE = { "x-test-scope": "phone:a" };

/** A PDF whose page count is written in the bytes; the test renderer reads it back. */
function pdfOf(pages, padding = 200) {
  const head = Buffer.from(pages === null ? "%PDF-1.4\n" : `%PDF-1.4\n%PAGES=${pages}\n`, "latin1");
  return Buffer.concat([head, Buffer.alloc(padding, 0x20)]);
}

/** Stands in for poppler: the page count is the %PAGES marker, nothing renders. */
const pageRenderer = {
  async getPageCount(buffer) {
    const match = /%PAGES=(\d+)/.exec(buffer.toString("latin1"));
    return match ? Number(match[1]) : null;
  },
  async renderPagePng() {
    return null;
  },
};

async function appWith(options = {}) {
  return makeTestApp({
    resolveScope: (request) => request.headers["x-test-scope"] ?? null,
    resolveAdmin: (request) => request.headers["x-admin"] === "yes",
    voucherSecret: SECRET,
    phonePdfUpload: true,
    pdfRenderer: pageRenderer,
    limits: { phonePerHour: 1000, devicePerHour: 1000, globalPerHour: 1000 },
    ...options,
  });
}

async function redeemToken(app, sheets) {
  const voucher = await app.sipsi.vouchers.issue({ sheets });
  const res = await app.inject({ method: "POST", url: "/api/v1/vouchers/redeem", payload: { code: voucher.code, pin: voucher.pin } });
  assert.equal(res.statusCode, 200);
  return { voucher, token: res.json().token };
}

/** POST /api/v1/vouchers/print with a PDF as multipart field 'file'. */
function uploadPdf(app, data, { token, headers = SCOPE, query = "?copies=1&color=true", filename = "Oma verolomake.pdf" } = {}) {
  const part = multipartFile("file", data, filename);
  const all = { ...part.headers, ...headers };
  if (token) all["x-voucher-token"] = token;
  return app.inject({ method: "POST", url: `/api/v1/vouchers/print${query}`, payload: part.payload, headers: all });
}

async function counts(db) {
  const leaflets = (await db.query("SELECT COUNT(*)::int AS n FROM leaflets")).rows[0].n;
  const jobs = (await db.query("SELECT COUNT(*)::int AS n FROM print_jobs")).rows[0].n;
  return { leaflets, jobs };
}

/** Admin PDF upload for a leaflet (the multipart headers are merged with the admin header). */
function adminPdf(app, id) {
  const part = multipartFile("file", pdfOf(1));
  return app.inject({ method: "PUT", url: `/api/v1/admin/leaflets/${id}/pdf`, payload: part.payload, headers: { ...ADMIN, ...part.headers } });
}

/** Number of files under the storage root (PDFs and thumbnails). */
function storedFiles(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).length;
}

test("feature off: the print route answers 404 and the config says upload is off", async () => {
  const { app, dir } = await appWith({ phonePdfUpload: false });
  const { token } = await redeemToken(app, 10);
  const res = await uploadPdf(app, pdfOf(2), { token });
  assert.equal(res.statusCode, 404);
  assert.equal(storedFiles(dir), 0);
  const config = (await app.inject({ method: "GET", url: "/api/v1/vouchers/config" })).json();
  assert.deepEqual(config, { redeem: true, upload: false });
});

test("the config reports redeem and upload; redeem is off without the voucher secret", async () => {
  const on = await appWith();
  assert.deepEqual((await on.app.inject({ method: "GET", url: "/api/v1/vouchers/config" })).json(), { redeem: true, upload: true });
  const none = await appWith({ voucherSecret: null, phonePdfUpload: true });
  assert.deepEqual((await none.app.inject({ method: "GET", url: "/api/v1/vouchers/config" })).json(), { redeem: false, upload: false });
  const res = await uploadPdf(none.app, pdfOf(1), { token: "x" });
  assert.equal(res.statusCode, 404, "without the voucher secret upload is off too");
});

test("no phone session or device token is 401", async () => {
  const { app, db } = await appWith();
  const { token } = await redeemToken(app, 10);
  const res = await uploadPdf(app, pdfOf(2), { token, headers: {} });
  assert.equal(res.statusCode, 401);
  assert.deepEqual(await counts(db), { leaflets: 0, jobs: 0 });
});

test("no voucher token is 403, and an invalid token is 401", async () => {
  const { app, db } = await appWith();
  const none = await uploadPdf(app, pdfOf(2));
  assert.equal(none.statusCode, 403);
  const bad = await uploadPdf(app, pdfOf(2), { token: "not-a-token" });
  assert.equal(bad.statusCode, 401);
  assert.deepEqual(await counts(db), { leaflets: 0, jobs: 0 });
});

test("bytes that are not a PDF are refused with 400 and nothing is stored", async () => {
  const { app, db, dir } = await appWith();
  const { token, voucher } = await redeemToken(app, 10);
  const res = await uploadPdf(app, Buffer.from("PNG not a pdf at all"), { token });
  assert.equal(res.statusCode, 400);
  assert.equal(res.json().error, "file is not a PDF");
  assert.deepEqual(await counts(db), { leaflets: 0, jobs: 0 });
  assert.equal(storedFiles(dir), 0);
  assert.equal((await app.sipsi.vouchers.find(voucher.id)).sheetsUsed, 0);
});

test("a PDF over the voucher size limit is 413", async () => {
  const { app, db } = await appWith({ maxVoucherPdfBytes: 1000 });
  const { token } = await redeemToken(app, 10);
  const res = await uploadPdf(app, pdfOf(1, 2000), { token });
  assert.equal(res.statusCode, 413);
  assert.deepEqual(await counts(db), { leaflets: 0, jobs: 0 });
});

test("too many pages is 400 and nothing is stored; a PDF without a readable page count is 400 too", async () => {
  const { app, db, dir } = await appWith({ maxVoucherPdfPages: 3 });
  const { token, voucher } = await redeemToken(app, 50);
  const many = await uploadPdf(app, pdfOf(4), { token });
  assert.equal(many.statusCode, 400);
  assert.match(many.json().error, /at most 3 are allowed/);
  const unreadable = await uploadPdf(app, pdfOf(null), { token });
  assert.equal(unreadable.statusCode, 400);
  assert.deepEqual(await counts(db), { leaflets: 0, jobs: 0 });
  assert.equal(storedFiles(dir), 0);
  assert.equal((await app.sipsi.vouchers.find(voucher.id)).sheetsUsed, 0);
});

test("copies and colour are checked in the query string before anything is stored", async () => {
  const { app, db } = await appWith();
  const { token } = await redeemToken(app, 50);
  assert.equal((await uploadPdf(app, pdfOf(1), { token, query: "?copies=11" })).statusCode, 400);
  assert.equal((await uploadPdf(app, pdfOf(1), { token, query: "?copies=0" })).statusCode, 400);
  assert.equal((await uploadPdf(app, pdfOf(1), { token, query: "?color=maybe" })).statusCode, 400);
  assert.deepEqual(await counts(db), { leaflets: 0, jobs: 0 });
});

test("sheets over the voucher's quota are refused and nothing is stored", async () => {
  const { app, db, dir } = await appWith();
  const { token, voucher } = await redeemToken(app, 3);

  // Two pages, two copies: four sheets, the voucher has three.
  const res = await uploadPdf(app, pdfOf(2), { token, query: "?copies=2" });
  assert.equal(res.statusCode, 403);
  assert.deepEqual(await counts(db), { leaflets: 0, jobs: 0 });
  assert.equal(storedFiles(dir), 0, "the stored PDF and thumbnail are removed again");
  assert.equal((await app.sipsi.vouchers.find(voucher.id)).sheetsUsed, 0);

  // Even one page over the copies is refused before the file is stored: two copies, one sheet left.
  const { token: small } = await redeemToken(app, 1);
  const early = await uploadPdf(app, pdfOf(1), { token: small, query: "?copies=2" });
  assert.equal(early.statusCode, 403);
  assert.deepEqual(await counts(db), { leaflets: 0, jobs: 0 });
});

test("a success creates a hidden leaflet, a queued job and a use audit row, and keeps no filename", async () => {
  const { app, db, dir } = await appWith();
  const { token, voucher } = await redeemToken(app, 10);
  const res = await uploadPdf(app, pdfOf(3), { token, query: "?copies=2&color=false", filename: "Lapsen-nimi-ja-osoite.pdf" });
  assert.equal(res.statusCode, 201);
  const job = res.json();
  assert.equal(job.status, "QUEUED");
  assert.equal(job.copies, 2);
  assert.equal(job.color, false);
  assert.equal(job.sheets, 6, "three pages, two copies, one-sided");

  const leaflet = (await db.query("SELECT * FROM leaflets")).rows[0];
  assert.equal(leaflet.id, (await db.query("SELECT leaflet_id FROM print_jobs")).rows[0].leaflet_id);
  assert.equal(leaflet.is_active, 0, "hidden: inactive");
  assert.equal(leaflet.title, `Kuponki ${voucher.id.slice(0, 8)}`);
  assert.equal(leaflet.sides, "one-sided");
  assert.equal(JSON.parse(leaflet.tags).includes("voucher-upload"), true);
  assert.equal(leaflet.page_count, 3);
  assert.ok(leaflet.storage_key, "the PDF is stored");

  const row = (await db.query("SELECT * FROM print_jobs WHERE id = $1", [job.id])).rows[0];
  assert.equal(row.voucher_id, voucher.id);
  assert.equal(row.scope, "phone:a");

  const use = (await app.sipsi.vouchers.audit(voucher.id)).find((entry) => entry.event === "use");
  assert.equal(use.jobId, job.id);
  assert.equal(use.sheets, 6);
  assert.equal(use.deviceScope, "phone:a");
  assert.equal((await app.sipsi.vouchers.find(voucher.id)).sheetsLeft, 4);

  // The filename appears nowhere in the database or the stored files.
  const everything = JSON.stringify(await Promise.all(["leaflets", "print_jobs", "voucher_audit", "vouchers"].map((t) => db.query(`SELECT * FROM ${t}`))));
  assert.ok(!everything.includes("Lapsen"), "no filename in the database");
  assert.ok(!JSON.stringify(res.json()).includes("Lapsen"), "no filename in the response");
  assert.ok(storedFiles(dir) >= 1, "the PDF is in storage");
});

test("the uploaded PDF is never served by the public routes, and admin lists hide it unless asked", async () => {
  const { app } = await appWith();
  const { token } = await redeemToken(app, 10);
  const job = (await uploadPdf(app, pdfOf(1), { token })).json();
  const leafletId = (await app.inject({ method: "GET", url: `/api/v1/jobs/${job.id}`, headers: SCOPE })).json().leafletId;

  assert.equal((await app.inject({ method: "GET", url: `/api/v1/leaflets/${leafletId}/pdf` })).statusCode, 404);
  assert.equal((await app.inject({ method: "GET", url: `/api/v1/leaflets/${leafletId}` })).statusCode, 404);

  const hidden = (await app.inject({ method: "GET", url: "/api/v1/admin/leaflets", headers: ADMIN })).json().items;
  assert.equal(hidden.some((item) => item.id === leafletId), false, "admin list hides voucher uploads by default");
  const shown = (await app.inject({ method: "GET", url: "/api/v1/admin/leaflets?includeVoucherUploads=true", headers: ADMIN })).json().items;
  assert.equal(shown.some((item) => item.id === leafletId), true);
  const tags = (await app.inject({ method: "GET", url: "/api/v1/leaflets/tags?includeInactive=true", headers: ADMIN })).json().items;
  assert.equal(tags.includes("voucher-upload"), false);
});

test("the global hourly cap applies to uploads, and a refused upload stores nothing", async () => {
  const { app, db, dir } = await appWith({ limits: { phonePerHour: 1000, devicePerHour: 1000, globalPerHour: 7 } });
  const { token, voucher } = await redeemToken(app, 20);
  assert.equal((await uploadPdf(app, pdfOf(3), { token, query: "?copies=2" })).statusCode, 201, "6 of 7 sheets");
  const refused = await uploadPdf(app, pdfOf(3), { token, query: "?copies=2" });
  assert.equal(refused.statusCode, 429);
  assert.equal(refused.json().error, "the printer has reached its hourly limit, try again later");
  assert.deepEqual(await counts(db), { leaflets: 1, jobs: 1 }, "only the first upload is stored");
  assert.equal(storedFiles(dir) > 0, true);
  assert.equal((await app.sipsi.vouchers.find(voucher.id)).sheetsUsed, 6, "the refused upload spends nothing");
});

test("the purge removes old printed uploads, keeps the row that a job refers to, and leaves open jobs alone", async () => {
  const { app, db, dir } = await appWith();
  const { token } = await redeemToken(app, 30);
  const first = (await uploadPdf(app, pdfOf(1), { token })).json();
  const second = (await uploadPdf(app, pdfOf(1), { token })).json();
  await app.sipsi.jobs.setStatus(first.id, "DONE");
  const leafletOf = async (jobId) => (await db.query("SELECT leaflet_id FROM print_jobs WHERE id = $1", [jobId])).rows[0].leaflet_id;
  const doneLeaflet = await leafletOf(first.id);
  const openLeaflet = await leafletOf(second.id);

  // Both are two days old; the second job is still queued.
  await db.query("UPDATE leaflets SET created_at = '2020-01-01T00:00:00.000' WHERE id = ANY($1)", [[doneLeaflet, openLeaflet]]);
  const result = await app.sipsi.uploads.purge();
  assert.deepEqual(result, { deleted: 0, cleared: 1, kept: 1 });

  const row = (await db.query("SELECT * FROM leaflets WHERE id = $1", [doneLeaflet])).rows[0];
  assert.ok(row, "the row stays: print_jobs refers to it (foreign key)");
  assert.equal(row.storage_key, null);
  assert.equal(row.thumbnail_key, null);
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM print_jobs WHERE id = $1", [first.id])).rows[0].n, 1, "job history kept");
  assert.ok((await db.query("SELECT storage_key FROM leaflets WHERE id = $1", [openLeaflet])).rows[0].storage_key, "open job keeps its PDF");
  assert.equal(storedFiles(dir), 1, "only the PDF of the queued job is left");
});

test("the purge deletes an old upload that no job refers to, and never touches catalogue leaflets", async () => {
  const { app, db, dir } = await appWith();
  const { id: catalogueId } = (await app.inject({ method: "POST", url: "/api/v1/admin/leaflets", headers: ADMIN, payload: { title: "Joulu" } })).json();
  await adminPdf(app, catalogueId);
  await db.query("UPDATE leaflets SET created_at = '2020-01-01T00:00:00.000' WHERE id = $1", [catalogueId]);

  // An upload leaflet whose job was never made (as if the request had died midway).
  const { id: orphan } = (await app.inject({ method: "POST", url: "/api/v1/admin/leaflets", headers: ADMIN, payload: { title: "Kuponki 00000000", tags: ["voucher-upload"], isActive: false } })).json();
  await adminPdf(app, orphan);
  await db.query("UPDATE leaflets SET created_at = '2020-01-01T00:00:00.000' WHERE id = $1", [orphan]);

  const result = await app.sipsi.uploads.purge();
  assert.deepEqual(result, { deleted: 1, cleared: 0, kept: 0 });
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM leaflets WHERE id = $1", [orphan])).rows[0].n, 0);
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM leaflets WHERE id = $1", [catalogueId])).rows[0].n, 1);
  assert.equal(storedFiles(dir), 1, "the catalogue PDF stays; the orphan's files are gone");
});

test("a recent upload is not purged", async () => {
  const { app, db } = await appWith();
  const { token } = await redeemToken(app, 10);
  const job = (await uploadPdf(app, pdfOf(1), { token })).json();
  await app.sipsi.jobs.setStatus(job.id, "DONE");
  assert.deepEqual(await app.sipsi.uploads.purge(), { deleted: 0, cleared: 0, kept: 0 });
  assert.equal((await counts(db)).leaflets, 1);
});

test("the phone page has the upload section hidden, and only when upload is on", async () => {
  const pageFor = async (options) => {
    const { app } = await appWith(options);
    const { token } = (await app.inject({ method: "GET", url: "/api/v1/admin/sticker", headers: ADMIN })).json();
    const res = await app.inject({ method: "GET", url: `/p/${token}` });
    return res.body;
  };
  const on = await pageFor({});
  assert.match(on, /<section id="upload-section" class="panel" aria-labelledby="upload-heading" hidden>/, "hidden until a voucher is in use");
  assert.match(on, /<input id="upload-file" name="file" type="file" accept="application\/pdf" required>/);
  assert.match(on, /<label for="upload-file">PDF-tiedosto<\/label>/);
  assert.match(on, /<label for="upload-copies">Kappaleita \(enintään 10\)<\/label>/);
  assert.match(on, /<p id="upload-status" class="status" role="status" aria-live="polite">/);
  assert.match(on, /\/vouchers\/config/, "the script reads the config");
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(on), "textContent only");

  const off = await pageFor({ phonePdfUpload: false });
  assert.ok(!off.includes('id="upload-section"'), "no section when upload is off");
  assert.ok(off.includes('id="voucher-section"'), "the redeem section is still there");
});
