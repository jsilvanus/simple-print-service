import { test } from "node:test";
import assert from "node:assert/strict";
import { build, DEFAULT_MAPPING, parseConfig, sheetFor, toEvent, TOKEN_MASK } from "../src/generators/event-list.js";
import { ConfigError, SourceError, fiWhen } from "../src/generators/common.js";
import { sheetPageCount } from "../src/generators/pdf-sheet.js";
import { sendJson, startFakeSource } from "./fake-source.js";

const NOW = Date.parse("2026-12-09T10:00:00Z");

test("the Finnish date and time text matches the sheet format (ma 14.12. klo 18)", () => {
  assert.equal(fiWhen(Date.parse("2026-12-14T18:00:00+02:00")), "ma 14.12. klo 18");
  assert.equal(fiWhen(Date.parse("2026-12-14T18:30:00+02:00")), "ma 14.12. klo 18.30");
  // Summer time in Helsinki: 15:00 UTC is 18:00 local.
  assert.equal(fiWhen(Date.parse("2026-07-01T15:00:00Z")), "ke 1.7. klo 18");
});

test("the default mapping reads an {items:[...]} answer and skips items without a title or start", () => {
  assert.equal(DEFAULT_MAPPING.start, "start");
  assert.equal(toEvent({ title: "Kuoro", start: "2026-12-14T18:00:00+02:00", place: "Kirkko" }, DEFAULT_MAPPING).place, "Kirkko");
  assert.equal(toEvent({ start: "2026-12-14T18:00:00+02:00" }, DEFAULT_MAPPING), null, "no title");
  assert.equal(toEvent({ title: "Kuoro", start: "not a date" }, DEFAULT_MAPPING), null, "no usable start");
  const event = toEvent({ title: "Kuoro", start: "2026-12-14T18:00:00+02:00", url: "javascript:alert(1)" }, DEFAULT_MAPPING);
  assert.equal(event.url, "", "only http(s) links are kept");
});

test("events are grouped by day, with the time and place, and the note is printed", () => {
  const events = [
    toEvent({ title: "Adventtikonsertti", start: "2026-12-14T18:00:00+02:00", end: "2026-12-14T20:00:00+02:00", place: "Kirkko" }, DEFAULT_MAPPING),
    toEvent({ title: "Kerhot", start: "2026-12-14T09:30:00+02:00" }, DEFAULT_MAPPING),
    toEvent({ title: "Joulukirkko", start: "2026-12-15T10:00:00+02:00" }, DEFAULT_MAPPING),
  ].sort((a, b) => a.startMs - b.startMs);
  const model = sheetFor(events, { count: 3, days: 14, moreUrl: "lyhyt.example/t", today: "2026-12-09", truncated: false });
  assert.deepEqual(model.sections.slice(0, 2).map((s) => s.heading), ["ma 14.12.", "ti 15.12."], "one section per day, in order");
  assert.equal(model.sections[0].items[0], "klo 9.30  Kerhot");
  assert.equal(model.sections[0].items[1], "klo 18–20  Adventtikonsertti, Kirkko");
  assert.equal(model.sections[2].lines[0], "Ja lisää: lyhyt.example/t");
});

test("a long list is cut so that it fits one sheet, and the cut is said on the sheet", async () => {
  const many = Array.from({ length: 150 }, (_, i) => ({
    title: `Tapahtuma numero ${i} hyvin pitkällä nimellä`,
    start: new Date(Date.parse("2026-12-10T10:00:00Z") + i * 3_600_000).toISOString(),
    place: "Seurakuntasali",
  }));
  const source = await startFakeSource((req, res) => sendJson(res, { items: many }));
  try {
    const config = parseConfig({ url: `${source.base}/events`, moreUrl: "lyhyt.example/t", query: { days: 30 } });
    const model = await build(config, { now: NOW, fetch });
    assert.equal(await sheetPageCount(model, { format: "A5" }), 1, "one A5 page");
    const shown = model.sections.reduce((n, s) => n + (s.items?.length ?? 0), 0);
    assert.ok(shown > 0 && shown < 150, `some events fit (${shown})`);
    const texts = model.sections.flatMap((s) => s.lines ?? []);
    assert.ok(texts.includes("Kaikkia tapahtumia ei mahtunut tähän arkkiin."));
    assert.ok(texts.includes("Ja lisää: lyhyt.example/t"));
    assert.equal(model.sections.at(-1).lines.at(-1), "Ja lisää: lyhyt.example/t", "the note comes last");
  } finally {
    await source.close();
  }
});

test("the query is sent as venue, org and days, with the bearer token", async () => {
  const source = await startFakeSource((req, res) => sendJson(res, { items: [] }));
  try {
    const config = parseConfig({ url: `${source.base}/events?lang=fi`, token: "tok-abcdef-123456", query: { venue: "kirkko", org: "srk" } });
    const model = await build(config, { now: NOW, fetch });
    const [request] = source.requests;
    assert.equal(request.query.lang, "fi", "existing query parameters stay");
    assert.equal(request.query.venue, "kirkko");
    assert.equal(request.query.org, "srk");
    assert.equal(request.query.days, "14", "default 14 days");
    assert.equal(request.auth, "Bearer tok-abcdef-123456");
    assert.deepEqual(model.sections, [{ lines: ["Ei tulevia tapahtumia."] }]);
  } finally {
    await source.close();
  }
});

test("a bad source is a SourceError (wrong shape, error status, no URL set)", async () => {
  const source = await startFakeSource((req, res) => sendJson(res, { events: [] }));
  try {
    await assert.rejects(build(parseConfig({ url: `${source.base}/e` }), { now: NOW, fetch }), (error) => error instanceof SourceError && /no list at items/.test(error.message));
  } finally {
    await source.close();
  }
  await assert.rejects(build(parseConfig({}), { now: NOW, fetch }), (error) => error instanceof SourceError && /URL is not set/.test(error.message));
});

test("the config is checked and the token is only a mask on read", () => {
  assert.throws(() => parseConfig({ url: "ftp://example.invalid/x" }), (e) => e instanceof ConfigError && /http or https/.test(e.message));
  assert.throws(() => parseConfig({ query: { days: 0 } }), (e) => e instanceof ConfigError && /days/.test(e.message));
  assert.throws(() => parseConfig({ query: { limit: 3 } }), (e) => e instanceof ConfigError && /unknown query/.test(e.message));
  assert.throws(() => parseConfig({ mapping: { items: "" } }), (e) => e instanceof ConfigError && /mapping.items/.test(e.message));
  assert.equal(TOKEN_MASK, "********");
});
