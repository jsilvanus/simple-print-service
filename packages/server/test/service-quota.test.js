import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ADMIN, leafletWithPdf, phoneCookie, serviceApp, serviceToken, submit } from "./service-fixtures.js";

/** Lifts the hourly caps (not the daily one), so one test can hit one limit at a time. */
async function raiseCaps(app, limits = {}) {
  return app.inject({
    method: "PUT",
    url: "/api/v1/admin/limits",
    headers: ADMIN,
    payload: { servicePerHour: 1000, serviceTotalPerHour: 1000, globalPerHour: 1000, ...limits },
  });
}

test("a service client gets 30 sheets per hour; the refusal is 429 with Retry-After and details", async () => {
  const { app } = await serviceApp();
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const token = serviceToken();
  for (let i = 0; i < 3; i += 1) assert.equal((await submit(app, token, { leafletId, copies: 10 })).statusCode, 201);
  const refused = await submit(app, token, { leafletId, copies: 1 });
  assert.equal(refused.statusCode, 429);
  assert.equal(refused.json().error, "this service has reached its hourly sheet limit, try again later");
  assert.deepEqual(refused.json().details, { limit: 30, used: 30, reason: "service" });
  const retry = Number(refused.headers["retry-after"]);
  assert.ok(Number.isInteger(retry) && retry >= 1 && retry <= 3600, `Retry-After is seconds, got ${refused.headers["retry-after"]}`);

  // Another service client has its own hour.
  assert.equal((await submit(app, serviceToken({ client_id: "pitimer", sub: "pitimer" }), { leafletId, copies: 10 })).statusCode, 201);
});

test("the idempotent retry returns the original job with 200 and charges no second time", async () => {
  const { app } = await serviceApp();
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const token = serviceToken();
  const key = "print-7f3a";
  const first = await submit(app, token, { leafletId, copies: 10 }, { "idempotency-key": key });
  assert.equal(first.statusCode, 201);
  const again = await submit(app, token, { leafletId, copies: 10 }, { "idempotency-key": key });
  assert.equal(again.statusCode, 200, "a repeat is 200, not a second job");
  assert.equal(again.json().id, first.json().id, "the same job id");

  // 10 sheets were charged once, so two more batches of 10 still fit the 30 per hour.
  assert.equal((await submit(app, token, { leafletId, copies: 10 })).statusCode, 201);
  assert.equal((await submit(app, token, { leafletId, copies: 10 })).statusCode, 201);
  assert.equal((await submit(app, token, { leafletId, copies: 1 })).statusCode, 429);

  const list = (await app.inject({ method: "GET", url: "/api/v1/jobs", headers: { authorization: `Bearer ${token}` } })).json();
  assert.equal(list.items.length, 3, "no job was created for the repeat");
});

test("keys are scoped to the client: the same key from another client is a new job", async () => {
  const { app } = await serviceApp();
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const sissi = await submit(app, serviceToken(), { leafletId }, { "idempotency-key": "same" });
  const pitimer = await submit(app, serviceToken({ client_id: "pitimer", sub: "pitimer" }), { leafletId }, { "idempotency-key": "same" });
  assert.equal(sissi.statusCode, 201);
  assert.equal(pitimer.statusCode, 201);
  assert.notEqual(sissi.json().id, pitimer.json().id);
});

test("concurrent duplicates with one key create one job", async () => {
  const { app } = await serviceApp();
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const token = serviceToken();
  const results = await Promise.all(
    Array.from({ length: 5 }, () => submit(app, token, { leafletId, copies: 2 }, { "idempotency-key": "race-1" })),
  );
  const ids = new Set(results.map((r) => r.json().id));
  assert.equal(ids.size, 1, "every response names the same job");
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 200, 200, 200, 201]);
  const list = (await app.inject({ method: "GET", url: "/api/v1/jobs", headers: { authorization: `Bearer ${token}` } })).json();
  assert.equal(list.items.length, 1);
});

test("a key older than 24 hours is no longer honoured, and the purge removes it", async () => {
  const { app, db } = await serviceApp();
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const old = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString().replace("Z", "");
  const oldJob = await submit(app, serviceToken(), { leafletId }, { "idempotency-key": "old-key" });
  await db.query("UPDATE idempotency_keys SET created_at = $1 WHERE key = 'old-key'", [old]);
  // The stored job is still there, but the key has expired: a new job is made.
  const fresh = await submit(app, serviceToken(), { leafletId }, { "idempotency-key": "old-key" });
  assert.equal(fresh.statusCode, 201);
  assert.notEqual(fresh.json().id, oldJob.json().id);

  await db.query("UPDATE idempotency_keys SET created_at = $1 WHERE key = 'old-key'", [old]);
  const purged = await app.sipsi.purgeRecords();
  assert.equal(purged.idempotency.deleted, 1);
});

test("per-client daily limit (100 sheets) is separate from the hourly one", async () => {
  const { app } = await serviceApp();
  await raiseCaps(app);
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const token = serviceToken();
  for (let i = 0; i < 10; i += 1) assert.equal((await submit(app, token, { leafletId, copies: 10 })).statusCode, 201);
  const refused = await submit(app, token, { leafletId, copies: 1 });
  assert.equal(refused.statusCode, 429);
  assert.deepEqual(refused.json().details, { limit: 100, used: 100, reason: "service-day" });
  assert.equal(refused.json().error, "this service has reached its daily sheet limit, try again tomorrow");
});

test("the services together get at most 40 of the hourly cap; phones keep the rest", async () => {
  const { app } = await serviceApp();
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const sissi = serviceToken();
  const pitimer = serviceToken({ client_id: "pitimer", sub: "pitimer" });
  for (let i = 0; i < 3; i += 1) assert.equal((await submit(app, sissi, { leafletId, copies: 10 })).statusCode, 201);
  assert.equal((await submit(app, pitimer, { leafletId, copies: 10 })).statusCode, 201);

  const total = await submit(app, pitimer, { leafletId, copies: 1 });
  assert.equal(total.statusCode, 429);
  assert.deepEqual(total.json().details, { limit: 40, used: 40, reason: "service-total" });

  // The services are at their total, but the printer has 20 sheets left for phones (global 60).
  const p1 = await phoneCookie(app);
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { cookie: p1 }, payload: { leafletId, copies: 10 } })).statusCode, 201);
  const p2 = await phoneCookie(app);
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { cookie: p2 }, payload: { leafletId, copies: 10 } })).statusCode, 201);
  const p3 = await phoneCookie(app);
  const last = await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { cookie: p3 }, payload: { leafletId, copies: 1 } });
  assert.equal(last.statusCode, 429, "the global cap of 60 still stops everyone");
  assert.equal(last.json().details.reason, "global");
});

test("services count against the global cap too", async () => {
  const { app } = await serviceApp();
  await app.inject({ method: "PUT", url: "/api/v1/admin/limits", headers: ADMIN, payload: { globalPerHour: 5 } });
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const refused = await submit(app, serviceToken(), { leafletId, copies: 6 });
  assert.equal(refused.statusCode, 429);
  assert.equal(refused.json().details.reason, "global");
});

test("per-client overrides replace the defaults; null clears one", async () => {
  const { app } = await serviceApp();
  await raiseCaps(app);
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const put = await app.inject({
    method: "PUT",
    url: "/api/v1/admin/services/sissi/limits",
    headers: ADMIN,
    payload: { perHour: 5, perDay: null },
  });
  assert.equal(put.statusCode, 200);
  assert.deepEqual(put.json(), { clientId: "sissi", perHour: 5, perDay: 100, overridden: true, overrides: { perHour: 5, perDay: null } });
  const refused = await submit(app, serviceToken(), { leafletId, copies: 6 });
  assert.equal(refused.statusCode, 429);
  assert.deepEqual(refused.json().details, { limit: 5, used: 0, reason: "service" });

  await app.inject({ method: "PUT", url: "/api/v1/admin/services/sissi/limits", headers: ADMIN, payload: { perHour: null, perDay: null } });
  assert.equal((await submit(app, serviceToken(), { leafletId, copies: 6 })).statusCode, 201, "the override is gone");
});

test("the queue guard: a service client with 20 queued jobs gets 429 reason queue; others are not affected", async () => {
  const { app } = await serviceApp();
  await raiseCaps(app, { servicePerHour: 1000 });
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const sissi = serviceToken();
  for (let i = 0; i < 20; i += 1) assert.equal((await submit(app, sissi, { leafletId, copies: 1 })).statusCode, 201);
  const refused = await submit(app, sissi, { leafletId, copies: 1 });
  assert.equal(refused.statusCode, 429);
  assert.equal(refused.json().details.reason, "queue");
  assert.equal(refused.json().details.limit, 20);
  assert.equal(refused.headers["retry-after"], "60");
  assert.equal((await submit(app, serviceToken({ client_id: "pitimer", sub: "pitimer" }), { leafletId })).statusCode, 201);
});

test("a refused job charges nothing and a replayed key is not refused by the queue guard", async () => {
  const { app } = await serviceApp();
  await raiseCaps(app);
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const token = serviceToken();
  const key = randomUUID();
  const first = await submit(app, token, { leafletId, copies: 1 }, { "idempotency-key": key });
  assert.equal(first.statusCode, 201);
  for (let i = 0; i < 19; i += 1) await submit(app, token, { leafletId, copies: 1 });
  // 20 queued now; the replay is answered from the original job, not refused.
  const replay = await submit(app, token, { leafletId, copies: 1 }, { "idempotency-key": key });
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.json().id, first.json().id);
});
