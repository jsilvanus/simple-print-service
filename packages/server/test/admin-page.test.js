import { test } from "node:test";
import assert from "node:assert/strict";
import { makeTestApp } from "./helpers.js";

test("the admin page is served and holds no data", async () => {
  const { app } = await makeTestApp({ resolveAdmin: () => false });
  const res = await app.inject({ method: "GET", url: "/admin" });
  assert.equal(res.statusCode, 200);
  assert.match(res.headers["content-type"], /text\/html/);
  assert.match(res.body, /<title>SiPSi hallinta<\/title>/);
  assert.ok(!res.body.includes("sha256"), "no hashes in the page");
  assert.ok(!/innerHTML/.test(res.body), "names are written with textContent only");
});

test("the page's data calls are still refused without an admin session", async () => {
  const { app } = await makeTestApp({ resolveAdmin: () => false });
  const res = await app.inject({ method: "GET", url: "/api/v1/admin/devices" });
  assert.equal(res.statusCode, 403);
  const leaflets = await app.inject({ method: "GET", url: "/api/v1/admin/leaflets" });
  assert.equal(leaflets.statusCode, 403);
});

test("the admin page has an Esitteet section with accessible controls", async () => {
  const { app } = await makeTestApp({ resolveAdmin: () => false });
  const res = await app.inject({ method: "GET", url: "/admin" });
  const html = res.body;
  assert.match(html, /<h2 id="leaflets-heading">Esitteet<\/h2>/);
  assert.match(html, /<label for="lf-title">Nimi<\/label>/);
  assert.match(html, /<label for="lf-description">Kuvaus<\/label>/);
  assert.match(html, /<label for="lf-sides">Tulostustapa<\/label>/);
  assert.match(html, /<div id="leaflet-status" class="status" role="status" aria-live="polite"><\/div>/);
  assert.match(html, /<tbody id="leaflets"><\/tbody>/);
  assert.match(html, /<th scope="col">Sivuja<\/th>/);
  assert.match(html, /aria-label/);
  // The script calls the admin leaflet API, including the order endpoint and the PDF upload.
  assert.match(html, /const LAPI = "\/api\/v1\/admin\/leaflets";/);
  assert.match(html, /\/order", \{ method: "PUT"/);
  assert.match(html, /\/pdf", \{ method: "PUT", body: form \}/);
  assert.match(html, /thumbnailUrl/);
  assert.ok(!/innerHTML/.test(html), "leaflet names are written with textContent only");
});

test("the admin page has the job log and supplies sections", async () => {
  const { app } = await makeTestApp({ resolveAdmin: () => false });
  const html = (await app.inject({ method: "GET", url: "/admin" })).body;
  assert.match(html, /<h2 id="jobs-heading">Tulostusloki<\/h2>/);
  assert.match(html, /<label for="jobs-status-filter">Tila<\/label>/);
  assert.match(html, /<select id="jobs-status-filter">/);
  assert.match(html, /<option value="QUEUED">Jonossa<\/option>/);
  assert.match(html, /<div id="jobs-status" class="status" role="status" aria-live="polite"><\/div>/);
  assert.match(html, /<button type="button" id="jobs-more" class="secondary more" hidden>Lataa lisää<\/button>/);
  assert.match(html, /<h2 id="supplies-heading">Tarvikkeet<\/h2>/);
  assert.match(html, /<div id="supplies-status" class="status" role="status" aria-live="polite"><\/div>/);
  // The script calls the admin job and supplies API, pages with nextBefore and cancels queued jobs.
  assert.match(html, /const JAPI = "\/api\/v1\/admin\/jobs";/);
  assert.match(html, /const SAPI = "\/api\/v1\/admin\/supplies";/);
  assert.match(html, /\/cancel", \{ method: "POST" \}/);
  assert.match(html, /nextBefore/);
  assert.match(html, /createElement\("meter"\)/);
  assert.match(html, /Varoitus: tarvikeraportti on vanhentunut/);
  assert.match(html, /Vähissä: /);
  assert.ok(!/innerHTML/.test(html), "job and supplies data are written with textContent only");
});

test("the admin page has the Tarra section with the URL, copy and rotate controls", async () => {
  const { app } = await makeTestApp({ resolveAdmin: () => false });
  const html = (await app.inject({ method: "GET", url: "/admin" })).body;
  assert.match(html, /<h2 id="sticker-heading">Tarra<\/h2>/);
  assert.match(html, /<label for="sticker-url">Tarran osoite<\/label>/);
  assert.match(html, /<input id="sticker-url" type="text" readonly/);
  assert.match(html, /<button type="button" id="sticker-copy" class="secondary">Kopioi osoite<\/button>/);
  assert.match(html, /<button type="button" id="sticker-rotate" class="danger">Vaihda osoite<\/button>/);
  assert.match(html, /<div id="sticker-status" class="status" role="status" aria-live="polite"><\/div>/);
  // The rotate button asks first; the script calls the sticker API.
  assert.match(html, /confirm\("Vaihdetaanko tarran osoite\?/);
  assert.match(html, /"\/api\/v1\/admin\/sticker\/rotate", \{ method: "POST" \}/);
  assert.match(html, /"\/api\/v1\/admin\/sticker"\)/);
});

test("the admin page has the Rajat section with one labelled field per limit", async () => {
  const { app } = await makeTestApp({ resolveAdmin: () => false });
  const html = (await app.inject({ method: "GET", url: "/admin" })).body;
  assert.match(html, /<h2 id="limits-heading">Rajat<\/h2>/);
  assert.match(html, /<label for="lim-phone">Puhelin, arkkia tunnissa<\/label>/);
  assert.match(html, /<label for="lim-device">Laite, arkkia tunnissa<\/label>/);
  assert.match(html, /<label for="lim-global">Koko printteri, arkkia tunnissa<\/label>/);
  assert.match(html, /<input id="lim-phone" name="phonePerHour" type="number" min="0" max="10000"/);
  assert.match(html, /<div id="limits-status" class="status" role="status" aria-live="polite"><\/div>/);
  assert.match(html, /"\/api\/v1\/admin\/limits", \{ method: "PUT"/);
  assert.ok(!/innerHTML/.test(html), "still textContent only");
});
