import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, scryptSync } from "node:crypto";
import { ATTEMPT_LIMIT, ATTEMPT_WINDOW_MS, CODE_ALPHABET, createVoucherStore } from "../src/vouchers.js";
import { signLeafletLink, signVoucherToken, verifyVoucherToken } from "../src/signing.js";
import { fakePdf, makeDb, makeTestApp, multipartFile } from "./helpers.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const START = Date.parse("2026-06-01T10:00:00.000Z");
const GENERIC = "code or PIN is not valid";

/** A store on the test database with a clock the test moves by hand. */
async function makeStore() {
  const db = await makeDb();
  const clock = { t: START };
  const store = createVoucherStore({ db, now: () => clock.t });
  return { db, store, clock };
}

/** A PIN that is certainly wrong for the voucher. */
const wrongPin = (pin) => (pin === "000000" ? "000001" : "000000");

/** Asserts a refusal with the generic 401 (the same text for every reason). */
async function assertGeneric401(fn) {
  await assert.rejects(fn, (error) => error.status === 401 && error.message === GENERIC);
}

test("issue returns a code from the unambiguous alphabet and a 6-digit PIN, with defaults", async () => {
  const { store } = await makeStore();
  const voucher = await store.issue({ purpose: "  Vierailija  " });
  assert.match(voucher.code, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/);
  assert.match(voucher.pin, /^\d{6}$/);
  assert.equal(voucher.sheetsTotal, 50, "default sheets");
  assert.equal(voucher.purpose, "Vierailija", "purpose is trimmed");
  assert.equal(Date.parse(`${voucher.expiresAt}Z`) - START, 30 * DAY_MS, "default expiry is 30 days");

  for (const ch of "0O1IL") assert.ok(!CODE_ALPHABET.includes(ch), `alphabet has no ${ch}`);
  const codes = new Set();
  for (let i = 0; i < 20; i += 1) codes.add((await store.issue({ sheets: 1 })).code);
  assert.equal(codes.size, 20, "codes are distinct");
});

test("the PIN is stored only as a salted scrypt hash", async () => {
  const { store, db } = await makeStore();
  const voucher = await store.issue({ sheets: 4 });
  const row = (await db.query("SELECT * FROM vouchers WHERE id = $1", [voucher.id])).rows[0];
  assert.notEqual(row.pin_hash, voucher.pin);
  assert.ok(!Object.values(row).includes(voucher.pin), "no column holds the PIN itself");
  assert.equal(row.pin_salt.length, 32, "16 random bytes");
  const expected = scryptSync(voucher.pin, Buffer.from(row.pin_salt, "hex"), 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  assert.equal(row.pin_hash, expected.toString("hex"));
});

test("the list never shows the PIN or its hash, and shows used, left and state", async () => {
  const { store } = await makeStore();
  const voucher = await store.issue({ sheets: 5 });
  await store.consume(voucher.id, 2, "job-1");
  const [item] = await store.list();
  assert.equal(item.code, voucher.code);
  assert.equal(item.sheetsTotal, 5);
  assert.equal(item.sheetsUsed, 2);
  assert.equal(item.sheetsLeft, 3);
  assert.equal(item.state, "active");
  assert.ok(!("pin" in item) && !("pinHash" in item) && !("pin_hash" in item));
});

test("a correct code and PIN redeem; codes are typed by people, so case and hyphens do not matter", async () => {
  const { store } = await makeStore();
  const voucher = await store.issue({ sheets: 7 });
  const typed = `${voucher.code.slice(0, 4).toLowerCase()}-${voucher.code.slice(4)} `;
  const result = await store.redeem(typed, voucher.pin);
  assert.deepEqual(result, { id: voucher.id, sheetsLeft: 7, expiresAt: result.expiresAt });
  assert.match(result.expiresAt, /^\d{4}-\d{2}-\d{2}T/);
});

test("every refusal gives the same generic 401, and the reason is only in the audit log", async () => {
  const { store, clock } = await makeStore();

  // Unknown code.
  await assertGeneric401(() => store.redeem("ZZZZZZZZ", "123456"));

  // Wrong PIN.
  const wrong = await store.issue({ sheets: 5 });
  await assertGeneric401(() => store.redeem(wrong.code, wrongPin(wrong.pin)));

  // Revoked.
  const revoked = await store.issue({ sheets: 5 });
  await store.revoke(revoked.id);
  await assertGeneric401(() => store.redeem(revoked.code, revoked.pin));

  // Expired.
  const expiring = await store.issue({ sheets: 5, expiresInDays: 1 });
  clock.t += DAY_MS + 1;
  await assertGeneric401(() => store.redeem(expiring.code, expiring.pin));
  clock.t = START;

  // Used up.
  const spent = await store.issue({ sheets: 1 });
  await store.consume(spent.id, 1, "job-spent");
  await assertGeneric401(() => store.redeem(spent.code, spent.pin));

  const audit = await store.audit(null);
  const reasons = audit.filter((e) => e.event === "reject").map((e) => e.reason);
  for (const reason of ["unknown-code", "wrong-pin", "revoked", "expired", "used-up"]) {
    assert.ok(reasons.includes(reason), `audit records ${reason}`);
  }
  const unknown = audit.find((e) => e.reason === "unknown-code");
  assert.equal(unknown.voucherId, null, "an unknown code has no voucher id");
});

test("five failures per code in 15 minutes lock the code, even for the right PIN", async () => {
  const { store, clock } = await makeStore();
  const voucher = await store.issue({ sheets: 5 });
  for (let i = 0; i < ATTEMPT_LIMIT; i += 1) {
    await assertGeneric401(() => store.redeem(voucher.code, wrongPin(voucher.pin)));
  }
  await assert.rejects(() => store.redeem(voucher.code, voucher.pin), (e) => e.status === 429);
  await assert.rejects(() => store.redeem(voucher.code, wrongPin(voucher.pin)), (e) => e.status === 429);

  // Attempts during the lock are not counted, so the lock does not move: it ends 15 minutes after the first failure.
  clock.t += ATTEMPT_WINDOW_MS - 1;
  await assert.rejects(() => store.redeem(voucher.code, voucher.pin), (e) => e.status === 429);
  clock.t += 1;
  assert.equal((await store.redeem(voucher.code, voucher.pin)).sheetsLeft, 5);

  const locked = (await store.audit(voucher.id)).filter((e) => e.reason === "locked");
  assert.ok(locked.length >= 2, "locked attempts are audited");
});

test("a successful redeem clears the failures, and other codes are not affected", async () => {
  const { store } = await makeStore();
  const voucher = await store.issue({ sheets: 5 });
  const other = await store.issue({ sheets: 5 });
  for (let i = 0; i < ATTEMPT_LIMIT - 1; i += 1) {
    await assertGeneric401(() => store.redeem(voucher.code, wrongPin(voucher.pin)));
  }
  await store.redeem(voucher.code, voucher.pin);
  for (let i = 0; i < ATTEMPT_LIMIT - 1; i += 1) {
    await assertGeneric401(() => store.redeem(voucher.code, wrongPin(voucher.pin)));
  }
  assert.equal((await store.redeem(voucher.code, voucher.pin)).sheetsLeft, 5, "four failures after a success do not lock");
  for (let i = 0; i < ATTEMPT_LIMIT; i += 1) {
    await assertGeneric401(() => store.redeem(other.code, wrongPin(other.pin)));
  }
  await assert.rejects(() => store.redeem(other.code, other.pin), (e) => e.status === 429);
  assert.equal((await store.redeem(voucher.code, voucher.pin)).sheetsLeft, 5, "the first code still works");
});

test("consumption is atomic: sheets never go above the total, and a refused spend changes nothing", async () => {
  const { store, db } = await makeStore();
  const voucher = await store.issue({ sheets: 3 });
  assert.deepEqual(await store.consume(voucher.id, 2, "job-1"), { sheetsLeft: 1 });
  await assert.rejects(() => store.consume(voucher.id, 2, "job-2"), (e) => e.status === 403, "2 more do not fit in 1 left");
  assert.equal((await store.find(voucher.id)).sheetsUsed, 2, "the refused spend left the count alone");
  assert.deepEqual(await store.consume(voucher.id, 1, "job-3"), { sheetsLeft: 0 });
  await assert.rejects(() => store.consume(voucher.id, 1, "job-4"), (e) => e.status === 403);
  assert.equal((await db.query("SELECT sheets_used FROM vouchers WHERE id = $1", [voucher.id])).rows[0].sheets_used, 3);
  assert.equal((await store.find(voucher.id)).state, "used");
});

test("a voucher expires; an expired voucher cannot be spent either", async () => {
  const { store, clock } = await makeStore();
  const voucher = await store.issue({ sheets: 5, expiresInDays: 2 });
  assert.equal((await store.redeem(voucher.code, voucher.pin)).sheetsLeft, 5);
  clock.t += 2 * DAY_MS;
  assert.equal((await store.find(voucher.id)).state, "expired");
  await assert.rejects(() => store.consume(voucher.id, 1, "job-late"), (e) => e.status === 403);
});

test("revoking stops redeem and spending, writes one audit entry, and an unknown id is 404", async () => {
  const { store } = await makeStore();
  const voucher = await store.issue({ sheets: 5 });
  assert.equal((await store.revoke(voucher.id)).state, "revoked");
  assert.equal((await store.revoke(voucher.id)).state, "revoked", "revoking twice is harmless");
  assert.equal((await store.audit(voucher.id)).filter((e) => e.event === "revoke").length, 1);
  await assertGeneric401(() => store.redeem(voucher.code, voucher.pin));
  await assert.rejects(() => store.consume(voucher.id, 1, "job-x"), (e) => e.status === 403);
  await assert.rejects(() => store.revoke(randomUUID()), (e) => e.status === 404);
});

test("the audit log records issue, redeem, use and revoke with device, sheets and job, newest first", async () => {
  const { store, clock } = await makeStore();
  const voucher = await store.issue({ sheets: 9 });
  clock.t += 1000;
  await store.redeem(voucher.code, voucher.pin, { deviceScope: "phone:session-1" });
  clock.t += 1000;
  await store.consume(voucher.id, 2, "job-42", "phone:session-1");
  clock.t += 1000;
  await store.revoke(voucher.id);

  const entries = await store.audit(voucher.id);
  assert.deepEqual(entries.map((e) => e.event), ["revoke", "use", "redeem", "issue"]);
  const use = entries[1];
  assert.equal(use.jobId, "job-42");
  assert.equal(use.sheets, 2);
  assert.equal(use.deviceScope, "phone:session-1");
  assert.equal(use.voucherId, voucher.id);
  assert.equal(entries[3].sheets, 9);
  assert.equal((await store.audit(randomUUID())).length, 0);
});

test("the audit log has no voucher code or PIN", async () => {
  const { store } = await makeStore();
  const voucher = await store.issue({ sheets: 9 });
  await assertGeneric401(() => store.redeem(voucher.code, wrongPin(voucher.pin)));
  const text = JSON.stringify(await store.audit(null));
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
  const voucher = await app.sipsi.vouchers.issue({ sheets: 5 });
  const res = await redeemHttp(app, voucher.code, voucher.pin);
  assert.equal(res.statusCode, 404);
});

test("redeem returns a short-lived token; a wrong PIN is the generic 401; bad bodies are 400", async () => {
  const { app } = await voucherApp();
  const voucher = await app.sipsi.vouchers.issue({ sheets: 5 });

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
  const voucher = await app.sipsi.vouchers.issue({ sheets: 5 });
  for (let i = 0; i < ATTEMPT_LIMIT; i += 1) {
    assert.equal((await redeemHttp(app, voucher.code, wrongPin(voucher.pin))).statusCode, 401);
  }
  assert.equal((await redeemHttp(app, voucher.code, voucher.pin)).statusCode, 429);
});

test("a job under a voucher token uses the voucher's sheets, not the phone limit, and is audited", async () => {
  const { app } = await voucherApp({ limits: { phonePerHour: 1, devicePerHour: 1, globalPerHour: 1000 } });
  const leafletId = await leafletWithPdf(app);
  const voucher = await app.sipsi.vouchers.issue({ sheets: 5 });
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
  assert.equal((await app.sipsi.vouchers.find(voucher.id)).sheetsUsed, 2);

  const use = (await app.sipsi.vouchers.audit(voucher.id)).find((e) => e.event === "use");
  assert.equal(use.jobId, job.id);
  assert.equal(use.sheets, 2);
  assert.equal(use.deviceScope, "phone:a");
});

test("the global hourly cap still applies to voucher jobs", async () => {
  const { app } = await voucherApp({ limits: { phonePerHour: 1000, devicePerHour: 1000, globalPerHour: 3 } });
  const leafletId = await leafletWithPdf(app);
  const voucher = await app.sipsi.vouchers.issue({ sheets: 10 });
  const { token } = (await redeemHttp(app, voucher.code, voucher.pin)).json();
  const post = () => app.inject({ method: "POST", url: "/api/v1/jobs", headers: { "x-test-scope": "phone:a", "x-voucher-token": token }, payload: { leafletId, copies: 2 } });

  assert.equal((await post()).statusCode, 201);
  const refused = await post();
  assert.equal(refused.statusCode, 429);
  assert.equal(refused.json().error, "the printer has reached its hourly limit, try again later");
  assert.equal((await app.sipsi.vouchers.find(voucher.id)).sheetsUsed, 2, "a refused job spends nothing");
  assert.equal((await app.sipsi.jobs.listForScope("phone:a")).length, 1, "and queues nothing");
});

test("a voucher without enough sheets refuses the job and writes no job row", async () => {
  const { app, db } = await voucherApp();
  const leafletId = await leafletWithPdf(app);
  const voucher = await app.sipsi.vouchers.issue({ sheets: 2 });
  const { token } = (await redeemHttp(app, voucher.code, voucher.pin)).json();
  const res = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { "x-test-scope": "phone:a", "x-voucher-token": token }, payload: { leafletId, copies: 3 } });
  assert.equal(res.statusCode, 403);
  assert.equal((await app.sipsi.vouchers.find(voucher.id)).sheetsUsed, 0);
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM print_jobs")).rows[0].n, 0);
});

test("a revoked voucher's token stops paying for jobs", async () => {
  const { app } = await voucherApp();
  const leafletId = await leafletWithPdf(app);
  const voucher = await app.sipsi.vouchers.issue({ sheets: 5 });
  const { token } = (await redeemHttp(app, voucher.code, voucher.pin)).json();
  await app.sipsi.vouchers.revoke(voucher.id);
  const res = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { "x-test-scope": "phone:a", "x-voucher-token": token }, payload: { leafletId } });
  assert.equal(res.statusCode, 403);
});

test("an invalid or expired voucher token is refused with 401, not silently ignored", async () => {
  const { app } = await voucherApp();
  const leafletId = await leafletWithPdf(app);
  const voucher = await app.sipsi.vouchers.issue({ sheets: 5 });
  const past = Math.floor(Date.now() / 1000) - 60;
  const expired = signVoucherToken(SECRET, voucher.id, past);
  for (const token of [expired, "not-a-token", signVoucherToken("other-secret", voucher.id, past + 3600)]) {
    const res = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { "x-test-scope": "phone:a", "x-voucher-token": token }, payload: { leafletId } });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, "voucher token is not valid or has expired");
  }
  assert.equal((await app.sipsi.vouchers.find(voucher.id)).sheetsUsed, 0);
});

test("a voucher token does not replace the phone or device scope: no scope is still 401", async () => {
  const { app } = await voucherApp();
  const leafletId = await leafletWithPdf(app);
  const voucher = await app.sipsi.vouchers.issue({ sheets: 5 });
  const { token } = (await redeemHttp(app, voucher.code, voucher.pin)).json();
  const res = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { "x-voucher-token": token }, payload: { leafletId } });
  assert.equal(res.statusCode, 401);
});

test("a valid voucher token is exposed as request.voucher for later routes", async () => {
  const { app } = await voucherApp();
  app.get("/api/v1/test-voucher", async (request) => request.voucher ?? { none: true });
  const voucher = await app.sipsi.vouchers.issue({ sheets: 5 });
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
