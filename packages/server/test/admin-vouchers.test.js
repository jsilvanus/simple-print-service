import { test } from "node:test";
import assert from "node:assert/strict";
import { makeTestApp } from "./helpers.js";

const resolveAdmin = (request) => request.headers["x-admin"] === "yes";
const ADMIN = { "x-admin": "yes" };

async function testApp() {
  return makeTestApp({ resolveAdmin, voucherSecret: "voucher-admin-secret" });
}

test("admin voucher routes refuse callers who are not admin", async () => {
  const { app } = await testApp();
  const voucher = await app.sipsi.vouchers.issue({ sheets: 5 });
  for (const [method, url, payload] of [
    ["GET", "/api/v1/admin/vouchers"],
    ["POST", "/api/v1/admin/vouchers", { sheets: 5 }],
    ["POST", `/api/v1/admin/vouchers/${voucher.id}/revoke`],
    ["GET", `/api/v1/admin/vouchers/audit?voucherId=${voucher.id}`],
    ["GET", "/api/v1/admin/vouchers/audit"],
  ]) {
    const res = await app.inject({ method, url, payload });
    assert.equal(res.statusCode, 403, `${method} ${url}`);
    assert.equal(res.json().error, "admin sign-in required");
  }
  assert.equal((await app.sipsi.vouchers.find(voucher.id)).state, "active", "nothing was revoked");
  assert.equal((await app.sipsi.vouchers.list()).length, 1, "nothing was issued");
});

test("an admin issues a voucher: the code and PIN come back once, the list has no PIN", async () => {
  const { app } = await testApp();
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/admin/vouchers",
    headers: ADMIN,
    payload: { sheets: 20, expiresInDays: 7, purpose: "  Kotitalous  " },
  });
  assert.equal(res.statusCode, 201);
  const body = res.json();
  assert.match(body.code, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/);
  assert.match(body.pin, /^\d{6}$/);
  assert.equal(body.voucher.sheetsTotal, 20);
  assert.equal(body.voucher.purpose, "Kotitalous");
  assert.equal(body.voucher.code, body.code);
  assert.ok(!("pin" in body.voucher));

  const list = await app.inject({ method: "GET", url: "/api/v1/admin/vouchers", headers: ADMIN });
  assert.equal(list.statusCode, 200);
  const [item] = list.json().items;
  assert.equal(item.id, body.voucher.id);
  assert.equal(item.sheetsLeft, 20);
  assert.equal(item.state, "active");
  assert.ok(!("pin" in item) && !("pinHash" in item) && !("pin_hash" in item));
});

test("issuing uses the defaults when the body is empty, and refuses bad values", async () => {
  const { app } = await testApp();
  const empty = await app.inject({ method: "POST", url: "/api/v1/admin/vouchers", headers: ADMIN });
  assert.equal(empty.statusCode, 201);
  assert.equal(empty.json().voucher.sheetsTotal, 50);

  for (const payload of [{ sheets: 0 }, { sheets: 501 }, { sheets: "10" }, { expiresInDays: 0 }, { expiresInDays: 366 }, { purpose: "x".repeat(201) }, { purpose: 5 }]) {
    const res = await app.inject({ method: "POST", url: "/api/v1/admin/vouchers", headers: ADMIN, payload });
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
  }
});

test("an admin revokes a voucher; an unknown id is 404", async () => {
  const { app } = await testApp();
  const { voucher } = (await app.inject({ method: "POST", url: "/api/v1/admin/vouchers", headers: ADMIN, payload: { sheets: 3 } })).json();
  const res = await app.inject({ method: "POST", url: `/api/v1/admin/vouchers/${voucher.id}/revoke`, headers: ADMIN });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().state, "revoked");
  const missing = await app.inject({ method: "POST", url: "/api/v1/admin/vouchers/00000000-0000-4000-8000-000000000000/revoke", headers: ADMIN });
  assert.equal(missing.statusCode, 404);
});

test("the audit view lists a voucher's entries newest first, and filters by voucherId", async () => {
  const { app } = await testApp();
  const first = (await app.inject({ method: "POST", url: "/api/v1/admin/vouchers", headers: ADMIN, payload: { sheets: 3 } })).json();
  const second = (await app.inject({ method: "POST", url: "/api/v1/admin/vouchers", headers: ADMIN, payload: { sheets: 4 } })).json();
  await app.inject({ method: "POST", url: "/api/v1/vouchers/redeem", payload: { code: first.code, pin: first.pin } });
  await app.inject({ method: "POST", url: `/api/v1/admin/vouchers/${first.voucher.id}/revoke`, headers: ADMIN });

  const one = await app.inject({ method: "GET", url: `/api/v1/admin/vouchers/audit?voucherId=${first.voucher.id}`, headers: ADMIN });
  assert.equal(one.statusCode, 200);
  const events = one.json().items.map((e) => e.event);
  assert.deepEqual(events, ["revoke", "redeem", "issue"]);
  assert.ok(one.json().items.every((e) => e.voucherId === first.voucher.id));

  const all = await app.inject({ method: "GET", url: "/api/v1/admin/vouchers/audit", headers: ADMIN });
  assert.ok(all.json().items.some((e) => e.voucherId === second.voucher.id));

  const unknown = await app.inject({ method: "GET", url: "/api/v1/admin/vouchers/audit?voucherId=00000000-0000-4000-8000-000000000000", headers: ADMIN });
  assert.equal(unknown.statusCode, 404);
  const repeated = await app.inject({ method: "GET", url: "/api/v1/admin/vouchers/audit?voucherId=a&voucherId=b", headers: ADMIN });
  assert.equal(repeated.statusCode, 400);
});

test("the admin page has the Kuponit section with textContent only", async () => {
  const { app } = await testApp();
  const html = (await app.inject({ method: "GET", url: "/admin" })).body;
  assert.match(html, /<h2 id="vouchers-heading" tabindex="-1">Kuponit<\/h2>/);
  assert.match(html, /<label for="vo-sheets">Arkkeja<\/label>/);
  assert.match(html, /<label for="vo-days">Voimassa päivää<\/label>/);
  assert.match(html, /<label for="vo-purpose">Tarkoitus \(valinnainen\)<\/label>/);
  assert.match(html, /<tbody id="vouchers"><\/tbody>/);
  assert.match(html, /const VAPI = "\/api\/v1\/admin\/vouchers";/);
  assert.match(html, /\/audit\?voucherId=/);
  assert.match(html, /\/revoke", \{ method: "POST" \}/);
  assert.match(html, /Kuponki luotu\. Anna koodi/);
  assert.ok(!/innerHTML/.test(html), "voucher data is written with textContent only");
});
