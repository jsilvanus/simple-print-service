import { test } from "node:test";
import assert from "node:assert/strict";
import { fakePdf, makeTestApp, multipartFile } from "./helpers.js";
import { signLeafletLink } from "../src/signing.js";
import { safeReturnUrl } from "../src/phone-return.js";
import { renderPhonePage } from "../src/routes/phone-page.js";
import { ROTATE_MS, TURN_MS } from "../src/phone-carousel.js";
import vm from "node:vm";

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

test("the landing view has the heading count, the dots, the carousel and the gallery button", async () => {
  const { html } = await pageFor();
  assert.match(html, /<h2 id="landing-heading">Esitteet<span id="slide-count" aria-live="polite"><\/span><\/h2>/, "heading carries the live count");
  assert.ok(!html.includes('<p id="slide-count"'), "the separate count paragraph is gone");
  assert.match(html, /<div id="dots" class="dots" role="group" aria-label="Valitse esite" hidden><\/div>/, "dots are built by the script");
  assert.match(html, /<div id="carousel" class="carousel" role="region" aria-roledescription="karuselli"/);
  assert.match(html, /<button type="button" id="gallery-open" class="secondary" aria-expanded="false" aria-controls="gallery">Kaikki esitteet<\/button>/);
  assert.match(html, /<section id="gallery" aria-labelledby="gallery-heading" hidden>/);
  assert.match(html, /<button type="button" id="tg-contrast" aria-pressed="false">Suuri kontrasti<\/button>/);
  assert.match(html, /<button type="button" id="tg-text" aria-pressed="false">Suuri teksti<\/button>/);
});

test("Edellinen and Seuraava share one non-wrapping row, with esite in their names", async () => {
  const { html } = await pageFor();
  assert.match(
    html,
    /<div class="nav-row" role="group" aria-label="Selaa esitteitä">\s*<button type="button" id="prev" class="nav" aria-label="Edellinen esite"><span aria-hidden="true">‹<\/span> Edellinen<\/button>\s*<button type="button" id="next" class="nav" aria-label="Seuraava esite">Seuraava <span aria-hidden="true">›<\/span><\/button>\s*<\/div>/,
  );
  assert.match(html, /\.nav-row \{ display: flex; flex-wrap: nowrap;/, "the row never wraps");
  assert.match(html, /\.nav-row > button\.nav \{ flex: 1 1 0; min-width: 0;/, "two equal buttons; text may wrap inside them");
});

test("the rotation toggle is a symbolic play/pause button with a fixed name, and the page indicator is silent by default", async () => {
  const { html } = await pageFor();
  assert.match(html, /<button type="button" id="rotate" class="icon-toggle" aria-pressed="true" aria-label="Sivujen kierto päällä\/pois"/);
  assert.match(html, /<use id="rotate-icon" href="#i-pause"\/>/);
  assert.match(html, /<symbol id="i-play"/);
  assert.match(html, /<symbol id="i-pause"/);
  assert.match(html, /<p id="page-indicator" class="muted" aria-live="off" hidden><\/p>/);
  assert.ok(!html.includes("Vaihda esitteitä automaattisesti"), "the auto-advance button is gone");
  assert.ok(!/autoplay|AUTOPLAY/.test(html), "no leaflet auto-advance logic");
  assert.ok(!html.includes('aria-label="Sivujen kierto päällä/pois" aria-pressed'), "the state is aria-pressed, not the label");
});

test("the print button is full width, large and directly below the carousel row, with save PDF quiet below it", async () => {
  const { html } = await pageFor();
  assert.match(html, /<button type="button" id="print-current" class="primary wide">Tulosta tämä esite<\/button>/);
  assert.match(html, /button\.wide \{ display: flex; width: 100%; min-height: 56px; font-size: 1\.25rem;/);
  const row = html.indexOf('class="nav-row"');
  const print = html.indexOf('id="print-current"');
  const save = html.indexOf('id="save-pdf"');
  assert.ok(row < print && print < save, "row, then print, then save PDF");
});

test("the wave and reduced motion toggles are in the header, persisted, and waves give way to high contrast", async () => {
  const { html } = await pageFor();
  assert.match(html, /<button type="button" id="tg-motion" aria-pressed="false">Vähennä liikettä<\/button>/);
  assert.match(html, /<button type="button" id="tg-waves" aria-pressed="false" aria-describedby="waves-note">Aaltotausta<\/button>/);
  assert.match(html, /<p id="waves-note" class="muted note" hidden>/, "the note says why waves are off under high contrast");
  assert.match(html, /"sipsi\.reduceMotion"/);
  assert.match(html, /"sipsi\.waves"/);
  assert.match(html, /prefers-reduced-motion: reduce\)"\)/, "default from the OS setting");
  assert.match(html, /html\.waves:not\(\.hc\) body/, "waves are hidden under high contrast");
  assert.match(html, /wavesButton\.disabled = hc;/);
  assert.match(html, /html\.rm \*/, "the reduce class switches motion off");
  assert.match(html, /@media \(prefers-reduced-motion: reduce\)/, "the media query rule stays");
  assert.match(html, /const ROTATE_MS = 4000;/);
  assert.match(html, /const TURN_MS = 500;/);
  assert.match(html, /\/api\/v1\/leaflets\/" \+ encodeURIComponent\(leaflet\.id\) \+ "\/pages\/" \+ n \+ "\/image"/, "page images from the page-image route");
  assert.match(html, /slideImg\.dataset\.fallback === "1"/, "a failed page falls back to the thumbnail");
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

test("the voucher form is in a dialog opened from a muted icon at the bottom, only when vouchers are enabled", async () => {
  const off = await pageFor();
  assert.ok(!off.html.includes('id="voucher-section"'));
  assert.ok(!off.html.includes('id="voucher-open"'), "no trigger without vouchers");
  assert.ok(!off.html.includes('id="voucher-dialog"'));
  const offMarkup = off.html.slice(0, off.html.indexOf("<script"));
  assert.ok(!/kuponki|voucher/i.test(offMarkup), "no voucher text in the markup without vouchers");

  const on = await pageFor({ voucherSecret: "voucher-test-secret-0123456789abcdef" });
  assert.match(on.html, /<footer class="foot">\s*<button type="button" id="voucher-open" class="icon-button" aria-label="Kuponki" title="Kuponki" aria-haspopup="dialog"><svg class="icon" aria-hidden="true" focusable="false"><use href="#i-ticket"\/><\/svg><\/button>\s*<\/footer>/);
  assert.match(on.html, /<symbol id="i-ticket"/, "the ticket symbol");
  assert.match(on.html, /<dialog id="voucher-dialog" aria-labelledby="voucher-heading">/);
  assert.match(on.html, /<section id="voucher-section" aria-labelledby="voucher-heading">/);
  assert.match(on.html, /<label for="v-code">Kuponkikoodi<\/label>/);
  assert.match(on.html, /<label for="v-pin">PIN-koodi<\/label>/);
  assert.match(on.html, /<input id="v-pin" name="pin" type="password" inputmode="numeric"/);

  // No visible voucher section in the page body: everything voucher-related sits in the dialog or the footer.
  const body = on.html.slice(on.html.indexOf("<main"), on.html.indexOf("</main>"));
  assert.ok(!/voucher|kuponki/i.test(body), "the main content has no voucher section or text");
  const dialogAt = on.html.indexOf('<dialog id="voucher-dialog"');
  const sectionAt = on.html.indexOf('id="voucher-section"');
  const closeAt = on.html.indexOf("</dialog>", dialogAt);
  assert.ok(dialogAt < sectionAt && sectionAt < closeAt, "the form is inside the voucher dialog");
  assert.ok(on.html.indexOf("</main>") < on.html.indexOf('id="voucher-open"'), "the trigger is at the bottom, after the main content");
});

test("the PDF upload sits in the voucher dialog and is rendered only with a voucher", () => {
  const withBoth = renderPhonePage({ voucherEnabled: true, uploadEnabled: true, signedLinks: false, nonce: "n" });
  assert.match(withBoth, /<section id="upload-section" class="panel" aria-labelledby="upload-heading" hidden>/);
  assert.ok(withBoth.indexOf('<dialog id="voucher-dialog"') < withBoth.indexOf('id="upload-section"'), "inside the dialog");
  const uploadOnly = renderPhonePage({ voucherEnabled: false, uploadEnabled: true, signedLinks: false, nonce: "n" });
  assert.ok(!uploadOnly.includes('id="upload-section"'), "no upload without a voucher");
  assert.ok(!uploadOnly.includes('id="voucher-open"'));
});

test("the script compiles for every combination of voucher, upload and signed links", () => {
  for (const voucherEnabled of [false, true]) {
    for (const uploadEnabled of [false, true]) {
      for (const signedLinks of [false, true]) {
        const html = renderPhonePage({ voucherEnabled, uploadEnabled, signedLinks, nonce: "abc123" });
        const script = html.match(/<script nonce="abc123">([\s\S]*?)<\/script>/)[1];
        assert.doesNotThrow(() => new vm.Script(script), `voucher ${voucherEnabled}, upload ${uploadEnabled}, signed ${signedLinks}`);
        assert.ok(!/\$\{|`/.test(script), "no template leftovers in the script");
      }
    }
  }
});

test("the CSP allows data: images for the wave background and nothing else new", async () => {
  const { app, token } = await pageFor();
  const res = await app.inject({ method: "GET", url: `/p/${token}` });
  const csp = res.headers["content-security-policy"];
  assert.match(csp, /img-src 'self' data:/);
  assert.match(csp, /connect-src 'self'/);
  assert.ok(!/script-src[^;]*data:/.test(csp), "no data: scripts");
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
