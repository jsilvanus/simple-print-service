import { test } from "node:test";
import assert from "node:assert/strict";
import { build, colourName, DEFAULT_MAPPING, parseConfig } from "../src/generators/church-year.js";
import { ConfigError, SourceError } from "../src/generators/common.js";
import { sendJson, startFakeSource } from "./fake-source.js";

const NOW = Date.parse("2026-12-09T10:00:00Z"); // Wednesday; the coming Sunday is 13.12.2026

const SAMPLE = {
  date: "2026-12-13",
  name: "Toinen adventti",
  season: "Adventtiaika",
  colour: "violet",
  readings: {
    ot: "Jes. 35:1–10",
    epistle: "Jaak. 5:7–10",
    gospel: "Matt. 11:2–11",
    psalm: "Ps. 146",
  },
  collect: "Armollinen Jumala, valmista meidän sydämemme.",
  hymns: [{ number: 3, title: "Tulkaa, Herra, tulkaa" }, "Oi tule, Jeesus, tule"],
};

test("the default mapping fits a plausible anno-api answer and is refused when empty of fields", async () => {
  assert.equal(DEFAULT_MAPPING.gospel, "readings.gospel");
  const source = await startFakeSource((req, res) => sendJson(res, SAMPLE));
  try {
    const model = await build(parseConfig({}), { now: NOW, annoUrl: `${source.base}/anno`, fetch });
    assert.equal(model.title, "Toinen adventti");
    assert.equal(model.subtitle, "su 13.12.2026");
    assert.equal(model.date, "2026-12-13");
    const headings = model.sections.map((s) => s.heading);
    assert.deepEqual(headings, ["Kirkkovuoden aika", "Liturginen väri", "Lukukappaleet", "Psalmi", "Kollehtarukous", "Virsiehdotuksia"]);
    assert.equal(model.sections[1].lines[0], "violetti", "English colour names become Finnish");
    assert.ok(model.sections[2].items.includes("Evankeliumi: Matt. 11:2–11"));
    assert.deepEqual(model.sections[5].items, ["Virsi 3: Tulkaa, Herra, tulkaa", "Oi tule, Jeesus, tule"]);
    assert.equal(source.requests[0].path, "/anno");
    assert.equal(source.requests[0].query.date, "2026-12-13", "the day is sent as the date query");
    assert.equal(source.requests[0].auth, null, "no bearer token when none is set");
  } finally {
    await source.close();
  }
});

test("the bearer token is sent when set, and the source URL is never hard-coded", async () => {
  const source = await startFakeSource((req, res) => sendJson(res, SAMPLE));
  try {
    await build(parseConfig({ date: "2026-12-20" }), { now: NOW, annoUrl: `${source.base}/anno`, annoToken: "secret-token-123", fetch });
    assert.equal(source.requests[0].auth, "Bearer secret-token-123");
    assert.equal(source.requests[0].query.date, "2026-12-20", "an explicit date wins over the weekday");
  } finally {
    await source.close();
  }
  await assert.rejects(build(parseConfig({}), { now: NOW, annoUrl: null }), (error) => error instanceof SourceError && /SIPSI_ANNO_URL is not set/.test(error.message));
});

test("a custom mapping reads the fields from where the source keeps them", async () => {
  const source = await startFakeSource((req, res) => sendJson(res, { day: { label: "Pyhäpäivä" }, lectionary: { gospel: { reference: "Joh. 1:1–14" } } }));
  try {
    const config = parseConfig({ mapping: { dayName: "day.label", gospel: "lectionary.gospel", colour: "" } });
    assert.equal(config.mapping.psalm, "readings.psalm", "unlisted fields keep the default path");
    assert.equal(config.mapping.colour, "", "an empty path turns a field off");
    const model = await build(config, { now: NOW, annoUrl: `${source.base}/anno`, fetch });
    assert.equal(model.title, "Pyhäpäivä");
    assert.ok(model.sections.some((s) => s.items?.includes("Evankeliumi: Joh. 1:1–14")), "an object reading is shown by its reference");
  } finally {
    await source.close();
  }
});

test("a source answer with none of the mapped fields is refused (bad mapping)", async () => {
  const source = await startFakeSource((req, res) => sendJson(res, { unrelated: true }));
  try {
    await assert.rejects(build(parseConfig({}), { now: NOW, annoUrl: `${source.base}/anno`, fetch }), (error) => error instanceof SourceError && /mapping/.test(error.message));
  } finally {
    await source.close();
  }
});

test("a bad source answer is a SourceError: HTTP errors, not JSON, redirects, too large", async () => {
  const cases = [
    [(req, res) => sendJson(res, { error: "nope" }, 503), /HTTP 503/],
    [(req, res) => { res.writeHead(200, { "content-type": "text/plain" }); res.end("<html>"); }, /not return JSON/],
    [(req, res) => { res.writeHead(302, { location: "http://example.invalid/elsewhere" }); res.end(); }, /redirect/],
    [(req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ collect: "x".repeat(600 * 1024) })); }, /too large/],
  ];
  for (const [handler, pattern] of cases) {
    const source = await startFakeSource(handler);
    try {
      await assert.rejects(build(parseConfig({}), { now: NOW, annoUrl: `${source.base}/anno`, fetch }), (error) => error instanceof SourceError && pattern.test(error.message), String(pattern));
    } finally {
      await source.close();
    }
  }
});

test("the config is checked: unknown keys, weekday, date, format and mapping paths", () => {
  const bad = [
    [{ colour: "x" }, /unknown setting/],
    [{ weekday: 0 }, /weekday/],
    [{ weekday: 7.5 }, /weekday/],
    [{ date: "13.12.2026" }, /ISO date/],
    [{ date: "2026-02-31" }, /ISO date/],
    [{ format: "Letter" }, /"A5"/],
    [{ mapping: { unknown: "x" } }, /unknown mapping field/],
    [{ mapping: { gospel: "readings[0]" } }, /dotted path/],
    [[1], /JSON object/],
  ];
  for (const [input, pattern] of bad) assert.throws(() => parseConfig(input), (error) => error instanceof ConfigError && pattern.test(error.message), JSON.stringify(input));
  assert.equal(parseConfig({ format: "A4", weekday: 1 }).format, "A4");
});

test("English liturgical colours become Finnish, other text stays", () => {
  assert.equal(colourName("White"), "valkoinen");
  assert.equal(colourName("Gold"), "kultainen");
  assert.equal(colourName("harmaa"), "harmaa");
});
