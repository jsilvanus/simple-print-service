import { test } from "node:test";
import assert from "node:assert/strict";
import { fakePdf, makeTestApp, multipartFile } from "./helpers.js";
import { signLeafletLink } from "../src/signing.js";

const ADMIN = { resolveAdmin: () => true };
const SESSION_SECRET = "session-secret-for-tests-0123456789";

async function pageFor(options = {}) {
  const { app } = await makeTestApp({ ...ADMIN, sessionSecret: SESSION_SECRET, ...options });
  const { token } = (await app.inject({ method: "GET", url: "/api/v1/admin/sticker" })).json();
  const res = await app.inject({ method: "GET", url: `/p/${token}` });
  return { app, token, res, html: res.body };
}

test("the phone page is Finnish, semantic and sends the no-store and CSP headers", async () => {
  const { res, html } = await pageFor();
  assert.equal(res.statusCode, 200);
  assert.match(html, /<html lang="fi">/);
  assert.match(html, /<title>Esitteiden itsetulostus<\/title>/);
  assert.equal(res.headers["cache-control"], "no-store");
  assert.equal(res.headers["referrer-policy"], "no-referrer");
  const csp = res.headers["content-security-policy"];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'nonce-[A-Za-z0-9+/=]+'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.ok(!/unsafe-inline/.test(csp), "no unsafe-inline in the policy");
  assert.match(html, /<a class="skip" href="#main">/);
  assert.match(html, /<main id="main"/);
});

test("the landing view has the carousel, the gallery button and the accessibility toggles", async () => {
  const { html } = await pageFor();
  assert.match(html, /<div id="carousel" class="carousel" role="region" aria-roledescription="karuselli"/);
  assert.match(html, /<button type="button" id="prev">Edellinen esite<\/button>/);
  assert.match(html, /<button type="button" id="next">Seuraava esite<\/button>/);
  assert.match(html, /<p id="slide-count" aria-live="polite"/);
  assert.match(html, /<button type="button" id="autoplay" class="secondary" aria-pressed="false">/, "auto-advance is off by default");
  assert.match(html, /<button type="button" id="gallery-open" class="secondary" aria-expanded="false" aria-controls="gallery">Kaikki esitteet<\/button>/);
  assert.match(html, /<section id="gallery" aria-labelledby="gallery-heading" hidden>/);
  assert.match(html, /<button type="button" id="tg-contrast" aria-pressed="false">Suuri kontrasti<\/button>/);
  assert.match(html, /<button type="button" id="tg-text" aria-pressed="false">Suuri teksti<\/button>/);
});

test("the print dialog has labelled copies and colour controls and a live result", async () => {
  const { html } = await pageFor();
  assert.match(html, /<dialog id="print-dialog" aria-labelledby="print-heading">/);
  assert.match(html, /<label for="copies">Kappaleita \(enintään 10\)<\/label>/);
  assert.match(html, /<select id="copies" name="copies">/);
  assert.equal((html.match(/<option value="\d+">/g) || []).length, 10, "copies from 1 to 10");
  assert.match(html, /<fieldset>\s*<legend>Väritulostus<\/legend>/);
  assert.match(html, /<input type="radio" name="color" value="yes" checked>/);
  assert.match(html, /<input type="radio" name="color" value="no">/);
  assert.match(html, /<p id="print-result" class="status" role="status" aria-live="polite">/);
});

test("the page has the save-PDF link and the accessibility CSS and reduced-motion rule", async () => {
  const { html } = await pageFor();
  assert.match(html, /<a id="save-pdf" class="link" href="#" download>Tallenna PDF puhelimeen<\/a>/);
  assert.match(html, /:focus-visible/, "visible focus");
  assert.match(html, /min-height: 44px/, "targets at least 44 px");
  assert.match(html, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(html, /html\.hc|:root\.hc/, "high contrast mode");
  assert.match(html, /html\.bt/, "big text mode");
});

test("every form control has a label, and the script never writes HTML", async () => {
  const { html } = await pageFor({ voucherSecret: "voucher-test-secret-0123456789abcdef" });
  const controls = [...html.matchAll(/<(input|select|textarea)\b[^>]*\bid="([^"]+)"/g)].map((m) => m[2]);
  assert.deepEqual(controls.sort(), ["copies", "v-code", "v-pin"], "copies, code and PIN are the page's form controls");
  for (const id of controls) {
    assert.ok(html.includes(`for="${id}"`), `label for ${id}`);
  }
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(html), "textContent only");
});

test("the voucher section is only in the page when vouchers are enabled", async () => {
  const off = await pageFor();
  assert.ok(!off.html.includes('id="voucher-section"'));
  const on = await pageFor({ voucherSecret: "voucher-test-secret-0123456789abcdef" });
  assert.match(on.html, /<section id="voucher-section" class="panel" aria-labelledby="voucher-heading">/);
  assert.match(on.html, /<label for="v-code">Kuponkikoodi<\/label>/);
  assert.match(on.html, /<label for="v-pin">PIN-koodi<\/label>/);
  assert.match(on.html, /<input id="v-pin" name="pin" type="password" inputmode="numeric"/);
});

test("the kiosk mode and the 60 s idle reset are in the script", async () => {
  const { html } = await pageFor();
  assert.match(html, /\?kiosk=1|get\("kiosk"\) === "1"/);
  assert.match(html, /const IDLE_MS = 60 \* 1000;/);
});

test("the Save PDF download uses the signed link when a link secret exists", async () => {
  const SECRET = "link-secret-for-tests-0123456789";
  const page = await pageFor({ linkSecret: SECRET, ...ADMIN });
  assert.match(page.html, /<body data-signed-links="yes">/);
  const { id } = (await page.app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "Linkki" } })).json();
  await page.app.inject({ method: "PUT", url: `/api/v1/leaflets/${id}/pdf`, ...multipartFile("file", fakePdf(80)) });

  // Without a phone session or device token the link is refused.
  const anon = await page.app.inject({ method: "GET", url: `/api/v1/phone/leaflets/${id}/download-link` });
  assert.equal(anon.statusCode, 401);

  const cookie = (await page.app.inject({ method: "GET", url: `/p/${page.token}` })).headers["set-cookie"];
  const sessionCookie = [].concat(cookie).find((c) => c.startsWith("sipsi_phone=")).split(";")[0];
  const link = await page.app.inject({ method: "GET", url: `/api/v1/phone/leaflets/${id}/download-link`, headers: { cookie: sessionCookie } });
  assert.equal(link.statusCode, 200);
  const { url } = link.json();
  assert.match(url, /^\/api\/v1\/signed\/leaflets\/[0-9a-f-]{36}\?exp=\d+&sig=[0-9a-f]{64}$/);
  const download = await page.app.inject({ method: "GET", url });
  assert.equal(download.statusCode, 200);
  assert.equal(download.rawPayload.length, 80);
  // The signature is the one signLeafletLink makes for this leaflet and expiry.
  const expires = Number(new URL(url, "http://x").searchParams.get("exp"));
  const sig = new URL(url, "http://x").searchParams.get("sig");
  assert.equal(sig, signLeafletLink(SECRET, id, expires));
});

test("without a link secret the download link route is off", async () => {
  const page = await pageFor(ADMIN);
  assert.match(page.html, /<body data-signed-links="no">/);
  const cookie = [].concat((await page.app.inject({ method: "GET", url: `/p/${page.token}` })).headers["set-cookie"]).find((c) => c.startsWith("sipsi_phone=")).split(";")[0];
  const { id } = (await page.app.inject({ method: "POST", url: "/api/v1/leaflets", payload: { title: "Ei linkkiä" } })).json();
  await page.app.inject({ method: "PUT", url: `/api/v1/leaflets/${id}/pdf`, ...multipartFile("file", fakePdf(50)) });
  const res = await page.app.inject({ method: "GET", url: `/api/v1/phone/leaflets/${id}/download-link`, headers: { cookie } });
  assert.equal(res.statusCode, 404);
});
