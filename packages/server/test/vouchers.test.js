import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, scryptSync } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../src/db.js";
import { ATTEMPT_LIMIT, ATTEMPT_WINDOW_MS, CODE_ALPHABET, createVoucherStore } from "../src/vouchers.js";
import { signLeafletLink, signVoucherToken, verifyVoucherToken } from "../src/signing.js";
import { fakePdf, makeTestApp, multipartFile } from "./helpers.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const START = Date.parse("2026-06-01T10:00:00.000Z");
const GENERIC = "code or PIN is not valid";

/** A store on an in-memory database with a clock the test moves by hand. */
function makeStore() {
  const db = openDatabase(":memory:");
  const clock = { t: START };
  const store = createVoucherStore({ db, now: () => clock.t });
  return { db, store, clock };
}

/** A PIN that is certainly wrong for the voucher. */
const wrongPin = (pin) => (pin === "000000" ? "000001" : "000000");

/** Asserts a refusal with the generic 401 (the same text for every reason). */
function assertGeneric401(fn) {
  assert.throws(fn, (error) => error.status === 401 && error.message === GENERIC);
}

test("issue returns a code from the unambiguous alphabet and a 6-digit PIN, with defaults", () => {
  const { store } = makeStore();
  const voucher = store.issue({ purpose: "  Vierailija  " });
  assert.match(voucher.code, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/);
  assert.match(voucher.pin, /^\d{6}$/);
  assert.equal(voucher.sheetsTotal, 50, "default sheets");
  assert.equal(voucher.purpose, "Vierailija", "purpose is trimmed");
  assert.equal(Date.parse(`${voucher.expiresAt}Z`) - START, 30 * DAY_MS, "default expiry is 30 days");

  for (const ch of "0O1IL") assert.ok(!CODE_ALPHABET.includes(ch), `alphabet has no ${ch}`);
  const codes = new Set(Array.from({ length: 20 }, () => store.issue({ sheets: 1 }).code));
  assert.equal(codes.size, 20, "codes are distinct");
});

test("the PIN is stored only as a salted scrypt hash", () => {
  const { store, db } = makeStore();
  const voucher = store.issue({ sheets: 4 });
  const row = db.prepare("SELECT * FROM vouchers WHERE id = ?").get(voucher.id);
  assert.notEqual(row.pin_hash, voucher.pin);
  assert.ok(!Object.values(row).includes(voucher.pin), "no column holds the PIN itself");
  assert.equal(row.pin_salt.length, 32, "16 random bytes");
  const expected = scryptSync(voucher.pin, Buffer.from(row.pin_salt, "hex"), 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  assert.equal(row.pin_hash, expected.toString("hex"));
});

test("the list never shows the PIN or its hash, and shows used, left and state", () => {
  const { store } = makeStore();
  const voucher = store.issue({ sheets: 5 });
  store.consume(voucher.id, 2, "job-1");
  const [item] = store.list();
  assert.equal(item.code, voucher.code);
  assert.equal(item.sheetsTotal, 5);
  assert.equal(item.sheetsUsed, 2);
  assert.equal(item.sheetsLeft, 3);
  assert.equal(item.state, "active");
  assert.ok(!("pin" in item) && !("pinHash" in item) && !("pin_hash" in item));
});

test("a correct code and PIN redeem; codes are typed by people, so case and hyphens do not matter", () => {
  const { store } = makeStore();
  const voucher = store.issue({ sheets: 7 });
  const typed = `${voucher.code.slice(0, 4).toLowerCase()}-${voucher.code.slice(4)} `;
  const result = store.redeem(typed, voucher.pin);
  assert.deepEqual(result, { id: voucher.id, sheetsLeft: 7, expiresAt: result.expiresAt });
  assert.match(result.expiresAt, /^\d{4}-\d{2}-\d{2}T/);
});

test("every refusal gives the same generic 401, and the reason is only in the audit log", () => {
  const { store, clock } = makeStore();

  // Unknown code.
  assertGeneric401(() => store.redeem("ZZZZZZZZ", "123456"));

  // Wrong PIN.
  const wrong = store.issue({ sheets: 5 });
  assertGeneric401(() => store.redeem(wrong.code, wrongPin(wrong.pin)));

  // Revoked.
  const revoked = store.issue({ sheets: 5 });
  store.revoke(revoked.id);
  assertGeneric401(() => store.redeem(revoked.code, revoked.pin));

  // Expired.
  const expiring = store.issue({ sheets: 5, expiresInDays: 1 });
  clock.t += DAY_MS + 1;
  assertGeneric401(() => store.redeem(expiring.code, expiring.pin));
  clock.t = START;

  // Used up.
  const spent = store.issue({ sheets: 1 });
  store.consume(spent.id, 1, "job-spent");
  assertGeneric401(() => store.redeem(spent.code, spent.pin));

  const reasons = store.audit(null).filter((e) => e.event === "reject").map((e) => e.reason);
  for (const reason of ["unknown-code", "wrong-pin", "revoked", "expired", "used-up"]) {
    assert.ok(reasons.includes(reason), `audit records ${reason}`);
  }
  const unknown = store.audit(null).find((e) => e.reason === "unknown-code");
  assert.equal(unknown.voucherId, null, "an unknown code has no voucher id");
});

test("five failures per code in 15 minutes lock the code, even for the right PIN", () => {
  const { store, clock } = makeStore();
  const voucher = store.issue({ sheets: 5 });
  for (let i = 0; i < ATTEMPT_LIMIT; i += 1) {
    assertGeneric401(() => store.redeem(voucher.code, wrongPin(voucher.pin)));
  }
  assert.throws(() => store.redeem(voucher.code, voucher.pin), (e) => e.status === 429);
  assert.throws(() => store.redeem(voucher.code, wrongPin(voucher.pin)), (e) => e.status === 429);

  // Attempts during the lock are not counted, so the lock does not move: it ends 15 minutes after the first failure.
  clock.t += ATTEMPT_WINDOW_MS - 1;
  assert.throws(() => store.redeem(voucher.code, voucher.pin), (e) => e.status === 429);
  clock.t += 1;
  assert.equal(store.redeem(voucher.code, voucher.pin).sheetsLeft, 5);

  const locked = store.audit(voucher.id).filter((e) => e.reason === "locked");
  assert.ok(locked.length >= 2, "locked attempts are audited");
});

test("a successful redeem clears the failures, and other codes are not affected", () => {
  const { store } = makeStore();
  const voucher = store.issue({ sheets: 5 });
  const other = store.issue({ sheets: 5 });
  for (let i = 0; i < ATTEMPT_LIMIT - 1; i += 1) {
    assertGeneric401(() => store.redeem(voucher.code, wrongPin(voucher.pin)));
  }
  store.redeem(voucher.code, voucher.pin);
  for (let i = 0; i < ATTEMPT_LIMIT - 1; i += 1) {
    assertGeneric401(() => store.redeem(voucher.code, wrongPin(voucher.pin)));
  }
  assert.equal(store.redeem(voucher.code, voucher.pin).sheetsLeft, 5, "four failures after a success do not lock");
  for (let i = 0; i < ATTEMPT_LIMIT; i += 1) {
    assertGeneric401(() => store.redeem(other.code, wrongPin(other.pin)));
  }
  assert.throws(() => store.redeem(other.code, other.pin), (e) => e.status === 429);
  assert.equal(store.redeem(voucher.code, voucher.pin).sheetsLeft, 5, "the first code still works");
});

test("consumption is atomic: sheets never go above the total, and a refused spend changes nothing", () => {
  const { store, db } = makeStore();
  const voucher = store.issue({ sheets: 3 });
  assert.deepEqual(store.consume(voucher.id, 2, "job-1"), { sheetsLeft: 1 });
  assert.throws(() => store.consume(voucher.id, 2, "job-2"), (e) => e.status === 403, "2 more do not fit in 1 left");
  assert.equal(store.find(voucher.id).sheetsUsed, 2, "the refused spend left the count alone");
  assert.deepEqual(store.consume(voucher.id, 1, "job-3"), { sheetsLeft: 0 });
  assert.throws(() => store.consume(voucher.id, 1, "job-4"), (e) => e.status === 403);
  assert.equal(db.prepare("SELECT sheets_used FROM vouchers WHERE id = ?").get(voucher.id).sheets_used, 3);
  assert.equal(store.find(voucher.id).state, "used");
});

test("a voucher expires; an expired voucher cannot be spent either", () => {
  const { store, clock } = makeStore();
  const voucher = store.issue({ sheets: 5, expiresInDays: 2 });
  assert.equal(store.redeem(voucher.code, voucher.pin).sheetsLeft, 5);
  clock.t += 2 * DAY_MS;
  assert.equal(store.find(voucher.id).state, "expired");
  assert.throws(() => store.consume(voucher.id, 1, "job-late"), (e) => e.status === 403);
});

test("revoking stops redeem and spending, writes one audit entry, and an unknown id is 404", () => {
  const { store } = makeStore();
  const voucher = store.issue({ sheets: 5 });
  assert.equal(store.revoke(voucher.id).state, "revoked");
  assert.equal(store.revoke(voucher.id).state, "revoked", "revoking twice is harmless");
  assert.equal(store.audit(voucher.id).filter((e) => e.event === "revoke").length, 1);
  assertGeneric401(() => store.redeem(voucher.code, voucher.pin));
  assert.throws(() => store.consume(voucher.id, 1, "job-x"), (e) => e.status === 403);
  assert.throws(() => store.revoke(randomUUID()), (e) => e.status === 404);
});

test("the audit log records issue, redeem, use and revoke with device, sheets and job, newest first", () => {
  const { store, clock } = makeStore();
  const voucher = store.issue({ sheets: 9 });
  clock.t += 1000;
  store.redeem(voucher.code, voucher.pin, { deviceScope: "phone:session-1" });
  clock.t += 1000;
  store.consume(voucher.id, 2, "job-42", "phone:session-1");
  clock.t += 1000;
  store.revoke(voucher.id);

  const entries = store.audit(voucher.id);
  assert.deepEqual(entries.map((e) => e.event), ["revoke", "use", "redeem", "issue"]);
  const use = entries[1];
  assert.equal(use.jobId, "job-42");
  assert.equal(use.sheets, 2);
  assert.equal(use.deviceScope, "phone:session-1");
  assert.equal(use.voucherId, voucher.id);
  assert.equal(entries[3].sheets, 9);
  assert.equal(store.audit(randomUUID()).length, 0);
});

test("the audit log has no voucher code or PIN", () => {
  const { store } = makeStore();
  const voucher = store.issue({ sheets: 9 });
  assertGeneric401(() => store.redeem(voucher.code, wrongPin(voucher.pin)));
  const text = JSON.stringify(store.audit(null));
  assert.ok(!text.includes(voucher.code));
  assert.ok(!text.includes(voucher.pin));
});

test("voucher tokens verify only with their own key, the right id and before expiry", () => {
  const secret = "voucher-test-secret";
  const id = randomUUID();
  const now = Math.floor(START / 1000);
  const expires = now + 600;
  const token = signVoucherToken(secret, id, expires);

  assert.deepEqual(verifyVoucherToken({ secret, token, now }), { voucherId: id, expires });
  assert.equal(verifyVoucherToken({ secret: "other", token, now }), null, "wrong key");
  assert.equal(verifyVoucherToken({ secret, token, now: expires + 1 }), null, "expired");
  assert.equal(verifyVoucherToken({ secret, token: `${id}.${expires + 100}.${token.split(".")[2]}`, now }), null, "changed expiry");
  assert.equal(verifyVoucherToken({ secret, token: `${randomUUID()}.${expires}.${token.split(".")[2]}`, now }), null, "changed id");
  // A leaflet link signature over the same parts must not pass as a voucher token.
  const linkSig = signLeafletLink(secret, id, expires);
  assert.equal(verifyVoucherToken({ secret, token: `${id}.${expires}.${linkSig}`, now }), null, "domain separation");
  for (const junk of ["", "abc", "a.b.c", undefined, 42, `${id}.${expires}`]) {
    assert.equal(verifyVoucherToken({ secret, token: junk, now }), null, `junk ${String(junk)}`);
  }
});

test("opening an old database adds print_jobs.voucher_id and keeps old jobs", () => {
  const dir = mkdtempSync(join(tmpdir(), "sipsi-vouchers-"));
  const file = join(dir, "old.sqlite");
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE print_jobs (
    id TEXT PRIMARY KEY, leaflet_id TEXT NOT NULL, scope TEXT NOT NULL, copies INTEGER NOT NULL,
    color INTEGER NOT NULL, sheets INTEGER NOT NULL, status TEXT NOT NULL, error TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    INSERT INTO print_jobs VALUES ('old-job', 'x', 'phone:a', 1, 1, 1, 'DONE', NULL, '2026-01-01T10:00:00.000', '2026-01-01T10:00:00.000');`);
  old.close();

  const db = openDatabase(file);
  const cols = db.prepare("PRAGMA table_info(print_jobs)").all().map((c) => c.name);
  assert.ok(cols.includes("voucher_id"));
  assert.equal(db.prepare("SELECT voucher_id FROM print_jobs WHERE id = 'old-job'").get().voucher_id, null);
  const again = openDatabase(file);
  assert.equal(again.prepare("SELECT COUNT(*) AS n FROM print_jobs").get().n, 1, "reopening is safe");
});

/** Voucher-enabled app for the HTTP tests. x-test-scope stands in for a phone session; x-admin for an admin. */
const resolveScope = (request) => request.headers["x-test-scope"] ?? null;
const resolveAdmin = (request) => request.headers["x-admin"] === "yes";
const ADMIN = { "x-admin": "yes" };
const SECRET = "voucher-http-secret";

async function voucherApp(options = {}) {
  return makeTestApp({ resolveScope, resolveAdmin, voucherSecret: SECRET, limits: { phonePerHour: 1000, devicePerHour: 1000, globalPerHour: 1000 }, ...options });
}

async function leafletWithPdf(app) {
  const { id } = (await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "Vierailu" } })).json();
  await app.inject({ method: "PUT", url: `/api/v1/leaflets/${id}/pdf`, ...multipartFile("file", fakePdf(100)) });
  return id;
}

async function redeemHttp(app, code, pin) {
  return app.inject({ method: "POST", url: "/api/v1/vouchers/redeem", payload: { code, pin } });
}

test("redeem is 404 when the voucher feature is off (no secret)", async () => {
  const { app } = await makeTestApp({ resolveAdmin, voucherSecret: null });
  const voucher = app.sipsi.vouchers.issue({ sheets: 5 });
  const res = await redeemHttp(app, voucher.code, voucher.pin);
  assert.equal(res.statusCode, 404);
});

test("redeem returns a short-lived token; a wrong PIN is the generic 401; bad bodies are 400", async () => {
  const { app } = await voucherApp();
  const voucher = app.sipsi.vouchers.issue({ sheets: 5 });

  const ok = await redeemHttp(app, voucher.code, voucher.pin);
  assert.equal(ok.statusCode, 200);
  const body = ok.json();
  assert.equal(body.sheetsLeft, 5);
  assert.equal(verifyVoucherToken({ secret: SECRET, token: body.token }).voucherId, voucher.id);
  const minutes = (Date.parse(body.expiresAt) - Date.now()) / 60000;
  assert.ok(minutes > 13 && minutes <= 15, "token lasts about 15 minutes");

  const bad = await redeemHttp(app, voucher.code, wrongPin(voucher.pin));
  assert.equal(bad.statusCode, 401);
  assert.equal(bad.json().error, GENERIC);

  const missing = await app.inject({ method: "POST", url: "/api/v1/vouchers/redeem", payload: { code: voucher.code } });
  assert.equal(missing.statusCode, 400);
});

test("five wrong attempts over HTTP give 429 for that code", async () => {
  const { app } = await voucherApp();
  const voucher = app.sipsi.vouchers.issue({ sheets: 5 });
  for (let i = 0; i < ATTEMPT_LIMIT; i += 1) {
    assert.equal((await redeemHttp(app, voucher.code, wrongPin(voucher.pin))).statusCode, 401);
  }
  assert.equal((await redeemHttp(app, voucher.code, voucher.pin)).statusCode, 429);
});

test("a job under a voucher token uses the voucher's sheets, not the phone limit, and is audited", async () => {
  const { app } = await voucherApp({ limits: { phonePerHour: 1, devicePerHour: 1, globalPerHour: 1000 } });
  const leafletId = await leafletWithPdf(app);
  const voucher = app.sipsi.vouchers.issue({ sheets: 5 });
  const { token } = (await redeemHttp(app, voucher.code, voucher.pin)).json();

  // Without the token the phone limit (1 sheet per hour) refuses two copies.
  const plain = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { "x-test-scope": "phone:a" }, payload: { leafletId, copies: 2 } });
  assert.equal(plain.statusCode, 429);

  const paid = await app.inject({
    method: "POST",
    url: "/api/v1/jobs",
    headers: { "x-test-scope": "phone:a", "x-voucher-token": token },
    payload: { leafletId, copies: 2 },
  });
  assert.equal(paid.statusCode, 201);
  const job = paid.json();
  assert.equal(app.sipsi.vouchers.find(voucher.id).sheetsUsed, 2);

  const use = app.sipsi.vouchers.audit(voucher.id).find((e) => e.event === "use");
  assert.equal(use.jobId, job.id);
  assert.equal(use.sheets, 2);
  assert.equal(use.deviceScope, "phone:a");
});

test("the global hourly cap still applies to voucher jobs", async () => {
  const { app } = await voucherApp({ limits: { phonePerHour: 1000, devicePerHour: 1000, globalPerHour: 3 } });
  const leafletId = await leafletWithPdf(app);
  const voucher = app.sipsi.vouchers.issue({ sheets: 10 });
  const { token } = (await redeemHttp(app, voucher.code, voucher.pin)).json();
  const post = () => app.inject({ method: "POST", url: "/api/v1/jobs", headers: { "x-test-scope": "phone:a", "x-voucher-token": token }, payload: { leafletId, copies: 2 } });

  assert.equal((await post()).statusCode, 201);
  const refused = await post();
  assert.equal(refused.statusCode, 429);
  assert.equal(refused.json().error, "the printer has reached its hourly limit, try again later");
  assert.equal(app.sipsi.vouchers.find(voucher.id).sheetsUsed, 2, "a refused job spends nothing");
  assert.equal(app.sipsi.jobs.listForScope("phone:a").length, 1, "and queues nothing");
});

test("a voucher without enough sheets refuses the job and writes no job row", async () => {
  const { app, db } = await voucherApp();
  const leafletId = await leafletWithPdf(app);
  const voucher = app.sipsi.vouchers.issue({ sheets: 2 });
  const { token } = (await redeemHttp(app, voucher.code, voucher.pin)).json();
  const res = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { "x-test-scope": "phone:a", "x-voucher-token": token }, payload: { leafletId, copies: 3 } });
  assert.equal(res.statusCode, 403);
  assert.equal(app.sipsi.vouchers.find(voucher.id).sheetsUsed, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM print_jobs").get().n, 0);
});

test("a revoked voucher's token stops paying for jobs", async () => {
  const { app } = await voucherApp();
  const leafletId = await leafletWithPdf(app);
  const voucher = app.sipsi.vouchers.issue({ sheets: 5 });
  const { token } = (await redeemHttp(app, voucher.code, voucher.pin)).json();
  app.sipsi.vouchers.revoke(voucher.id);
  const res = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { "x-test-scope": "phone:a", "x-voucher-token": token }, payload: { leafletId } });
  assert.equal(res.statusCode, 403);
});

test("an invalid or expired voucher token is refused with 401, not silently ignored", async () => {
  const { app } = await voucherApp();
  const leafletId = await leafletWithPdf(app);
  const voucher = app.sipsi.vouchers.issue({ sheets: 5 });
  const past = Math.floor(Date.now() / 1000) - 60;
  const expired = signVoucherToken(SECRET, voucher.id, past);
  for (const token of [expired, "not-a-token", signVoucherToken("other-secret", voucher.id, past + 3600)]) {
    const res = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { "x-test-scope": "phone:a", "x-voucher-token": token }, payload: { leafletId } });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, "voucher token is not valid or has expired");
  }
  assert.equal(app.sipsi.vouchers.find(voucher.id).sheetsUsed, 0);
});

test("a voucher token does not replace the phone or device scope: no scope is still 401", async () => {
  const { app } = await voucherApp();
  const leafletId = await leafletWithPdf(app);
  const voucher = app.sipsi.vouchers.issue({ sheets: 5 });
  const { token } = (await redeemHttp(app, voucher.code, voucher.pin)).json();
  const res = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { "x-voucher-token": token }, payload: { leafletId } });
  assert.equal(res.statusCode, 401);
});

test("a valid voucher token is exposed as request.voucher for later routes", async () => {
  const { app } = await voucherApp();
  app.get("/api/v1/test-voucher", async (request) => request.voucher ?? { none: true });
  const voucher = app.sipsi.vouchers.issue({ sheets: 5 });
  const { token } = (await redeemHttp(app, voucher.code, voucher.pin)).json();
  const seen = await app.inject({ method: "GET", url: "/api/v1/test-voucher", headers: { "x-voucher-token": token } });
  assert.equal(seen.json().id, voucher.id);
  const none = await app.inject({ method: "GET", url: "/api/v1/test-voucher" });
  assert.deepEqual(none.json(), { none: true });
});

test("the voucher header is allowed by CORS", async () => {
  const { app } = await voucherApp();
  const res = await app.inject({ method: "OPTIONS", url: "/api/v1/jobs" });
  assert.match(res.headers["access-control-allow-headers"], /X-Voucher-Token/);
});
