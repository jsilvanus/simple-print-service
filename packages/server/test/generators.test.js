import { test } from "node:test";
import assert from "node:assert/strict";
import { makeTestApp } from "./helpers.js";
import { sendJson, startFakeSource } from "./fake-source.js";

const ADMIN = { "x-admin": "yes" };

/** A church-year answer whose title changes with `title`, so a refresh is visible in the PDF bytes. */
function churchAnswer(title) {
  return { name: title, season: "Adventtiaika", colour: "violet", readings: { gospel: "Matt. 11:2–11" }, collect: "Kollehtarukous." };
}

/** A fake source whose answer and status the test can change between runs. */
async function source(initial = churchAnswer("Ensimmäinen")) {
  const state = { body: initial, status: 200, delayMs: 0 };
  const fake = await startFakeSource(async (req, res) => {
    if (state.delayMs) await new Promise((resolve) => setTimeout(resolve, state.delayMs));
    if (state.status !== 200) return sendJson(res, { error: "down" }, state.status);
    if (state.redirect) {
      res.writeHead(302, { location: "http://example.invalid/moved" });
      return res.end();
    }
    return sendJson(res, state.body);
  });
  return { fake, state };
}

async function appWith(fake, extra = {}) {
  const made = await makeTestApp({
    resolveAdmin: (r) => r.headers["x-admin"] === "yes",
    generatorSources: { annoUrl: `${fake.base}/anno`, annoToken: "" },
    ...extra,
  });
  return made.app;
}

async function listLeaflets(app) {
  return (await app.inject({ method: "GET", url: "/api/v1/admin/leaflets", headers: ADMIN })).json().items;
}

async function enable(app, id, config) {
  return app.inject({ method: "PUT", url: `/api/v1/admin/generators/${id}`, headers: ADMIN, payload: { enabled: true, ...(config ? { config } : {}) } });
}

async function runNow(app, id) {
  return app.inject({ method: "POST", url: `/api/v1/admin/generators/${id}/run`, headers: ADMIN });
}

async function generatorState(app, id) {
  return (await app.inject({ method: "GET", url: "/api/v1/admin/generators", headers: ADMIN })).json().items.find((g) => g.id === id);
}

test("a successful run publishes a normal leaflet with a stored PDF, flagged as generated", async () => {
  const { fake } = await source();
  const app = await appWith(fake);
  try {
    assert.equal((await enable(app, "church-year")).statusCode, 200);
    const run = await runNow(app, "church-year");
    assert.equal(run.statusCode, 200, run.body);
    const item = run.json();
    assert.equal(item.lastError, null);
    assert.ok(item.leafletId, "the generator names its leaflet");

    const leaflets = await listLeaflets(app);
    assert.equal(leaflets.length, 1);
    const [leaflet] = leaflets;
    assert.equal(leaflet.id, item.leafletId);
    assert.equal(leaflet.title, "Ensimmäinen");
    assert.equal(leaflet.hasPdf, true);
    assert.equal(leaflet.generatedKind, "church-year");
    assert.ok(leaflet.generatedAt);

    const pdf = await app.inject({ method: "GET", url: `/api/v1/leaflets/${leaflet.id}/pdf` });
    assert.equal(pdf.body.slice(0, 5), "%PDF-");
  } finally {
    await app.close();
    await fake.close();
  }
});

test("a refresh replaces the PDF in place: same id, same position, no second leaflet", async () => {
  const { fake, state } = await source(churchAnswer("Ensimmäinen"));
  const app = await appWith(fake);
  try {
    await enable(app, "church-year");
    const first = (await runNow(app, "church-year")).json();
    // A normal leaflet made by the admin after the generated one: its position must not move.
    const other = await app.inject({ method: "POST", url: "/api/v1/admin/leaflets", headers: ADMIN, payload: { title: "Käsin tehty" } });
    const pdfBefore = (await app.inject({ method: "GET", url: `/api/v1/leaflets/${first.leafletId}/pdf` })).rawPayload;
    const before = await listLeaflets(app);

    state.body = churchAnswer("Toinen päivä");
    const second = (await runNow(app, "church-year")).json();
    const pdfAfter = (await app.inject({ method: "GET", url: `/api/v1/leaflets/${first.leafletId}/pdf` })).rawPayload;
    const after = await listLeaflets(app);

    assert.equal(second.leafletId, first.leafletId, "the same leaflet is refreshed");
    assert.equal(after.length, 2, "no duplicate leaflet");
    assert.equal(after.find((l) => l.id === first.leafletId).title, "Toinen päivä");
    assert.deepEqual(after.map((l) => l.id), before.map((l) => l.id), "the order is unchanged");
    assert.equal(after.find((l) => l.id === first.leafletId).position, before.find((l) => l.id === first.leafletId).position);
    assert.equal(after.find((l) => l.id === other.json().id).position, before.find((l) => l.id === other.json().id).position);
    assert.ok(!pdfBefore.equals(pdfAfter), "the PDF was replaced");
  } finally {
    await app.close();
    await fake.close();
  }
});

test("a bad source leaves the leaflet as it was and stores the reason; the next good run clears it", async () => {
  const { fake, state } = await source();
  const app = await appWith(fake);
  try {
    await enable(app, "church-year");
    const good = (await runNow(app, "church-year")).json();
    const pdfBefore = (await app.inject({ method: "GET", url: `/api/v1/leaflets/${good.leafletId}/pdf` })).rawPayload;

    state.status = 503;
    const bad = (await runNow(app, "church-year")).json();
    assert.equal(bad.lastError, "source answered HTTP 503");
    assert.equal(bad.leafletId, good.leafletId, "the leaflet is kept");
    assert.ok(bad.lastRunAt);
    const pdfAfterFailure = (await app.inject({ method: "GET", url: `/api/v1/leaflets/${good.leafletId}/pdf` })).rawPayload;
    assert.ok(pdfBefore.equals(pdfAfterFailure), "the PDF is not touched by a failed run");

    state.status = 200;
    const recovered = (await runNow(app, "church-year")).json();
    assert.equal(recovered.lastError, null);
  } finally {
    await app.close();
    await fake.close();
  }
});

test("a redirect from the source is not followed and is reported", async () => {
  const { fake, state } = await source();
  const app = await appWith(fake);
  try {
    await enable(app, "church-year");
    state.redirect = true;
    const item = (await runNow(app, "church-year")).json();
    assert.match(item.lastError, /redirect/);
    assert.equal(item.leafletId, null);
  } finally {
    await app.close();
    await fake.close();
  }
});

test("a disabled generator is refused by the run button and skipped by the scheduler", async () => {
  const { fake, state } = await source();
  const app = await appWith(fake);
  try {
    await enable(app, "church-year");
    await app.inject({ method: "PUT", url: "/api/v1/admin/generators/church-year", headers: ADMIN, payload: { enabled: false } });
    const requestsBefore = fake.requests.length;
    const run = await runNow(app, "church-year");
    assert.equal(run.statusCode, 409);
    assert.match(run.json().error, /disabled/);
    const results = await app.sipsi.generators.runDue();
    assert.deepEqual(results, [], "nothing is due");
    assert.equal(fake.requests.length, requestsBefore, "the source is not asked");
    assert.equal(state.status, 200);
  } finally {
    await app.close();
    await fake.close();
  }
});

test("a second run while one is running is refused", async () => {
  const { fake, state } = await source();
  const app = await appWith(fake);
  try {
    await enable(app, "church-year");
    state.delayMs = 300;
    const [a, b] = await Promise.all([runNow(app, "church-year"), runNow(app, "church-year")]);
    assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 409]);
    assert.match([a, b].find((r) => r.statusCode === 409).json().error, /already running/);
  } finally {
    await app.close();
    await fake.close();
  }
});

test("a config that does not check is refused and nothing is saved", async () => {
  const { fake } = await source();
  const app = await appWith(fake);
  try {
    const before = await generatorState(app, "church-year");
    const bad = await app.inject({ method: "PUT", url: "/api/v1/admin/generators/church-year", headers: ADMIN, payload: { config: { weekday: 9 } } });
    assert.equal(bad.statusCode, 400);
    assert.match(bad.json().error, /weekday/);
    const unknownField = await app.inject({ method: "PUT", url: "/api/v1/admin/generators/church-year", headers: ADMIN, payload: { enabled: true, colour: "x" } });
    assert.equal(unknownField.statusCode, 400);
    assert.deepEqual(await generatorState(app, "church-year"), before, "nothing changed");
  } finally {
    await app.close();
    await fake.close();
  }
});

test("the event-list token is never sent back, and the mask keeps the stored token", async () => {
  const { fake } = await source();
  const events = await startFakeSource((req, res) => sendJson(res, { items: [{ title: "Kuoro", start: "2026-12-14T18:00:00+02:00" }] }));
  const app = await appWith(fake);
  try {
    const put = await app.inject({
      method: "PUT",
      url: "/api/v1/admin/generators/event-list",
      headers: ADMIN,
      payload: { enabled: true, config: { url: `${events.base}/events`, token: "stored-token-0001" } },
    });
    assert.equal(put.json().config.token, "********");
    assert.ok(!put.body.includes("stored-token-0001"), "the token is not in the answer");

    const again = await app.inject({
      method: "PUT",
      url: "/api/v1/admin/generators/event-list",
      headers: ADMIN,
      payload: { config: { url: `${events.base}/events`, token: "********", query: { days: 7 } } },
    });
    assert.equal(again.statusCode, 200);
    const run = await runNow(app, "event-list");
    assert.equal(run.statusCode, 200, run.body);
    assert.equal(events.requests.at(-1).auth, "Bearer stored-token-0001", "the stored token is used");
    assert.equal(events.requests.at(-1).query.days, "7");
    assert.equal(run.json().lastError, null);
    assert.equal(run.json().leafletId !== null, true);
  } finally {
    await app.close();
    await events.close();
    await fake.close();
  }
});

test("a generated leaflet deleted by the admin is published again on the next run", async () => {
  const { fake } = await source();
  const app = await appWith(fake);
  try {
    await enable(app, "church-year");
    const first = (await runNow(app, "church-year")).json();
    const removed = await app.inject({ method: "DELETE", url: `/api/v1/admin/leaflets/${first.leafletId}`, headers: ADMIN });
    assert.equal(removed.statusCode, 204);
    assert.equal((await generatorState(app, "church-year")).leafletId, null, "the link is cleared");
    const second = (await runNow(app, "church-year")).json();
    assert.ok(second.leafletId && second.leafletId !== first.leafletId, "a new leaflet is made");
  } finally {
    await app.close();
    await fake.close();
  }
});

test("the scheduler runs only when the interval is above 0, and stops cleanly", async () => {
  const { fake } = await source();
  const app = await appWith(fake);
  try {
    const gens = app.sipsi.generators;
    assert.equal(gens.start(0), false, "0 turns the scheduler off");
    assert.equal(gens.start(5), true);
    gens.stop();
    gens.stop();
    assert.equal(gens.start(-1), false);
  } finally {
    await app.close();
    await fake.close();
  }
});
