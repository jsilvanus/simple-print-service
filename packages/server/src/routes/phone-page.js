import { randomBytes } from "node:crypto";
import { HttpError } from "../errors.js";
import { signLeafletLink } from "../signing.js";
import { safeReturnUrl } from "../phone-return.js";

/** How long a signed PDF link from /download-link lasts (seconds). */
export const DOWNLOAD_LINK_SECONDS = 5 * 60;

/**
 * Renders the phone-first page (Finnish). Plain HTML and a small script, no build step. Every name
 * from the server is written with textContent, never innerHTML. The inline script and style carry
 * a per-response nonce, so the Content-Security-Policy can stay strict.
 * @param {{ voucherEnabled: boolean, uploadEnabled?: boolean, signedLinks: boolean, nonce: string }} options
 * @returns {string}
 */
export function renderPhonePage({ voucherEnabled, uploadEnabled = false, signedLinks, nonce }) {
  const voucherSection = voucherEnabled
    ? `
  <section id="voucher-section" class="panel" aria-labelledby="voucher-heading">
    <h2 id="voucher-heading">Kuponki</h2>
    <p class="muted" id="voucher-help">Kuponki antaa oikeuden tulostaa muitakin asiakirjoja. Kirjoita koodi ja PIN-koodi.</p>
    <form id="voucher-form" class="stack" aria-describedby="voucher-help">
      <div class="field">
        <label for="v-code">Kuponkikoodi</label>
        <input id="v-code" name="code" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" required>
      </div>
      <div class="field">
        <label for="v-pin">PIN-koodi</label>
        <input id="v-pin" name="pin" type="password" inputmode="numeric" autocomplete="off" required>
      </div>
      <button type="submit" class="primary">Ota kuponki käyttöön</button>
    </form>
    <p id="voucher-status" class="status" role="status" aria-live="polite"></p>
    <button type="button" id="voucher-forget" class="secondary" hidden>Poista kuponki tältä laitteelta</button>
  </section>`
    : "";

  // Hidden until a voucher is in use and the server reports upload on (GET /api/v1/vouchers/config).
  const uploadSection = uploadEnabled
    ? `
  <section id="upload-section" class="panel" aria-labelledby="upload-heading" hidden>
    <h2 id="upload-heading">Tulosta oma PDF</h2>
    <p class="muted" id="upload-help">Kuponkisi arkkimäärä riittää tähän tulostukseen. Valitse PDF-tiedosto, kappalemäärä ja väritulostus.</p>
    <form id="upload-form" class="stack" aria-describedby="upload-help">
      <div class="field">
        <label for="upload-file">PDF-tiedosto</label>
        <input id="upload-file" name="file" type="file" accept="application/pdf" required>
      </div>
      <div class="field">
        <label for="upload-copies">Kappaleita (enintään 10)</label>
        <select id="upload-copies" name="copies">${Array.from({ length: 10 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("")}</select>
      </div>
      <fieldset>
        <legend>Väritulostus</legend>
        <label class="radio"><input type="radio" name="upload-color" value="yes" checked> Kyllä, väritulostus</label>
        <label class="radio"><input type="radio" name="upload-color" value="no"> Ei, mustavalkoinen</label>
      </fieldset>
      <button type="submit" id="upload-submit" class="primary">Lähetä ja tulosta</button>
    </form>
    <p id="upload-status" class="status" role="status" aria-live="polite"></p>
  </section>`
    : "";

  return `<!doctype html>
<html lang="fi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Esitteiden itsetulostus</title>
<style nonce="${nonce}">
  :root { --fg: #1a1a1a; --bg: #ffffff; --accent: #0b4f8a; --accent-fg: #ffffff; --focus: #0b4f8a; --muted: #4a4a4a; --line: #6b6b6b; --danger: #8a1c1c; }
  :root.hc { --fg: #ffffff; --bg: #000000; --accent: #ffe600; --accent-fg: #000000; --focus: #00e5ff; --muted: #ffffff; --line: #ffffff; --danger: #ffb3b3; }
  html { font-size: 100%; }
  html.bt { font-size: 125%; }
  body { margin: 0; font: 1rem/1.5 system-ui, sans-serif; color: var(--fg); background: var(--bg); }
  main, header { max-width: 40rem; margin: 0 auto; padding: 12px 16px; }
  h1 { font-size: 1.5rem; margin: 8px 0; }
  h2 { font-size: 1.25rem; margin: 16px 0 8px; }
  h3 { font-size: 1.15rem; margin: 8px 0; }
  p { margin: 8px 0; }
  .muted { color: var(--muted); }
  [hidden] { display: none !important; }
  .visually-hidden { position: absolute !important; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  .skip { position: absolute; left: 8px; top: -100px; background: var(--accent); color: var(--accent-fg); padding: 8px 12px; border-radius: 6px; }
  .skip:focus { top: 8px; }
  button, a.button, a.link, input, select { font: inherit; color: var(--fg); min-height: 44px; min-width: 44px; box-sizing: border-box; }
  button, a.button { display: inline-flex; align-items: center; justify-content: center; padding: 8px 16px; border: 2px solid var(--accent); border-radius: 6px; background: var(--accent); color: var(--accent-fg); cursor: pointer; text-decoration: none; margin: 4px 4px 4px 0; }
  button.secondary { background: var(--bg); color: var(--fg); border-color: var(--fg); }
  button[aria-pressed="true"] { box-shadow: inset 0 0 0 3px var(--fg); }
  button:disabled { opacity: 0.55; cursor: not-allowed; }
  a.link { display: inline-flex; align-items: center; min-height: 44px; color: var(--fg); text-decoration: underline; }
  button:focus-visible, a:focus-visible, input:focus-visible, select:focus-visible, [tabindex]:focus-visible { outline: 4px solid var(--focus); outline-offset: 3px; }
  input, select { padding: 8px; border: 2px solid var(--line); border-radius: 6px; background: var(--bg); width: 100%; max-width: 24rem; }
  label { display: block; font-weight: 600; margin-bottom: 4px; }
  fieldset { border: 2px solid var(--line); border-radius: 6px; margin: 12px 0; padding: 8px 12px; }
  legend { font-weight: 600; padding: 0 4px; }
  .radio { display: flex; align-items: center; gap: 8px; min-height: 44px; }
  .radio input { width: 24px; height: 24px; }
  .toggles { display: flex; flex-wrap: wrap; gap: 8px; }
  .notice, .status { min-height: 1.5em; margin: 8px 0; }
  .panel { border-top: 2px solid var(--line); margin-top: 16px; padding-top: 8px; }
  .slide { border: 2px solid var(--line); border-radius: 8px; padding: 12px; }
  .slide img { display: block; width: 100%; max-width: 20rem; height: auto; margin: 0 auto 8px; border: 1px solid var(--line); }
  .controls { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 12px 0; flex-wrap: wrap; }
  .stack > * { margin-bottom: 12px; }
  .grid { list-style: none; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr)); gap: 12px; }
  .grid button { display: flex; flex-direction: column; align-items: stretch; width: 100%; background: var(--bg); color: var(--fg); border: 2px solid var(--line); padding: 8px; }
  .grid img { width: 100%; height: auto; border: 1px solid var(--line); }
  dialog { width: min(92vw, 30rem); border: 3px solid var(--fg); border-radius: 8px; background: var(--bg); color: var(--fg); padding: 16px; }
  dialog::backdrop { background: rgba(0, 0, 0, 0.6); }
  .buttons { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { animation: none !important; transition: none !important; scroll-behavior: auto !important; }
  }
</style>
</head>
<body data-signed-links="${signedLinks ? "yes" : "no"}">
<a class="skip" href="#main">Siirry sisältöön</a>
<header>
  <h1>Esitteiden itsetulostus</h1>
  <p><a id="return-link" class="button secondary" href="#" hidden>Takaisin</a></p>
  <div class="toggles" role="group" aria-label="Näkymän asetukset">
    <button type="button" id="tg-contrast" aria-pressed="false">Suuri kontrasti</button>
    <button type="button" id="tg-text" aria-pressed="false">Suuri teksti</button>
  </div>
</header>

<main id="main" tabindex="-1">
  <p id="notice" class="notice" role="status" aria-live="polite"></p>

  <section id="landing" aria-labelledby="landing-heading">
    <h2 id="landing-heading">Esitteet</h2>
    <p id="empty" class="muted" hidden>Tällä hetkellä ei ole esitteitä tulostettavaksi.</p>

    <div id="carousel" class="carousel" role="region" aria-roledescription="karuselli" aria-label="Esitteet, selaa nuolinäppäimillä tai painikkeilla">
      <div class="slide">
        <img id="slide-img" alt="Esitteen kansikuva" hidden>
        <h3 id="slide-title" tabindex="-1"></h3>
        <p id="slide-desc"></p>
      </div>
      <div class="controls">
        <button type="button" id="prev">Edellinen esite</button>
        <p id="slide-count" aria-live="polite" class="muted"></p>
        <button type="button" id="next">Seuraava esite</button>
      </div>
      <div>
        <button type="button" id="print-current" class="primary">Tulosta tämä esite</button>
        <a id="save-pdf" class="link" href="#" download>Tallenna PDF puhelimeen</a>
      </div>
      <p>
        <button type="button" id="autoplay" class="secondary" aria-pressed="false">Vaihda esitteitä automaattisesti: pois</button>
      </p>
    </div>

    <p>
      <button type="button" id="gallery-open" class="secondary" aria-expanded="false" aria-controls="gallery">Kaikki esitteet</button>
    </p>
  </section>

  <section id="gallery" aria-labelledby="gallery-heading" hidden>
    <h2 id="gallery-heading" tabindex="-1">Kaikki esitteet</h2>
    <ul id="gallery-list" class="grid"></ul>
    <p>
      <button type="button" id="gallery-back" class="secondary">Takaisin esitteisiin</button>
    </p>
  </section>
${voucherSection}${uploadSection}
</main>

<dialog id="print-dialog" aria-labelledby="print-heading">
  <form id="print-form" class="stack" novalidate>
    <h2 id="print-heading">Tulosta esite</h2>
    <p>Esite: <span id="print-title"></span></p>
    <div class="field">
      <label for="copies">Kappaleita (enintään 10)</label>
      <select id="copies" name="copies">
        <option value="1">1</option><option value="2">2</option><option value="3">3</option><option value="4">4</option><option value="5">5</option>
        <option value="6">6</option><option value="7">7</option><option value="8">8</option><option value="9">9</option><option value="10">10</option>
      </select>
    </div>
    <fieldset>
      <legend>Väritulostus</legend>
      <label class="radio"><input type="radio" name="color" value="yes" checked> Kyllä, väritulostus</label>
      <label class="radio"><input type="radio" name="color" value="no"> Ei, mustavalkoinen</label>
    </fieldset>
    <p id="print-result" class="status" role="status" aria-live="polite"></p>
    <div class="buttons">
      <button type="submit" id="print-submit" class="primary">Tulosta</button>
      <button type="button" id="print-cancel" class="secondary">Sulje</button>
    </div>
  </form>
</dialog>

<script nonce="${nonce}">
(() => {
  "use strict";
  // Inlined from src/phone-return.js (the same source the unit tests use).
  ${safeReturnUrl.toString()}
  const $ = (id) => document.getElementById(id);
  // The page may sit under a path prefix behind a proxy: API calls follow the page's own location.
  const BASE = location.pathname.replace(/\\/p\\/[^/]+\\/?$/, "");
  const API = BASE + "/api/v1";
  const SIGNED = document.body.dataset.signedLinks === "yes";
  const VOUCHERS = document.getElementById("voucher-section") !== null;
  const QUERY = new URLSearchParams(location.search);
  const KIOSK = QUERY.get("kiosk") === "1";
  // Deep link from Sissi: ?leaflet=<id> opens that leaflet's print dialog once the leaflets are loaded.
  // The id is only a lookup key; it is never written into HTML or a URL.
  const WANT_LEAFLET = QUERY.get("leaflet");
  // Where the Takaisin link and the kiosk idle return go. Invalid values are ignored.
  const RETURN = safeReturnUrl(QUERY.get("return"));
  const IDLE_MS = 60 * 1000;
  // After a print in kiosk mode with a return address, the reader gets 30 s to read the status.
  const RETURN_IDLE_MS = 30 * 1000;
  const AUTOPLAY_MS = 8 * 1000;
  const POLL_MS = 2 * 1000;
  const POLL_TRIES = 30;
  const VOUCHER_KEY = "sipsi.voucher";
  const STATUS_FI = { QUEUED: "jonossa", PRINTING: "tulostuu", DONE: "valmis", FAILED: "epäonnistui", CANCELLED: "peruttu" };
  const FINAL = ["DONE", "FAILED", "CANCELLED"];

  // Storage can be blocked (private modes, embedded views): keep the values in memory then.
  const memory = {};
  function storageGet(kind, key) {
    try { return window[kind].getItem(key); } catch (error) { return memory[kind + key] ?? null; }
  }
  function storageSet(kind, key, value) {
    try { window[kind].setItem(key, value); } catch (error) { memory[kind + key] = value; }
  }
  function storageRemove(kind, key) {
    try { window[kind].removeItem(key); } catch (error) { delete memory[kind + key]; }
  }

  function say(el, text) { el.textContent = text; }
  function notice(text) { say($("notice"), text); }

  async function api(path, options = {}) {
    const headers = {};
    let body;
    if (options.json !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(options.json);
    }
    const voucher = options.voucher ? storageGet("sessionStorage", VOUCHER_KEY) : null;
    if (voucher) headers["X-Voucher-Token"] = voucher;
    const res = await fetch(API + path, { method: options.method || "GET", headers, body, credentials: "same-origin", cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = new Error(data.error || "HTTP " + res.status);
      error.status = res.status;
      throw error;
    }
    return data;
  }

  /* ---- Accessibility toggles, remembered on this device ---- */
  function applyToggle(button, on, className) {
    document.documentElement.classList.toggle(className, on);
    button.setAttribute("aria-pressed", on ? "true" : "false");
  }
  const contrastButton = $("tg-contrast");
  const textButton = $("tg-text");
  applyToggle(contrastButton, storageGet("localStorage", "sipsi.contrast") === "1", "hc");
  applyToggle(textButton, storageGet("localStorage", "sipsi.bigText") === "1", "bt");
  contrastButton.addEventListener("click", () => {
    const on = !document.documentElement.classList.contains("hc");
    applyToggle(contrastButton, on, "hc");
    storageSet("localStorage", "sipsi.contrast", on ? "1" : "0");
  });
  textButton.addEventListener("click", () => {
    const on = !document.documentElement.classList.contains("bt");
    applyToggle(textButton, on, "bt");
    storageSet("localStorage", "sipsi.bigText", on ? "1" : "0");
  });

  /* ---- Landing: carousel ---- */
  let leaflets = [];
  let index = 0;
  let autoTimer = null;
  let autoOn = false;
  const autoButton = $("autoplay");

  function current() { return leaflets[index] || null; }

  function showSlide(i) {
    if (!leaflets.length) return;
    index = (i + leaflets.length) % leaflets.length;
    const leaflet = leaflets[index];
    const img = $("slide-img");
    if (leaflet.thumbnailUrl) {
      img.src = BASE + leaflet.thumbnailUrl;
      img.hidden = false;
    } else {
      img.removeAttribute("src");
      img.hidden = true;
    }
    say($("slide-title"), leaflet.title);
    say($("slide-desc"), leaflet.description || "");
    say($("slide-count"), "Esite " + (index + 1) + " / " + leaflets.length);
    const link = $("save-pdf");
    link.href = BASE + "/api/v1/leaflets/" + encodeURIComponent(leaflet.id) + "/pdf";
    link.setAttribute("download", leaflet.title + ".pdf");
  }

  function stopAuto() {
    clearInterval(autoTimer);
    autoTimer = null;
  }
  function startAuto() {
    stopAuto();
    if (autoOn && leaflets.length > 1) autoTimer = setInterval(() => showSlide(index + 1), AUTOPLAY_MS);
  }
  function setAuto(on) {
    autoOn = on;
    autoButton.setAttribute("aria-pressed", on ? "true" : "false");
    say(autoButton, on ? "Vaihda esitteitä automaattisesti: päällä" : "Vaihda esitteitä automaattisesti: pois");
    startAuto();
  }
  autoButton.addEventListener("click", () => setAuto(!autoOn));
  // Auto-advance pauses while the reader is inside the carousel or has a dialog open.
  const carousel = $("carousel");
  carousel.addEventListener("pointerenter", stopAuto);
  carousel.addEventListener("pointerleave", startAuto);
  carousel.addEventListener("focusin", stopAuto);
  carousel.addEventListener("focusout", startAuto);
  carousel.addEventListener("keydown", (event) => {
    if (event.key === "ArrowRight") { event.preventDefault(); showSlide(index + 1); }
    if (event.key === "ArrowLeft") { event.preventDefault(); showSlide(index - 1); }
  });
  $("prev").addEventListener("click", () => showSlide(index - 1));
  $("next").addEventListener("click", () => showSlide(index + 1));
  $("print-current").addEventListener("click", () => { if (current()) openPrint(current()); });

  $("save-pdf").addEventListener("click", async (event) => {
    if (!SIGNED || !current()) return;
    event.preventDefault();
    try {
      const { url } = await api("/phone/leaflets/" + encodeURIComponent(current().id) + "/download-link");
      const link = document.createElement("a");
      link.href = BASE + url;
      link.setAttribute("download", current().title + ".pdf");
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (error) {
      notice("PDF-tiedostoa ei voitu hakea. Yritä hetken kuluttua uudelleen.");
    }
  });

  /* ---- Gallery ---- */
  const gallery = $("gallery");
  const landing = $("landing");
  const galleryOpen = $("gallery-open");

  function showLanding(i) {
    gallery.hidden = true;
    landing.hidden = false;
    galleryOpen.setAttribute("aria-expanded", "false");
    if (typeof i === "number") showSlide(i);
  }

  function renderGallery() {
    const list = $("gallery-list");
    list.textContent = "";
    leaflets.forEach((leaflet, i) => {
      const li = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("aria-label", "Avaa esite: " + leaflet.title);
      if (leaflet.thumbnailUrl) {
        const img = document.createElement("img");
        img.src = BASE + leaflet.thumbnailUrl;
        img.alt = "";
        img.loading = "lazy";
        button.appendChild(img);
      }
      const span = document.createElement("span");
      span.textContent = leaflet.title;
      button.appendChild(span);
      button.addEventListener("click", () => showLanding(i));
      li.appendChild(button);
      list.appendChild(li);
    });
  }

  galleryOpen.addEventListener("click", () => {
    landing.hidden = true;
    gallery.hidden = false;
    galleryOpen.setAttribute("aria-expanded", "true");
    $("gallery-heading").focus();
  });
  $("gallery-back").addEventListener("click", () => {
    showLanding();
    galleryOpen.focus();
  });

  /* ---- Print dialog ---- */
  // Set up below when vouchers are enabled; a no-op otherwise.
  let refreshVoucherState = () => {};
  // Set up below when uploads are enabled; a no-op otherwise.
  let refreshUpload = () => {};
  const dialog = $("print-dialog");
  const form = $("print-form");
  const result = $("print-result");
  let printing = null;
  let pollRun = 0;
  let printedInKiosk = false;

  // Sissi deep link: jump to the leaflet and open its print dialog. Unknown or inactive ids get a
  // polite message and the normal landing view (the list holds active leaflets only).
  function openDeepLink(wanted) {
    const i = leaflets.findIndex((leaflet) => String(leaflet.id) === wanted);
    if (i < 0) {
      notice("Esitettä ei löytynyt");
      return;
    }
    showSlide(i);
    openPrint(leaflets[i]);
    say(result, "Esite valittu: " + leaflets[i].title + ". Valitse kappalemäärä ja tulosta.");
  }

  function openPrint(leaflet) {
    printing = leaflet;
    pollRun += 1;
    say($("print-title"), leaflet.title);
    $("copies").value = "1";
    form.elements.color[0].checked = true;
    say(result, "");
    $("print-submit").disabled = false;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    $("copies").focus();
  }

  function closePrint() {
    pollRun += 1;
    if (typeof dialog.close === "function") dialog.close();
    else dialog.removeAttribute("open");
  }

  $("print-cancel").addEventListener("click", closePrint);

  function printError(error) {
    if (error.status === 429) return "Tulostusraja on täynnä tai pyyntöjä on liikaa. Yritä hetken kuluttua uudelleen.";
    if (error.status === 401) return "Istunto on vanhentunut. Lataa sivu uudelleen.";
    if (error.status === 400) return "Tulostusta ei voitu lähettää. Päivitä sivu ja yritä uudelleen.";
    return "Tulostus ei onnistunut. Yritä uudelleen.";
  }

  /** Shows a job's status in the out element until it is final, the caller moves on (isCurrent turns false) or the tries run out. */
  async function watchJob(id, isCurrent, out, tries = 0) {
    if (!isCurrent() || tries >= POLL_TRIES) return;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    if (!isCurrent()) return;
    try {
      const job = await api("/jobs/" + encodeURIComponent(id));
      if (!isCurrent()) return;
      say(out, "Tulostustyön tila: " + (STATUS_FI[job.status] || job.status) + ".");
      if (FINAL.includes(job.status)) return;
    } catch (error) {
      if (isCurrent()) say(out, printError(error));
      return;
    }
    watchJob(id, isCurrent, out, tries + 1);
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!printing) return;
    const copies = Number($("copies").value);
    const color = form.elements.color.value === "yes";
    const run = ++pollRun;
    $("print-submit").disabled = true;
    say(result, "Lähetetään tulostustyötä.");
    try {
      const job = await api("/jobs", { method: "POST", json: { leafletId: printing.id, copies, color }, voucher: true });
      if (run !== pollRun) return;
      say(result, "Tulostustyö on lähetetty. Tila: " + (STATUS_FI[job.status] || job.status) + ".");
      watchJob(job.id, () => run === pollRun, result);
      if (KIOSK && RETURN) {
        printedInKiosk = true;
        resetIdle();
      }
    } catch (error) {
      if (run !== pollRun) return;
      if (error.status === 401 && storageGet("sessionStorage", VOUCHER_KEY)) {
        storageRemove("sessionStorage", VOUCHER_KEY);
        refreshVoucherState();
        say(result, "Kupongin tunnistus ei onnistunut, joten kuponkia ei käytetä. Ota kuponki uudelleen käyttöön tai lataa sivu.");
      } else {
        say(result, printError(error));
      }
    } finally {
      if (run === pollRun) $("print-submit").disabled = false;
    }
  });

  /* ---- Voucher (only when the server has vouchers enabled) ---- */
  if (VOUCHERS) {
    const vForm = $("voucher-form");
    const vStatus = $("voucher-status");
    const vForget = $("voucher-forget");

    refreshVoucherState = (sheetsLeft) => {
      const active = storageGet("sessionStorage", VOUCHER_KEY) !== null;
      vForget.hidden = !active;
      if (!active) say(vStatus, "");
      else if (typeof sheetsLeft === "number") say(vStatus, "Kuponki on käytössä. Arkkeja jäljellä: " + sheetsLeft + ".");
      else say(vStatus, "Kuponki on käytössä.");
      refreshUpload();
    };

    vForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const code = $("v-code").value.trim();
      const pin = $("v-pin").value.trim();
      if (!code || !pin) {
        say(vStatus, "Kirjoita kuponkikoodi ja PIN-koodi.");
        return;
      }
      say(vStatus, "Tarkistetaan kuponkia.");
      try {
        const data = await api("/vouchers/redeem", { method: "POST", json: { code, pin } });
        storageSet("sessionStorage", VOUCHER_KEY, data.token);
        $("v-pin").value = "";
        refreshVoucherState(data.sheetsLeft);
      } catch (error) {
        $("v-pin").value = "";
        say(vStatus, error.status === 401
          ? "Koodi tai PIN-koodi ei kelpaa. Tarkista ne ja yritä uudelleen."
          : "Kuponkia ei voitu tarkistaa. Yritä hetken kuluttua uudelleen.");
      }
    });

    vForget.addEventListener("click", () => {
      storageRemove("sessionStorage", VOUCHER_KEY);
      refreshVoucherState();
      say(vStatus, "Kuponki poistettiin tältä laitteelta.");
    });
    refreshVoucherState();
  }

  /* ---- Voucher PDF upload (only when the server has it on; shown while a voucher is in use) ---- */
  if (document.getElementById("upload-section") !== null) {
    const section = $("upload-section");
    const uForm = $("upload-form");
    const uFile = $("upload-file");
    const uSubmit = $("upload-submit");
    const uStatus = $("upload-status");
    let uploadAllowed = false;
    let uploadRun = 0;

    refreshUpload = () => {
      section.hidden = !(uploadAllowed && storageGet("sessionStorage", VOUCHER_KEY) !== null);
    };

    function uploadError(status) {
      if (status === 413) return "Tiedosto on liian suuri. Valitse pienempi PDF-tiedosto.";
      if (status === 400) return "Tiedostoa ei voitu tulostaa. Tarkista, että valitsit PDF-tiedoston ja että sillä on sallittu määrä sivuja.";
      if (status === 403) return "Kupongilla ei ole tarpeeksi arkkeja tähän tulostukseen.";
      if (status === 429) return printError({ status: 429 });
      if (status === 401) return "Kuponki on vanhentunut. Ota kuponki uudelleen käyttöön.";
      return "Tulostus ei onnistunut. Yritä uudelleen.";
    }

    uForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const token = storageGet("sessionStorage", VOUCHER_KEY);
      if (!token) {
        say(uStatus, "Ota ensin kuponki käyttöön.");
        return;
      }
      const file = uFile.files && uFile.files[0];
      if (!file) {
        say(uStatus, "Valitse PDF-tiedosto.");
        return;
      }
      const run = ++uploadRun;
      const copies = $("upload-copies").value;
      const color = document.querySelector('input[name="upload-color"]:checked').value === "yes";
      // The browser's file name is not sent: the server stores nothing about the file but its bytes.
      const body = new FormData();
      body.append("file", file, "upload.pdf");

      const xhr = new XMLHttpRequest();
      xhr.open("POST", API + "/vouchers/print?copies=" + encodeURIComponent(copies) + "&color=" + (color ? "true" : "false"));
      xhr.responseType = "json";
      xhr.setRequestHeader("X-Voucher-Token", token);
      uSubmit.disabled = true;
      say(uStatus, "Lähetetään tiedostoa.");
      let shown = 0;
      xhr.upload.addEventListener("progress", (event) => {
        if (run !== uploadRun || !event.lengthComputable || !event.total) return;
        const step = Math.floor((event.loaded / event.total) * 4) * 25;
        if (step > shown && step < 100) {
          shown = step;
          say(uStatus, "Lähetetään tiedostoa: " + step + " %.");
        }
      });
      xhr.addEventListener("load", () => {
        if (run === uploadRun) uSubmit.disabled = false;
        if (run !== uploadRun) return;
        if (xhr.status === 201) {
          const job = xhr.response || {};
          uFile.value = "";
          say(uStatus, "Tulostustyö on lähetetty. Tila: " + (STATUS_FI[job.status] || job.status) + ".");
          watchJob(job.id, () => run === uploadRun, uStatus);
          return;
        }
        if (xhr.status === 401) {
          storageRemove("sessionStorage", VOUCHER_KEY);
          refreshVoucherState();
        }
        say(uStatus, uploadError(xhr.status));
      });
      xhr.addEventListener("error", () => {
        if (run === uploadRun) {
          uSubmit.disabled = false;
          say(uStatus, "Yhteys katkesi. Yritä uudelleen.");
        }
      });
      xhr.send(body);
    });

    // Feature switch from the server; the section stays hidden if the request fails.
    api("/vouchers/config")
      .then((config) => {
        uploadAllowed = config.upload === true;
        refreshUpload();
      })
      .catch(() => {});
  }

  /* ---- Kiosk mode: 60 s without interaction returns the landing view to its start (or to the return address) ---- */
  let idleTimer = null;
  // With a valid return address the idle reset goes back to it (the kiosk's caller), else to the first leaflet.
  function kioskReset() {
    if (RETURN) {
      location.assign(RETURN);
      return;
    }
    if (dialog.open) closePrint();
    showLanding(0);
    setAuto(false);
    notice("Näkymä palautettiin alkuun.");
  }
  function resetIdle() {
    if (!KIOSK) return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(kioskReset, printedInKiosk ? RETURN_IDLE_MS : IDLE_MS);
  }
  if (KIOSK) {
    ["pointerdown", "keydown", "touchstart", "input"].forEach((type) => document.addEventListener(type, resetIdle, { passive: true }));
    resetIdle();
  }
  if (RETURN) {
    const returnLink = $("return-link");
    returnLink.href = RETURN;
    returnLink.hidden = false;
  }

  /* ---- Start ---- */
  async function start() {
    try {
      const data = await api("/leaflets");
      leaflets = data.items || [];
    } catch (error) {
      notice("Esitteitä ei voitu ladata. Lataa sivu uudelleen.");
      return;
    }
    $("empty").hidden = leaflets.length > 0;
    if (leaflets.length) showSlide(0);
    renderGallery();
    if (WANT_LEAFLET) openDeepLink(WANT_LEAFLET);
    if (!leaflets.length) {
      $("print-current").disabled = true;
      $("prev").disabled = true;
      $("next").disabled = true;
      $("save-pdf").hidden = true;
      $("gallery-open").disabled = true;
    }
  }
  start();
})();
</script>
</body>
</html>
`;
}

/**
 * GET /p/<token> (the sticker page) and the phone download link. The sticker page checks the token,
 * sets the phone session and serves the page; a wrong or rotated token answers 404.
 * @param {import("fastify").FastifyInstance} app
 * @param {{
 *   stickers: ReturnType<import("../settings.js").createStickerStore>,
 *   sessions: ReturnType<import("../phone-session.js").createPhoneSessions>,
 *   scopeOf: (request: import("fastify").FastifyRequest) => Promise<string>,
 *   store: { isActive: (id: string) => Promise<boolean> },
 *   linkSecret: string | null,
 *   voucherEnabled: boolean,
 *   uploadEnabled?: boolean,
 * }} deps
 */
export function registerPhoneRoutes(app, { stickers, sessions, scopeOf, store, linkSecret, voucherEnabled, uploadEnabled = false }) {
  app.get("/p/:token", async (request, reply) => {
    if (!(await stickers.matches(request.params.token))) throw new HttpError(404, "not found");
    const session = await sessions.issue();
    const nonce = randomBytes(16).toString("base64");
    const policy = [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      `style-src 'nonce-${nonce}'`,
      "img-src 'self'",
      "connect-src 'self'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; ");
    if (session) reply.header("set-cookie", session.setCookie);
    return reply
      .header("Cache-Control", "no-store")
      .header("Referrer-Policy", "no-referrer")
      .header("Content-Security-Policy", policy)
      .type("text/html; charset=utf-8")
      .send(renderPhonePage({ voucherEnabled, uploadEnabled, signedLinks: Boolean(linkSecret), nonce }));
  });

  // Signed download link for the phone's "Save PDF" button. Needs a phone session or device token,
  // and an active leaflet. Without SIPSI_LINK_SECRET the route is off.
  app.get("/api/v1/phone/leaflets/:id/download-link", async (request) => {
    await scopeOf(request);
    if (!linkSecret) throw new HttpError(404, "not found");
    if (!(await store.isActive(request.params.id))) throw new HttpError(404, "leaflet is not available");
    const expires = Math.floor(Date.now() / 1000) + DOWNLOAD_LINK_SECONDS;
    const sig = signLeafletLink(linkSecret, request.params.id, expires);
    return {
      url: `/api/v1/signed/leaflets/${encodeURIComponent(request.params.id)}?exp=${expires}&sig=${sig}`,
      expiresAt: new Date(expires * 1000).toISOString(),
    };
  });
}
