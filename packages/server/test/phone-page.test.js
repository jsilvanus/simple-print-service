import { test } from "node:test";
import assert from "node:assert/strict";
import { fakePdf, makeTestApp, multipartFile } from "./helpers.js";
import { signLeafletLink } from "../src/signing.js";
import { safeReturnUrl } from "../src/phone-return.js";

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

/* ---- Sissi deep link and the return address ---- */

test("safeReturnUrl accepts only http and https URLs without credentials, up to 2048 characters", () => {
  assert.equal(safeReturnUrl("https://sissi.example.org/screen/1"), "https://sissi.example.org/screen/1");
  assert.equal(safeReturnUrl("http://192.168.1.10:8080/home?x=1#top"), "http://192.168.1.10:8080/home?x=1#top");
  assert.equal(safeReturnUrl("https://example.org"), "https://example.org/", "normalised by URL");

  assert.equal(safeReturnUrl("javascript:alert(1)"), null);
  assert.equal(safeReturnUrl("JaVaScRiPt://example.org"), null);
  assert.equal(safeReturnUrl("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(safeReturnUrl("ftp://example.org/file"), null);
  assert.equal(safeReturnUrl("https://user:secret@example.org/"), null, "password in the URL");
  assert.equal(safeReturnUrl("https://user@example.org/"), null, "user name in the URL");
  assert.equal(safeReturnUrl("https://:@example.org/"), null, "empty credentials still marked by @");
  assert.equal(safeReturnUrl("https://example.org/?next=a@b"), "https://example.org/?next=a@b", "@ after the path is not credentials");
  assert.equal(safeReturnUrl("https://example.org/" + "a".repeat(2048 - 20)).length, 2048, "exactly 2048 characters is fine");
  assert.equal(safeReturnUrl("https://example.org/" + "a".repeat(2049 - 20)), null, "2049 characters is too long");
  assert.equal(safeReturnUrl("/relative/path"), null);
  assert.equal(safeReturnUrl("https://"), null);
  assert.equal(safeReturnUrl(" https://example.org/"), null, "leading space");
  assert.equal(safeReturnUrl("https://example.org/\n"), null, "control character");
  assert.equal(safeReturnUrl(""), null);
  assert.equal(safeReturnUrl(null), null);
  assert.equal(safeReturnUrl(["https://example.org/"]), null);
});

test("the page inlines the same safeReturnUrl source the unit tests use", async () => {
  const { html } = await pageFor();
  assert.ok(html.includes(safeReturnUrl.toString()), "function text is in the script");
  assert.match(html, /const RETURN = safeReturnUrl\(QUERY\.get\("return"\)\);/);
});

test("the page has the deep link code: leaflet lookup, print dialog and the Finnish not-found message", async () => {
  const { html } = await pageFor();
  assert.match(html, /const WANT_LEAFLET = QUERY\.get\("leaflet"\);/);
  assert.match(html, /function openDeepLink\(wanted\)/);
  assert.match(html, /String\(leaflet\.id\) === wanted/, "id used only as a lookup key");
  assert.match(html, /notice\("Esitettä ei löytynyt"\);/);
  assert.match(html, /if \(WANT_LEAFLET\) openDeepLink\(WANT_LEAFLET\);/, "runs after the leaflets load");
  assert.match(html, /openPrint\(leaflets\[i\]\);/);
  assert.ok(!/\$\{WANT_LEAFLET|\+ WANT_LEAFLET|WANT_LEAFLET \+/.test(html), "the id never goes into markup or a URL");
  assert.match(html, /<p id="print-result" class="status" role="status" aria-live="polite">/, "dialog announces through a live region");
});

test("the page has the Takaisin link (hidden until a valid return address) and the kiosk return", async () => {
  const { html } = await pageFor();
  assert.match(html, /<a id="return-link" class="button secondary" href="#" hidden>Takaisin<\/a>/);
  assert.match(html, /returnLink\.href = RETURN;/);
  assert.match(html, /location\.assign\(RETURN\)/);
  assert.match(html, /const RETURN_IDLE_MS = 30 \* 1000;/);
  assert.match(html, /printedInKiosk \? RETURN_IDLE_MS : IDLE_MS/);
  assert.match(html, /\[hidden\] \{ display: none !important; \}/, "hidden overrides the button display rule");
});

test("the strict CSP stays the same on a deep link page with a return address", async () => {
  const { app, token } = await pageFor();
  const res = await app.inject({
    method: "GET",
    url: `/p/${token}?leaflet=abc&kiosk=1&return=${encodeURIComponent("https://sissi.example.org/")}`,
  });
  assert.equal(res.statusCode, 200);
  const csp = res.headers["content-security-policy"];
  assert.match(csp, /script-src 'nonce-[A-Za-z0-9+/=]+'/);
  assert.ok(!/unsafe-inline|unsafe-eval|navigate-to/.test(csp));
  assert.match(csp, /form-action 'self'/);
});
