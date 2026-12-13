import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { fakePdf, makeTestApp, multipartFile } from "./helpers.js";

/** Admin session for tests: the x-admin header. Scopes: the x-test-scope header. */
const resolveAdmin = (request) => request.headers["x-admin"] === "yes";
const resolveScope = (request) => request.headers["x-test-scope"] ?? null;
const ADMIN = { "x-admin": "yes" };

/** Generous quotas so that a test can queue many jobs. */
const LIMITS = { phonePerHour: 1000, devicePerHour: 1000, globalPerHour: 1000 };

async function testApp() {
  return makeTestApp({ resolveAdmin, resolveScope, limits: LIMITS, linkSecret: "test-link-secret" });
}

/** Creates a leaflet with a PDF and returns its id. */
async function leafletWithPdf(app, title) {
  const { id } = (await app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title } })).json();
  await app.inject({ method: "PUT", url: `/api/v1/leaflets/${id}/pdf`, ...multipartFile("file", fakePdf(100)) });
  return id;
}

/** Queues a job for a scope through the public API and returns the job. */
async function queue(app, scope, leafletId, copies = 1) {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/jobs",
    headers: { "x-test-scope": scope },
    payload: { leafletId, copies },
  });
  assert.equal(res.statusCode, 201);
  return res.json();
}

/** Sets created_at of a job so that paging order is deterministic. */
async function setCreatedAt(db, id, stamp) {
  await db.query("UPDATE print_jobs SET created_at = $1 WHERE id = $2", [stamp, id]);
}

/** A fake agent socket: records what the server sends it and can send messages back. */
function fakeSocket() {
  const socket = new EventEmitter();
  socket.sent = [];
  socket.send = (data) => socket.sent.push(JSON.parse(data));
  socket.close = () => {};
  return socket;
}

test("admin job and supplies routes refuse callers who are not admin", async () => {
  const { app } = await testApp();
  const leafletId = await leafletWithPdf(app, "Kutsu");
  const job = await queue(app, "phone:a", leafletId);
  for (const [method, url] of [
    ["GET", "/api/v1/admin/jobs"],
    ["POST", `/api/v1/admin/jobs/${job.id}/cancel`],
    ["GET", "/api/v1/admin/supplies"],
  ]) {
    const res = await app.inject({ method, url });
    assert.equal(res.statusCode, 403, url);
    assert.equal(res.json().error, "admin sign-in required");
  }
  assert.equal((await app.sipsi.jobs.getForScope(job.id, "phone:a")).status, "QUEUED");
});

test("the job log lists every scope, newest first, with the leaflet title and scope", async () => {
  const { app, db } = await testApp();
  const kutsu = await leafletWithPdf(app, "Kutsu");
  const info = await leafletWithPdf(app, "Infolehti");
  const a = await queue(app, "phone:a", kutsu);
  const b = await queue(app, "device:kiosk", info);
  await setCreatedAt(db, a.id, "2026-01-01T10:00:00.000");
  await setCreatedAt(db, b.id, "2026-01-01T11:00:00.000");

  const res = await app.inject({ method: "GET", url: "/api/v1/admin/jobs", headers: ADMIN });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.deepEqual(body.items.map((j) => j.id), [b.id, a.id]);
  assert.equal(body.items[0].leafletTitle, "Infolehti");
  assert.equal(body.items[0].scope, "device:kiosk");
  assert.equal(body.items[1].scope, "phone:a");
  assert.equal(body.nextBefore, null);
});

test("the job log filters by status, leaflet and scope, and refuses a bad status", async () => {
  const { app, db } = await testApp();
  const kutsu = await leafletWithPdf(app, "Kutsu");
  const info = await leafletWithPdf(app, "Infolehti");
  const a = await queue(app, "phone:a", kutsu);
  const b = await queue(app, "phone:a", info);
  const c = await queue(app, "device:kiosk", kutsu);
  await app.sipsi.jobs.setStatus(b.id, "DONE");
  await setCreatedAt(db, a.id, "2026-01-01T10:00:00.000");
  await setCreatedAt(db, b.id, "2026-01-01T10:01:00.000");
  await setCreatedAt(db, c.id, "2026-01-01T10:02:00.000");

  const ids = async (query) => {
    const res = await app.inject({ method: "GET", url: `/api/v1/admin/jobs${query}`, headers: ADMIN });
    assert.equal(res.statusCode, 200, query);
    return res.json().items.map((j) => j.id);
  };
  assert.deepEqual(await ids("?status=DONE"), [b.id]);
  assert.deepEqual(await ids("?status=QUEUED"), [c.id, a.id]);
  assert.deepEqual(await ids(`?leafletId=${kutsu}`), [c.id, a.id]);
  assert.deepEqual(await ids("?scope=phone:a"), [b.id, a.id]);
  assert.deepEqual(await ids(`?scope=phone:a&leafletId=${info}&status=DONE`), [b.id]);
  assert.deepEqual(await ids("?status="), [c.id, b.id, a.id], "an empty filter means no filter");

  const bad = await app.inject({ method: "GET", url: "/api/v1/admin/jobs?status=LOST", headers: ADMIN });
  assert.equal(bad.statusCode, 400);
});

test("the job log pages with nextBefore, newest first, and rejects bad limits and cursors", async () => {
  const { app, db } = await testApp();
  const leafletId = await leafletWithPdf(app, "Kutsu");
  const jobs = [];
  for (let minute = 0; minute < 5; minute += 1) {
    const job = await queue(app, "device:kiosk", leafletId);
    await setCreatedAt(db, job.id, `2026-01-01T10:0${minute}:00.000`);
    jobs.push(job.id);
  }
  // jobs[4] is the newest
  const page = async (query) => (await app.inject({ method: "GET", url: `/api/v1/admin/jobs${query}`, headers: ADMIN })).json();

  const first = await page("?limit=2");
  assert.deepEqual(first.items.map((j) => j.id), [jobs[4], jobs[3]]);
  assert.equal(first.nextBefore, "2026-01-01T10:03:00.000");

  const second = await page(`?limit=2&before=${encodeURIComponent(first.nextBefore)}`);
  assert.deepEqual(second.items.map((j) => j.id), [jobs[2], jobs[1]]);
  assert.equal(second.nextBefore, "2026-01-01T10:01:00.000");

  const last = await page(`?limit=2&before=${encodeURIComponent(second.nextBefore)}`);
  assert.deepEqual(last.items.map((j) => j.id), [jobs[0]]);
  assert.equal(last.nextBefore, null);

  const defaults = await page("");
  assert.equal(defaults.items.length, 5, "default limit is 50");

  for (const query of ["?limit=0", "?limit=201", "?limit=abc", "?limit=1.5", "?before=yesterday", "?before=2026-01-01"]) {
    const res = await app.inject({ method: "GET", url: `/api/v1/admin/jobs${query}`, headers: ADMIN });
    assert.equal(res.statusCode, 400, query);
  }
  const max = await app.inject({ method: "GET", url: "/api/v1/admin/jobs?limit=200", headers: ADMIN });
  assert.equal(max.statusCode, 200);
});

test("an admin can cancel a queued job; the job is no longer offered to a printer", async () => {
  const { app } = await testApp();
  const leafletId = await leafletWithPdf(app, "Kutsu");
  const job = await queue(app, "phone:a", leafletId);

  const res = await app.inject({ method: "POST", url: `/api/v1/admin/jobs/${job.id}/cancel`, headers: ADMIN });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().status, "CANCELLED");
  assert.equal(res.json().leafletTitle, "Kutsu");
  assert.equal((await app.sipsi.jobs.nextQueued(new Set())).length, 0);

  const again = await app.inject({ method: "POST", url: `/api/v1/admin/jobs/${job.id}/cancel`, headers: ADMIN });
  assert.equal(again.statusCode, 409);
});

test("only QUEUED jobs can be cancelled: printing, done and failed jobs get 409, unknown ids 404", async () => {
  const { app } = await testApp();
  const leafletId = await leafletWithPdf(app, "Kutsu");
  const states = ["PRINTING", "DONE", "FAILED"];
  for (const status of states) {
    const job = await queue(app, "device:kiosk", leafletId);
    await app.sipsi.jobs.setStatus(job.id, status);
    const res = await app.inject({ method: "POST", url: `/api/v1/admin/jobs/${job.id}/cancel`, headers: ADMIN });
    assert.equal(res.statusCode, 409, status);
    assert.equal(res.json().error, "only queued jobs can be cancelled");
    assert.equal((await app.sipsi.jobs.getForScope(job.id, "device:kiosk")).status, status);
  }
  const missing = await app.inject({
    method: "POST",
    url: "/api/v1/admin/jobs/00000000-0000-0000-0000-000000000000/cancel",
    headers: ADMIN,
  });
  assert.equal(missing.statusCode, 404);
});

test("a job already sent to a printer cannot be cancelled until the agent reports on it", async () => {
  const { app } = await testApp();
  const leafletId = await leafletWithPdf(app, "Kutsu");
  const created = await app.sipsi.devices.create("kirkonpi");
  const socket = fakeSocket();
  app.sipsi.hub.handle(socket);
  socket.emit("message", JSON.stringify({ type: "hello", token: created.token }));

  const job = await queue(app, "phone:a", leafletId);
  assert.equal(socket.sent.at(-1)?.type, "job", "the queued job was sent to the agent");

  const refused = await app.inject({ method: "POST", url: `/api/v1/admin/jobs/${job.id}/cancel`, headers: ADMIN });
  assert.equal(refused.statusCode, 409);
  assert.equal((await app.sipsi.jobs.getForScope(job.id, "phone:a")).status, "QUEUED");

  socket.emit("message", JSON.stringify({ type: "job.status", jobId: job.id, status: "printing" }));
  const printing = await app.inject({ method: "POST", url: `/api/v1/admin/jobs/${job.id}/cancel`, headers: ADMIN });
  assert.equal(printing.statusCode, 409);
});

test("the public job DTO does not expose scope or the leaflet title", async () => {
  const { app } = await testApp();
  const leafletId = await leafletWithPdf(app, "Kutsu");
  const created = await queue(app, "phone:a", leafletId);
  assert.equal("scope" in created, false);
  assert.equal("leafletTitle" in created, false);

  const mine = await app.inject({ method: "GET", url: "/api/v1/jobs", headers: { "x-test-scope": "phone:a" } });
  assert.equal("scope" in mine.json().items[0], false);
  assert.ok(!mine.body.includes("phone:a"), "the scope value is not in the public listing");

  const one = await app.inject({ method: "GET", url: `/api/v1/jobs/${created.id}`, headers: { "x-test-scope": "phone:a" } });
  assert.equal("scope" in one.json(), false);

  const admin = await app.inject({ method: "GET", url: "/api/v1/admin/jobs", headers: ADMIN });
  assert.equal(admin.json().items[0].scope, "phone:a");
});

test("supplies per device: printer state, markers, low markers by name, and online from the open socket", async () => {
  const { app } = await testApp();
  const kirkko = await app.sipsi.devices.create("kirkonpi");
  const kerho = await app.sipsi.devices.create("kerhohuone");
  await app.sipsi.devices.saveSupplies(kirkko.device.id, {
    printer: { state: "processing", acceptingJobs: true, stateReasons: ["media-low-warning"] },
    markers: [
      { name: "Black", level: 12, color: "#000000", type: "toner" },
      { name: "Cyan", level: 80, color: "#00ffff", type: "toner" },
      { name: "Yellow", level: 15, color: "#ffff00", type: "toner" },
      { name: "Waste", level: null, color: null, type: "waste" },
    ],
  });

  const socket = fakeSocket();
  app.sipsi.hub.handle(socket);
  socket.emit("message", JSON.stringify({ type: "hello", token: kirkko.token }));

  const res = await app.inject({ method: "GET", url: "/api/v1/admin/supplies", headers: ADMIN });
  assert.equal(res.statusCode, 200);
  const items = res.json().items;
  assert.equal(items.length, 2);
  const kirkkoItem = items.find((d) => d.id === kirkko.device.id);
  const kerhoItem = items.find((d) => d.id === kerho.device.id);

  assert.deepEqual(Object.keys(kirkkoItem).sort(), ["id", "lastSeenAt", "low", "markers", "name", "online", "printer", "suppliesAt"]);
  assert.equal(kirkkoItem.name, "kirkonpi");
  assert.equal(kirkkoItem.online, true);
  assert.deepEqual(kirkkoItem.printer, { state: "processing", acceptingJobs: true, stateReasons: ["media-low-warning"] });
  assert.equal(kirkkoItem.markers.length, 4);
  assert.deepEqual(kirkkoItem.low, ["Black", "Yellow"], "15 percent counts as low; unknown levels do not");
  assert.match(kirkkoItem.suppliesAt, /^\d{4}-\d{2}-\d{2}T/);

  assert.equal(kerhoItem.online, false);
  assert.equal(kerhoItem.printer, null);
  assert.equal(kerhoItem.suppliesAt, null);
  assert.deepEqual(kerhoItem.markers, []);
  assert.deepEqual(kerhoItem.low, []);
});

test("a device that is offline is not online, even if it was seen earlier", async () => {
  const { app, db } = await testApp();
  const { device } = await app.sipsi.devices.create("kirkonpi");
  const earlier = new Date(Date.now() - 60 * 60_000).toISOString().replace("Z", "");
  await db.query("UPDATE device_tokens SET last_seen_at = $1 WHERE id = $2", [earlier, device.id]);
  const item = (await app.inject({ method: "GET", url: "/api/v1/admin/supplies", headers: ADMIN })).json().items[0];
  assert.equal(item.online, false);
  assert.equal(item.lastSeenAt, earlier);
});

test("revoked devices are left out of the supplies view", async () => {
  const { app } = await testApp();
  const { device } = await app.sipsi.devices.create("vanha");
  await app.sipsi.devices.create("uusi");
  await app.sipsi.devices.revoke(device.id);
  const items = (await app.inject({ method: "GET", url: "/api/v1/admin/supplies", headers: ADMIN })).json().items;
  assert.deepEqual(items.map((d) => d.name), ["uusi"]);
});
