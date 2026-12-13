import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_AUDIT_RETENTION_DAYS } from "../src/audit.js";
import { ADMIN, leafletWithPdf, phoneCookie, serviceApp, serviceToken, submit } from "./service-fixtures.js";
import { makeTestApp } from "./helpers.js";

const DAY = 24 * 60 * 60 * 1000;
const stampOf = (ms) => new Date(ms).toISOString().replace("Z", "");

async function auditRows(app, query = "") {
  return (await app.inject({ method: "GET", url: `/api/v1/admin/audit${query}`, headers: ADMIN })).json();
}

test("job.create is audited for a service job with the client, job, sheets and token id", async () => {
  const { app } = await serviceApp();
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const token = serviceToken();
  const created = await submit(app, token, { leafletId, copies: 2 });
  const { items } = await auditRows(app);
  const row = items.find((item) => item.action === "job.create");
  assert.ok(row, "a job.create row");
  assert.equal(row.actorType, "service");
  assert.equal(row.actorId, "sissi");
  assert.equal(row.jobId, created.json().id);
  assert.equal(row.leafletId, leafletId);
  assert.equal(row.sheets, 2);
  const jti = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")).jti;
  assert.equal(row.jti, jti, "the token id is recorded");
});

test("refusals are audited: quota (with the reason) and scope (with the missing grant); phones are not in the service audit", async () => {
  const { app } = await serviceApp();
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const token = serviceToken();
  await submit(app, token, { leafletId, copies: 10 });
  await submit(app, token, { leafletId, copies: 10 });
  await submit(app, token, { leafletId, copies: 10 });
  await submit(app, token, { leafletId, copies: 1 });
  await submit(app, serviceToken({ scope: "print:read" }), { leafletId });

  const quota = (await auditRows(app, "?actorType=service")).items.filter((row) => row.action === "job.refused.quota");
  assert.equal(quota.length, 1);
  assert.equal(quota[0].reason, "service");
  assert.equal(quota[0].sheets, 1);

  const scope = (await auditRows(app)).items.filter((row) => row.action === "job.refused.scope");
  assert.equal(scope.length, 1);
  assert.equal(scope[0].reason, "print:submit:default");
  assert.equal(scope[0].actorId, "sissi");

  // Phone refusals are not written: the audit is for services and rejected tokens.
  const cookie = await phoneCookie(app);
  for (let i = 0; i < 2; i += 1) await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { cookie }, payload: { leafletId, copies: 10 } });
  const all = (await auditRows(app)).items;
  assert.equal(all.filter((row) => row.actorType === "phone").length, 0);
});

test("the audit list filters by actor type and pages with before", async () => {
  const { app, db } = await serviceApp();
  const base = Date.now() - 10 * 60 * 1000;
  for (let i = 0; i < 5; i += 1) {
    await db.query(
      'INSERT INTO audit_log ("at", actor_type, actor_id, action) VALUES ($1, $2, $3, $4)',
      [stampOf(base + i * 1000), "service", "sissi", "job.create"],
    );
  }
  await db.query('INSERT INTO audit_log ("at", actor_type, actor_id, action) VALUES ($1, $2, $3, $4)', [stampOf(base), "device", "dev-1", "job.create"]);

  const page1 = await auditRows(app, "?actorType=service&limit=3");
  assert.equal(page1.items.length, 3);
  assert.ok(page1.items[0].at > page1.items[2].at, "newest first");
  assert.ok(page1.nextBefore, "there is an older page");
  const page2 = await auditRows(app, `?actorType=service&limit=3&before=${encodeURIComponent(page1.nextBefore)}`);
  assert.equal(page2.items.length, 2);
  assert.equal(page2.nextBefore, null);
  assert.equal((await auditRows(app, "")).items.length, 6);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/admin/audit?actorType=person", headers: ADMIN })).statusCode, 400);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/admin/audit?limit=0", headers: ADMIN })).statusCode, 400);
});

test("the audit log and the services list are for the admin only", async () => {
  const { app } = await serviceApp();
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/admin/audit" })).statusCode, 403);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/admin/services" })).statusCode, 403);
  assert.equal((await app.inject({ method: "PUT", url: "/api/v1/admin/services/sissi/limits", payload: { perHour: 1, perDay: 1 } })).statusCode, 403);
});

test("purge: rows older than the retention go (default 90 days, SIPSI_AUDIT_RETENTION_DAYS otherwise)", async () => {
  assert.equal(DEFAULT_AUDIT_RETENTION_DAYS, 90);
  const { app, db } = await serviceApp({ auditRetentionDays: 30 });
  const now = Date.now();
  await db.query('INSERT INTO audit_log ("at", actor_type, action) VALUES ($1, $2, $3)', [stampOf(now - 40 * DAY), "service", "job.create"]);
  await db.query('INSERT INTO audit_log ("at", actor_type, action) VALUES ($1, $2, $3)', [stampOf(now - 10 * DAY), "service", "job.create"]);
  const purged = await app.sipsi.purgeRecords();
  assert.equal(purged.audit.deleted, 1);
  const left = (await auditRows(app)).items;
  assert.equal(left.length, 1);
  assert.ok(left[0].at > stampOf(now - 20 * DAY), "the 10-day-old row is kept");
});

test("purge with the default retention keeps 89 days and removes 91", async () => {
  const { app, db } = await makeTestApp({ resolveAdmin: (r) => r.headers["x-admin"] === "yes" });
  const now = Date.now();
  await db.query('INSERT INTO audit_log ("at", actor_type, action) VALUES ($1, $2, $3)', [stampOf(now - 89 * DAY), "service", "job.create"]);
  await db.query('INSERT INTO audit_log ("at", actor_type, action) VALUES ($1, $2, $3)', [stampOf(now - 91 * DAY), "service", "job.create"]);
  assert.equal((await app.sipsi.purgeRecords()).audit.deleted, 1);
  assert.equal((await auditRows(app)).items.length, 1);
});

test("a rejected token is logged once per client per minute, and the log names only the client", async () => {
  const { app } = await serviceApp();
  const bad = serviceToken({ exp: Math.floor(Date.now() / 1000) - 5 });
  const other = serviceToken({ client_id: "pitimer", sub: "pitimer", aud: "https://elsewhere.example" });
  for (let i = 0; i < 3; i += 1) await submit(app, bad, { leafletId: "x" });
  await submit(app, other, { leafletId: "x" });
  const rejected = (await auditRows(app)).items.filter((row) => row.action === "token.rejected");
  assert.equal(rejected.length, 2, "one per client");
  const bySissi = rejected.find((row) => row.actorId === "sissi");
  assert.equal(bySissi.reason, "expired");
});

test("job rows carry the actor: service client, device id, or phone (no session id)", async () => {
  const { app } = await serviceApp();
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  await submit(app, serviceToken(), { leafletId, copies: 1 });
  const cookie = await phoneCookie(app);
  await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { cookie }, payload: { leafletId, copies: 1 } });
  const { token } = await app.sipsi.devices.create("Tabletti");
  await app.inject({ method: "POST", url: "/api/v1/jobs", headers: { authorization: `Bearer ${token}` }, payload: { leafletId, copies: 1 } });

  const list = (await app.inject({ method: "GET", url: "/api/v1/admin/jobs", headers: ADMIN })).json().items;
  const actors = list.map((job) => job.actor).sort();
  const devices = await app.sipsi.devices.list();
  assert.deepEqual(actors, ["device:" + devices[0].id, "phone", "service:sissi"].sort());
});

test("GET /api/v1/admin/services lists clients that printed, with the hour and day sheets and refusals", async () => {
  const { app } = await serviceApp();
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  await submit(app, serviceToken(), { leafletId, copies: 4 });
  await submit(app, serviceToken({ client_id: "pitimer", sub: "pitimer" }), { leafletId, copies: 1 });
  await submit(app, serviceToken({ scope: "print:read" }), { leafletId, copies: 1 });
  const res = await app.inject({ method: "GET", url: "/api/v1/admin/services", headers: ADMIN });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.printing, "on");
  assert.equal(body.tokensEnabled, true);
  assert.equal(body.limits.servicePerHour, 30);
  const sissi = body.items.find((item) => item.clientId === "sissi");
  assert.equal(sissi.sheetsLastHour, 4);
  assert.equal(sissi.sheetsLastDay, 4);
  assert.equal(sissi.refusalsLastDay, 1, "the scope refusal");
  assert.equal(sissi.perHour, 30);
  assert.equal(sissi.overridden, false);
  assert.ok(sissi.lastJobAt);
  const pitimer = body.items.find((item) => item.clientId === "pitimer");
  assert.equal(pitimer.sheetsLastHour, 1);
});

test("the services page reports the kill switch state (printing off, tokens off)", async () => {
  const off = await serviceApp({ servicePrinting: "off", serviceResource: null });
  const body = (await off.app.inject({ method: "GET", url: "/api/v1/admin/services", headers: ADMIN })).json();
  assert.equal(body.printing, "off");
  assert.equal(body.tokensEnabled, false);
});

test("the leaflet list shows serviceAllowed; the per-client PUT keeps a field that is not sent and validates the rest", async () => {
  const { app } = await serviceApp();
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const list = (await app.inject({ method: "GET", url: "/api/v1/admin/leaflets", headers: ADMIN })).json().items;
  assert.equal(list.find((l) => l.id === leafletId).serviceAllowed, true);
  const bad = [{ perHour: 1.5, perDay: 1 }, { perHour: -1, perDay: 1 }, { perHour: 1, perDay: 1, extra: 1 }, {}];
  for (const payload of bad) {
    const res = await app.inject({ method: "PUT", url: "/api/v1/admin/services/sissi/limits", headers: ADMIN, payload });
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
  }
  const kept = await app.inject({ method: "PUT", url: "/api/v1/admin/services/sissi/limits", headers: ADMIN, payload: { perHour: 7 } });
  assert.deepEqual(kept.json(), { clientId: "sissi", perHour: 7, perDay: 100, overridden: true, overrides: { perHour: 7, perDay: null } });
  const badId = await app.inject({ method: "PUT", url: "/api/v1/admin/services/" + encodeURIComponent("a b") + "/limits", headers: ADMIN, payload: { perHour: 1, perDay: 1 } });
  assert.equal(badId.statusCode, 400);
});

test("a service caller's voucher token is ignored: the job is paid from the service quota, not the voucher", async () => {
  const { app } = await serviceApp({ voucherSecret: "voucher-secret-for-tests-0123456789" });
  const leafletId = await leafletWithPdf(app, { serviceAllowed: true });
  const voucher = await app.sipsi.vouchers.issue({ sheets: 50 });
  const redeemed = await app.inject({ method: "POST", url: "/api/v1/vouchers/redeem", payload: { code: voucher.code, pin: voucher.pin } });
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/jobs",
    headers: { authorization: `Bearer ${serviceToken()}`, "idempotency-key": "v1", "x-voucher-token": redeemed.json().token },
    payload: { leafletId, copies: 3 },
  });
  assert.equal(res.statusCode, 201);
  const voucherAfter = await app.sipsi.vouchers.find(voucher.id);
  assert.equal(voucherAfter.sheetsUsed, 0, "the voucher was not spent");
  const jobs = (await app.inject({ method: "GET", url: "/api/v1/admin/jobs", headers: ADMIN })).json().items;
  assert.equal(jobs[0].actor, "service:sissi");
});

test("OpenAPI documents the service endpoints and the admin page has the Palvelut panel and the new limits", async () => {
  const { app } = await serviceApp();
  const doc = (await app.inject({ method: "GET", url: "/api/v1/openapi.json" })).json();
  for (const path of ["/api/v1/service/leaflets", "/api/v1/admin/services", "/api/v1/admin/services/{clientId}/limits", "/api/v1/admin/audit"]) {
    assert.ok(doc.paths[path], `missing ${path}`);
  }
  const post = doc.paths["/api/v1/jobs"].post;
  assert.ok(post.parameters.some((p) => p.name === "Idempotency-Key"), "job create documents Idempotency-Key");
  assert.ok(post.responses[200] && post.responses[429] && post.responses[503], "replay, quota and kill switch answers are documented");
  assert.ok(doc.components.schemas.Limits.properties.servicePerHour, "limits document the service keys");
  assert.ok(doc.components.schemas.Leaflet.properties.serviceAllowed, "leaflets document serviceAllowed");

  const page = await app.inject({ method: "GET", url: "/admin" });
  assert.match(page.body, /id="services-heading"/);
  assert.match(page.body, /id="lim-svc-total"/);
  assert.match(page.body, /SIPSI_SERVICE_PRINTING/);
});
