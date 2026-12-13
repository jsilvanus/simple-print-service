/**
 * The admin screen for print devices: one plain HTML page with a small script, no build step.
 * The page itself holds no data; every call goes to /api/v1/admin/devices, which asks the admin check.
 * Names from the server are written with textContent, never innerHTML.
 */
const PAGE = `<!doctype html>
<html lang="fi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>SiPSi hallinta</title>
<style>
  :root { --fg: #1a1a1a; --bg: #ffffff; --accent: #0b4f8a; --danger: #9b1c1c; --muted: #555; }
  @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --fg: #f2f2f2; --bg: #161616; --accent: #7ab8ff; --danger: #ff8a8a; --muted: #b5b5b5; } }
  :root[data-theme="dark"] { --fg: #f2f2f2; --bg: #161616; --accent: #7ab8ff; --danger: #ff8a8a; --muted: #b5b5b5; }
  body { margin: 0; padding: 16px; font: 16px/1.5 system-ui, sans-serif; color: var(--fg); background: var(--bg); }
  main { max-width: 960px; margin: 0 auto; }
  h1 { font-size: 1.5rem; }
  h2 { font-size: 1.15rem; margin-top: 2rem; }
  button { font: inherit; padding: 8px 14px; border-radius: 6px; border: 2px solid var(--accent); background: var(--accent); color: var(--bg); cursor: pointer; }
  button.secondary { background: transparent; color: var(--accent); }
  button.danger { background: transparent; color: var(--danger); border-color: var(--danger); }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
  input, select, textarea { font: inherit; padding: 8px; border: 2px solid var(--muted); border-radius: 6px; max-width: 100%; color: var(--fg); background: var(--bg); }
  input[type="text"], input:not([type]) { min-width: 16rem; }
  textarea { min-width: 16rem; width: 100%; box-sizing: border-box; }
  .wide { overflow-x: auto; }
  img.thumb { display: block; width: 60px; height: auto; border: 1px solid var(--muted); border-radius: 3px; }
  .actions button { margin: 2px 4px 2px 0; }
  .field { margin-bottom: 12px; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th, td { text-align: left; padding: 8px; border-bottom: 1px solid var(--muted); vertical-align: top; }
  .muted { color: var(--muted); }
  .warn { color: var(--danger); font-weight: 600; }
  .more { margin-top: 12px; }
  .token { font-family: ui-monospace, monospace; word-break: break-all; padding: 12px; border: 2px dashed var(--accent); border-radius: 6px; margin-top: 8px; }
  .status { min-height: 1.5em; margin-top: 8px; }
</style>
</head>
<body>
<main>
  <h1>Tulostuslaitteet</h1>
  <p class="muted">Laitteen tunnus näytetään vain kerran, kun se luodaan. Laitteen agentti tarvitsee sen asetukseksi <code>SIPSI_DEVICE_TOKEN</code>.</p>

  <form id="create">
    <label for="name">Laitteen nimi</label><br>
    <input id="name" name="name" maxlength="64" required autocomplete="off">
    <button type="submit">Luo tunnus</button>
  </form>
  <div id="created" role="status" aria-live="polite"></div>

  <h2>Laitteet</h2>
  <div id="status" class="status" role="status" aria-live="polite"></div>
  <table>
    <thead><tr><th scope="col">Nimi</th><th scope="col">Tila</th><th scope="col">Viimeksi nähty</th><th scope="col"><span class="muted">Toiminnot</span></th></tr></thead>
    <tbody id="devices"></tbody>
  </table>

  <section aria-labelledby="sticker-heading">
    <h2 id="sticker-heading">Tarra</h2>
    <p class="muted">Tarran osoite avaa puhelimen tulostussivun. Tee tarrasta QR-koodi tästä osoitteesta millä tahansa QR-koodigeneraattorilla ja kiinnitä se paikalle. Jos osoite vuotaa, vaihda se: vanha osoite lakkaa toimimasta heti ja puhelimien istunnot päättyvät.</p>
    <div class="field">
      <label for="sticker-url">Tarran osoite</label><br>
      <input id="sticker-url" type="text" readonly autocomplete="off" spellcheck="false">
    </div>
    <button type="button" id="sticker-copy" class="secondary">Kopioi osoite</button>
    <button type="button" id="sticker-rotate" class="danger">Vaihda osoite</button>
    <div id="sticker-status" class="status" role="status" aria-live="polite"></div>
  </section>

  <section aria-labelledby="limits-heading">
    <h2 id="limits-heading">Rajat</h2>
    <p class="muted">Arkkia tunnissa. Puhelin: yksi puhelinistunto. Laite: tabletti tai kioski. Palvelu: yksi palvelutunnus (oma raja voidaan antaa alla). Palvelut yhteensä: kaikki palvelut yhteensä, ja loput koko printterin rajasta jäävät puhelimille. Koko printteri: kaikki yhteensä. Arvo 0 pysäyttää tulostuksen kyseiseltä osalta.</p>
    <form id="limits-form" aria-labelledby="limits-heading">
      <div class="field">
        <label for="lim-phone">Puhelin, arkkia tunnissa</label><br>
        <input id="lim-phone" name="phonePerHour" type="number" min="0" max="10000" step="1" required>
      </div>
      <div class="field">
        <label for="lim-device">Laite, arkkia tunnissa</label><br>
        <input id="lim-device" name="devicePerHour" type="number" min="0" max="10000" step="1" required>
      </div>
      <div class="field">
        <label for="lim-global">Koko printteri, arkkia tunnissa</label><br>
        <input id="lim-global" name="globalPerHour" type="number" min="0" max="10000" step="1" required>
      </div>
      <div class="field">
        <label for="lim-svc-hour">Palvelu (kukin tunnus), arkkia tunnissa</label><br>
        <input id="lim-svc-hour" name="servicePerHour" type="number" min="0" max="10000" step="1" required>
      </div>
      <div class="field">
        <label for="lim-svc-day">Palvelu (kukin tunnus), arkkia vuorokaudessa</label><br>
        <input id="lim-svc-day" name="servicePerDay" type="number" min="0" max="10000" step="1" required>
      </div>
      <div class="field">
        <label for="lim-svc-total">Kaikki palvelut yhteensä, arkkia tunnissa</label><br>
        <input id="lim-svc-total" name="serviceTotalPerHour" type="number" min="0" max="10000" step="1" required>
      </div>
      <button type="submit">Tallenna rajat</button>
    </form>
    <div id="limits-status" class="status" role="status" aria-live="polite"></div>
  </section>

  <section aria-labelledby="services-heading">
    <h2 id="services-heading">Palvelut</h2>
    <p class="muted">Palvelutunnukset (Tunnus, client_credentials) tulostavat ilman henkilöä. Ne näkyvät tässä, kun ne ovat tulostaneet tai yrittäneet tulostaa. Arkkimäärät ovat arkkia tunnissa ja viimeiset 24 tuntia.</p>
    <p id="services-kill" class="warn" role="status" aria-live="polite"></p>
    <div class="wide">
      <table>
        <caption class="muted" style="text-align: left;">Palvelutunnukset</caption>
        <thead><tr>
          <th scope="col">Tunnus</th>
          <th scope="col">Viimeisin työ</th>
          <th scope="col">Arkkia tunnissa</th>
          <th scope="col">Arkkia 24 h</th>
          <th scope="col">Hylätyt 24 h</th>
          <th scope="col">Rajat tunnissa / vuorokaudessa</th>
          <th scope="col"><span class="muted">Toiminnot</span></th>
        </tr></thead>
        <tbody id="services"></tbody>
      </table>
    </div>
    <form id="services-limits-form" aria-labelledby="services-limits-heading">
      <h3 id="services-limits-heading" style="font-size: 1rem; margin: 16px 0 8px;">Rajat palvelutunnukselle</h3>
      <p class="muted">Tyhjä kenttä poistaa oman rajan, jolloin käytetään yleistä rajaa.</p>
      <div class="field">
        <label for="svc-id">Palvelutunnus</label><br>
        <input id="svc-id" type="text" required maxlength="128" autocomplete="off" spellcheck="false">
      </div>
      <div class="field">
        <label for="svc-hour">Arkkia tunnissa</label><br>
        <input id="svc-hour" type="number" min="0" max="10000" step="1">
      </div>
      <div class="field">
        <label for="svc-day">Arkkia vuorokaudessa</label><br>
        <input id="svc-day" type="number" min="0" max="10000" step="1">
      </div>
      <button type="submit">Tallenna palvelun rajat</button>
    </form>
    <div id="services-status" class="status" role="status" aria-live="polite"></div>
  </section>

  <section aria-labelledby="leaflets-heading">
    <h2 id="leaflets-heading">Esitteet</h2>
    <p class="muted">Järjestys näkyy kansiossa sellaisena kuin se on tässä. Ylin esite on ensimmäinen. Pois käytöstä olevat esitteet eivät näy tulostajille.</p>

    <form id="leaflet-create" aria-labelledby="leaflet-create-heading">
      <h3 id="leaflet-create-heading" style="font-size: 1rem; margin: 0 0 8px;">Uusi esite</h3>
      <div class="field">
        <label for="lf-title">Nimi</label><br>
        <input id="lf-title" name="title" type="text" maxlength="200" required autocomplete="off">
      </div>
      <div class="field">
        <label for="lf-description">Kuvaus</label><br>
        <textarea id="lf-description" name="description" rows="2" maxlength="2000"></textarea>
      </div>
      <div class="field">
        <label for="lf-sides">Tulostustapa</label><br>
        <select id="lf-sides" name="sides">
          <option value="one-sided">Yksipuolinen</option>
          <option value="two-sided-long-edge">Kaksipuolinen, pitkä reuna</option>
          <option value="two-sided-short-edge">Kaksipuolinen, lyhyt reuna</option>
        </select>
      </div>
      <button type="submit">Luo esite</button>
    </form>

    <div id="leaflet-status" class="status" role="status" aria-live="polite"></div>
    <div class="wide">
      <table>
        <caption class="muted" style="text-align: left;">Esitteet järjestyksessä</caption>
        <thead><tr>
          <th scope="col">Kansikuva</th>
          <th scope="col">Nimi</th>
          <th scope="col">Tila</th>
          <th scope="col">Sivuja</th>
          <th scope="col">PDF</th>
          <th scope="col">Palveluille</th>
          <th scope="col"><span class="muted">Toiminnot</span></th>
        </tr></thead>
        <tbody id="leaflets"></tbody>
      </table>
    </div>
  </section>

  <section aria-labelledby="generators-heading">
    <h2 id="generators-heading">Generaattorit</h2>
    <p class="muted">Generaattorit tekevät esitteitä ulkoisesta lähteestä: kirkkovuoden päivän tiedot ja tulevat tapahtumat. Tekstit näkyvät esitteinä, ja uusi ajo korvaa PDF:n samassa paikassa. Käytössä olevat generaattorit ajetaan automaattisesti.</p>
    <div id="generators"></div>
    <div id="generators-status" class="status" role="status" aria-live="polite"></div>
    <div id="generators-error" class="status warn" role="status" aria-live="polite"></div>
  </section>

  <section aria-labelledby="jobs-heading">
    <h2 id="jobs-heading">Tulostusloki</h2>
    <p class="muted">Kaikki tulostustyöt, uusin ensin. Aika on UTC. Jonossa olevan työn voi perua.</p>

    <div class="field">
      <label for="jobs-status-filter">Tila</label><br>
      <select id="jobs-status-filter">
        <option value="">Kaikki</option>
        <option value="QUEUED">Jonossa</option>
        <option value="PRINTING">Tulostuu</option>
        <option value="DONE">Valmis</option>
        <option value="FAILED">Epäonnistui</option>
        <option value="CANCELLED">Peruttu</option>
      </select>
    </div>
    <div id="jobs-status" class="status" role="status" aria-live="polite"></div>
    <div class="wide">
      <table>
        <caption class="muted" style="text-align: left;">Tulostustyöt</caption>
        <thead><tr>
          <th scope="col">Aika (UTC)</th>
          <th scope="col">Esite</th>
          <th scope="col">Kopioita</th>
          <th scope="col">Arkkeja</th>
          <th scope="col">Tulostaja</th>
          <th scope="col">Tila</th>
          <th scope="col"><span class="muted">Toiminnot</span></th>
        </tr></thead>
        <tbody id="jobs"></tbody>
      </table>
    </div>
    <button type="button" id="jobs-more" class="secondary more" hidden>Lataa lisää</button>
  </section>

  <section aria-labelledby="supplies-heading">
    <h2 id="supplies-heading">Tarvikkeet</h2>
    <p class="muted">Tulostimen tila ja väriainetasot laitteittain. Agentti ilmoittaa tarvikkeet muutaman minuutin välein.</p>
    <button type="button" id="supplies-refresh" class="secondary">Päivitä tarvikkeet</button>
    <div id="supplies-status" class="status" role="status" aria-live="polite"></div>
    <div id="supplies"></div>
  </section>
  <section aria-labelledby="vouchers-heading">
    <h2 id="vouchers-heading" tabindex="-1">Kuponit</h2>
    <p class="muted">Kuponki antaa oikeuden vapaaseen tulostukseen. Koodi ja PIN-koodi näytetään vain kerran, kun kuponki luodaan. Tarkoitus on vapaa teksti; älä kirjoita siihen henkilötietoja.</p>

    <form id="voucher-create" aria-labelledby="voucher-create-heading">
      <h3 id="voucher-create-heading" style="font-size: 1rem; margin: 0 0 8px;">Uusi kuponki</h3>
      <div class="field">
        <label for="vo-sheets">Arkkeja</label><br>
        <input id="vo-sheets" name="sheets" type="number" min="1" max="500" value="50" required>
      </div>
      <div class="field">
        <label for="vo-days">Voimassa päivää</label><br>
        <input id="vo-days" name="expiresInDays" type="number" min="1" max="365" value="30" required>
      </div>
      <div class="field">
        <label for="vo-purpose">Tarkoitus (valinnainen)</label><br>
        <input id="vo-purpose" name="purpose" type="text" maxlength="200" autocomplete="off">
      </div>
      <button type="submit">Luo kuponki</button>
    </form>
    <div id="voucher-created" role="status" aria-live="polite"></div>
    <div id="voucher-status" class="status" role="status" aria-live="polite"></div>
    <div class="wide">
      <table>
        <caption class="muted" style="text-align: left;">Kupongit, uusin ensin</caption>
        <thead><tr>
          <th scope="col">Koodi</th>
          <th scope="col">Tila</th>
          <th scope="col">Arkkeja käytetty</th>
          <th scope="col">Arkkeja jäljellä</th>
          <th scope="col">Voimassa asti (UTC)</th>
          <th scope="col">Tarkoitus</th>
          <th scope="col"><span class="muted">Toiminnot</span></th>
        </tr></thead>
        <tbody id="vouchers"></tbody>
      </table>
    </div>

    <section id="voucher-audit-box" aria-labelledby="voucher-audit-heading" hidden>
      <h3 id="voucher-audit-heading" tabindex="-1" style="font-size: 1rem;">Kupongin loki: <span id="voucher-audit-title"></span></h3>
      <div class="wide">
        <table>
          <caption class="muted" style="text-align: left;">Tapahtumat, uusin ensin. Aika on UTC.</caption>
          <thead><tr>
            <th scope="col">Aika (UTC)</th>
            <th scope="col">Tapahtuma</th>
            <th scope="col">Arkkeja</th>
            <th scope="col">Tulostustyö</th>
            <th scope="col">Tulostaja</th>
            <th scope="col">Syy</th>
          </tr></thead>
          <tbody id="voucher-audit"></tbody>
        </table>
      </div>
      <button type="button" id="voucher-audit-close" class="secondary">Sulje loki</button>
    </section>
  </section>
</main>
<script>
(() => {
  const API = "/api/v1/admin/devices";
  const $ = (id) => document.getElementById(id);

  function say(text) { $("status").textContent = text; }

  async function call(url, options = {}) {
    // JSON bodies are strings; FormData (PDF upload) sets its own multipart content type.
    const headers = typeof options.body === "string" ? { "content-type": "application/json" } : {};
    const res = await fetch(url, { ...options, headers });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || ("HTTP " + res.status));
    return body;
  }

  function cell(text) {
    const td = document.createElement("td");
    td.textContent = text;
    return td;
  }

  function row(device) {
    const tr = document.createElement("tr");
    tr.appendChild(cell(device.name));
    tr.appendChild(cell(device.revokedAt ? "estetty" : "aktiivinen"));
    tr.appendChild(cell(device.lastSeenAt || "ei yhteyttä"));
    const actions = document.createElement("td");
    if (!device.revokedAt) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "danger";
      button.textContent = "Estä";
      button.setAttribute("aria-label", "Estä laite " + device.name);
      button.addEventListener("click", () => revoke(device));
      actions.appendChild(button);
    }
    tr.appendChild(actions);
    return tr;
  }

  async function load() {
    try {
      const { items } = await call(API);
      const tbody = $("devices");
      tbody.textContent = "";
      items.forEach((device) => tbody.appendChild(row(device)));
      say(items.length ? "" : "Ei laitteita vielä.");
    } catch (error) {
      say("Laitteiden haku epäonnistui: " + error.message);
    }
  }

  async function revoke(device) {
    if (!window.confirm("Estetäänkö laite " + device.name + "?")) return;
    try {
      await call(API + "/" + encodeURIComponent(device.id) + "/revoke", { method: "POST" });
      say("Laite estetty: " + device.name);
      await load();
    } catch (error) {
      say("Eston epäonnistui: " + error.message);
    }
  }

  $("create").addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = $("name").value.trim();
    if (!name) return;
    try {
      const { device, token } = await call(API, { method: "POST", body: JSON.stringify({ name }) });
      const box = $("created");
      box.textContent = "";
      const heading = document.createElement("p");
      heading.textContent = "Laite luotu: " + device.name + ". Kopioi tunnus nyt, sitä ei näytetä enää.";
      const value = document.createElement("div");
      value.className = "token";
      value.textContent = token;
      box.append(heading, value);
      $("name").value = "";
      await load();
    } catch (error) {
      say("Luonti epäonnistui: " + error.message);
    }
  });

  /* ---- Esitteet ---- */
  const LAPI = "/api/v1/admin/leaflets";
  let leaflets = [];

  function sayLeaflets(text) { $("leaflet-status").textContent = text; }

  function button(text, label, onClick, className) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    b.setAttribute("aria-label", label);
    if (className) b.className = className;
    b.addEventListener("click", onClick);
    return b;
  }

  function leafletRow(leaflet, index) {
    const tr = document.createElement("tr");
    const last = leaflets.length - 1;

    const thumb = document.createElement("td");
    if (leaflet.thumbnailUrl) {
      const img = document.createElement("img");
      img.className = "thumb";
      img.src = leaflet.thumbnailUrl;
      img.alt = "Esikatselu: " + leaflet.title;
      img.loading = "lazy";
      thumb.appendChild(img);
    } else {
      thumb.appendChild(document.createTextNode("ei kuvaa"));
      thumb.className = "muted";
    }
    tr.appendChild(thumb);

    tr.appendChild(cell(leaflet.title));
    tr.appendChild(cell(leaflet.isActive ? "käytössä" : "ei käytössä"));
    tr.appendChild(cell(leaflet.pageCount != null ? String(leaflet.pageCount) : "–"));

    // PDF: current state, then a file input and an upload button for this row.
    const pdf = document.createElement("td");
    pdf.appendChild(document.createTextNode(leaflet.hasPdf ? "ladattu" : "ei PDF:ää"));
    const pdfInput = document.createElement("input");
    pdfInput.type = "file";
    pdfInput.accept = "application/pdf,.pdf";
    pdfInput.setAttribute("aria-label", "Valitse PDF esitteelle " + leaflet.title);
    pdfInput.style.display = "block";
    pdfInput.style.marginTop = "6px";
    pdfInput.style.minWidth = "0";
    pdf.appendChild(pdfInput);
    const upload = button("Lähetä PDF", "Lähetä PDF esitteelle " + leaflet.title, () => uploadPdf(leaflet, pdfInput), "secondary");
    upload.dataset.key = leaflet.id + ":pdf";
    pdf.appendChild(upload);
    tr.appendChild(pdf);

    // Service clients (Tunnus service tokens) may print only leaflets with this flag.
    const service = document.createElement("td");
    service.appendChild(document.createTextNode(leaflet.serviceAllowed ? "sallittu " : "ei "));
    const serviceToggle = button(
      leaflet.serviceAllowed ? "Estä palveluilta" : "Salli palveluille",
      (leaflet.serviceAllowed ? "Estä palveluilta esite " : "Salli palveluille esite ") + leaflet.title,
      () => saveLeaflet(leaflet, { serviceAllowed: !leaflet.serviceAllowed }, (leaflet.serviceAllowed ? "Esite estetty palveluilta: " : "Esite sallittu palveluille: ") + leaflet.title, [leaflet.id + ":service"]),
      "secondary",
    );
    serviceToggle.dataset.key = leaflet.id + ":service";
    service.appendChild(serviceToggle);
    tr.appendChild(service);

    const actions = document.createElement("td");
    actions.className = "actions";
    const up = button("Siirrä ylös", "Siirrä ylös: " + leaflet.title, () => move(index, -1), "secondary");
    up.dataset.key = leaflet.id + ":up";
    up.disabled = index === 0;
    const down = button("Siirrä alas", "Siirrä alas: " + leaflet.title, () => move(index, 1), "secondary");
    down.dataset.key = leaflet.id + ":down";
    down.disabled = index === last;
    const toggle = button(
      leaflet.isActive ? "Poista käytöstä" : "Ota käyttöön",
      (leaflet.isActive ? "Poista käytöstä esite " : "Ota käyttöön esite ") + leaflet.title,
      () => toggleActive(leaflet),
      "secondary",
    );
    toggle.dataset.key = leaflet.id + ":toggle";
    const remove = button("Poista", "Poista esite " + leaflet.title, () => removeLeaflet(leaflet), "danger");
    remove.dataset.key = leaflet.id + ":delete";
    actions.append(up, down, toggle, remove);
    tr.appendChild(actions);
    return tr;
  }

  /** Redraws the table. focusKeys: button keys to focus after the redraw, first enabled one wins. */
  function renderLeaflets(focusKeys = []) {
    const tbody = $("leaflets");
    tbody.textContent = "";
    leaflets.forEach((leaflet, index) => tbody.appendChild(leafletRow(leaflet, index)));
    const buttons = Array.from(tbody.querySelectorAll("button"));
    for (const key of focusKeys) {
      const target = buttons.find((b) => b.dataset.key === key && !b.disabled);
      if (target) {
        target.focus();
        break;
      }
    }
  }

  async function loadLeaflets(focusKeys = []) {
    try {
      const { items } = await call(LAPI);
      leaflets = items;
      renderLeaflets(focusKeys);
      if (!items.length) sayLeaflets("Ei esitteitä vielä.");
    } catch (error) {
      sayLeaflets("Esitteiden haku epäonnistui: " + error.message);
    }
  }

  async function saveLeaflet(leaflet, body, doneText, focusKeys) {
    try {
      await call(LAPI + "/" + encodeURIComponent(leaflet.id), { method: "PATCH", body: JSON.stringify(body) });
      sayLeaflets(doneText);
      await loadLeaflets(focusKeys);
    } catch (error) {
      sayLeaflets("Tallennus epäonnistui: " + error.message);
    }
  }

  function toggleActive(leaflet) {
    const enabling = !leaflet.isActive;
    return saveLeaflet(
      leaflet,
      { isActive: enabling },
      (enabling ? "Esite otettu käyttöön: " : "Esite poistettu käytöstä: ") + leaflet.title,
      [leaflet.id + ":toggle"],
    );
  }

  async function removeLeaflet(leaflet) {
    if (!window.confirm("Poistetaanko esite " + leaflet.title + "? Sen PDF poistuu myös.")) return;
    try {
      await call(LAPI + "/" + encodeURIComponent(leaflet.id), { method: "DELETE" });
      sayLeaflets("Esite poistettu: " + leaflet.title);
      await loadLeaflets();
    } catch (error) {
      sayLeaflets("Poisto epäonnistui: " + error.message);
    }
  }

  async function uploadPdf(leaflet, input) {
    const file = input.files && input.files[0];
    if (!file) {
      sayLeaflets("Valitse ensin PDF-tiedosto esitteelle " + leaflet.title + ".");
      input.focus();
      return;
    }
    const form = new FormData();
    form.append("file", file, file.name);
    sayLeaflets("Lähetetään PDF: " + leaflet.title);
    try {
      await call(LAPI + "/" + encodeURIComponent(leaflet.id) + "/pdf", { method: "PUT", body: form });
      sayLeaflets("PDF tallennettu: " + leaflet.title);
      await loadLeaflets([leaflet.id + ":pdf"]);
    } catch (error) {
      sayLeaflets("PDF:n lähetys epäonnistui: " + error.message);
    }
  }

  /** Swaps the leaflet at index with its neighbour and saves the whole order. */
  async function move(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= leaflets.length) return;
    const ids = leaflets.map((l) => l.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    const moved = leaflets[index];
    const action = delta < 0 ? "up" : "down";
    const opposite = delta < 0 ? "down" : "up";
    try {
      await call(LAPI + "/order", { method: "PUT", body: JSON.stringify({ ids }) });
      sayLeaflets("Järjestys tallennettu: " + moved.title);
      await loadLeaflets([moved.id + ":" + action, moved.id + ":" + opposite]);
    } catch (error) {
      sayLeaflets("Järjestyksen tallennus epäonnistui: " + error.message);
    }
  }

  $("leaflet-create").addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = {
      title: $("lf-title").value.trim(),
      description: $("lf-description").value.trim(),
      sides: $("lf-sides").value,
    };
    try {
      const leaflet = await call(LAPI, { method: "POST", body: JSON.stringify(payload) });
      $("leaflet-create").reset();
      sayLeaflets("Esite luotu: " + leaflet.title + ". Lisää sille PDF-tiedosto.");
      await loadLeaflets();
    } catch (error) {
      sayLeaflets("Luonti epäonnistui: " + error.message);
    }
  });

  /* ---- Tulostusloki ---- */
  const JAPI = "/api/v1/admin/jobs";
  const JOB_LABELS = { QUEUED: "Jonossa", PRINTING: "Tulostuu", DONE: "Valmis", FAILED: "Epäonnistui", CANCELLED: "Peruttu" };
  let jobsNextBefore = null;
  let jobsLoadToken = 0;

  function sayJobs(text) { $("jobs-status").textContent = text; }

  /** Stored timestamps are ISO without Z; shown as "2026-12-13 10:00". */
  function fmtStamp(stamp) { return stamp ? stamp.replace("T", " ").slice(0, 16) : "–"; }

  /** The scope names who printed; the session or device id itself stays out of the table. */
  function scopeLabel(scope) {
    if (scope && scope.startsWith("phone:")) return "puhelin";
    if (scope && scope.startsWith("device:")) return "laite";
    if (scope && scope.startsWith("service:")) return "palvelu " + scope.slice(8);
    return "tuntematon";
  }

  /** The actor from the log: a service client (its id is not personal), a device, or the phone. */
  function actorLabel(job) {
    const actor = job.actor || "";
    if (actor.startsWith("service:")) return "palvelu " + actor.slice(8);
    if (actor === "phone") return "puhelin";
    if (actor.startsWith("device:")) return "laite";
    return scopeLabel(job.scope);
  }

  function jobsUrl(before) {
    const params = new URLSearchParams();
    const status = $("jobs-status-filter").value;
    if (status) params.set("status", status);
    if (before) params.set("before", before);
    const query = params.toString();
    return JAPI + (query ? "?" + query : "");
  }

  function jobRow(job) {
    const tr = document.createElement("tr");
    tr.appendChild(cell(fmtStamp(job.createdAt)));
    tr.appendChild(cell(job.leafletTitle || "(poistettu esite)"));
    tr.appendChild(cell(String(job.copies)));
    tr.appendChild(cell(String(job.sheets)));
    tr.appendChild(cell(actorLabel(job)));
    let statusText = JOB_LABELS[job.status] || job.status;
    if (job.error) statusText += ": " + job.error;
    tr.appendChild(cell(statusText));
    const actions = document.createElement("td");
    if (job.status === "QUEUED") {
      const cancel = button("Peru", "Peru tulostustyö: " + (job.leafletTitle || job.id), () => cancelJob(job), "danger");
      cancel.dataset.key = job.id + ":cancel";
      actions.appendChild(cancel);
    }
    tr.appendChild(actions);
    return tr;
  }

  /** First page replaces the table; "Lataa lisää" appends the next page from nextBefore. */
  async function loadJobs(append) {
    const token = ++jobsLoadToken;
    const more = $("jobs-more");
    more.disabled = true;
    try {
      const { items, nextBefore } = await call(jobsUrl(append ? jobsNextBefore : null));
      if (token !== jobsLoadToken) return;
      const tbody = $("jobs");
      if (!append) tbody.textContent = "";
      items.forEach((job) => tbody.appendChild(jobRow(job)));
      jobsNextBefore = nextBefore;
      more.hidden = !nextBefore;
      if (!append) sayJobs(items.length ? "" : "Ei tulostustöitä.");
      else sayJobs(items.length ? "Lisättiin " + items.length + " tulostustyötä." : "Ei enempää tulostustöitä.");
    } catch (error) {
      if (token === jobsLoadToken) sayJobs("Tulostuslokin haku epäonnistui: " + error.message);
    } finally {
      if (token === jobsLoadToken) more.disabled = false;
    }
  }

  async function cancelJob(job) {
    if (!window.confirm("Perutaanko tulostustyö: " + (job.leafletTitle || job.id) + "?")) return;
    try {
      await call(JAPI + "/" + encodeURIComponent(job.id) + "/cancel", { method: "POST" });
      await loadJobs(false);
      sayJobs("Tulostustyö peruttu: " + (job.leafletTitle || job.id));
    } catch (error) {
      sayJobs("Perumisen epäonnistui: " + error.message);
    }
  }

  $("jobs-status-filter").addEventListener("change", () => loadJobs(false));
  $("jobs-more").addEventListener("click", () => loadJobs(true));

  /* ---- Tarvikkeet ---- */
  const SAPI = "/api/v1/admin/supplies";
  const STALE_MS = 15 * 60 * 1000;
  const PRINTER_STATES = { idle: "valmis", processing: "tulostaa", stopped: "pysähtynyt" };

  function saySupplies(text) { $("supplies-status").textContent = text; }

  function para(text, className) {
    const p = document.createElement("p");
    p.textContent = text;
    if (className) p.className = className;
    return p;
  }

  /** Age in milliseconds of a stored timestamp, or null when it is missing. */
  function ageMs(stamp) {
    if (!stamp) return null;
    const ms = Date.parse(stamp.endsWith("Z") ? stamp : stamp + "Z");
    return Number.isNaN(ms) ? null : Date.now() - ms;
  }

  /** One marker: the level as text first, then a meter that repeats it. "Vähissä" is written out. */
  function markerItem(marker, lowNames) {
    const li = document.createElement("li");
    const known = typeof marker.level === "number";
    const low = lowNames.includes(marker.name);
    let text = marker.name + ": " + (known ? marker.level + " %" : "taso ei tiedossa");
    if (low) text += ", vähissä";
    li.appendChild(document.createTextNode(text));
    if (known) {
      const meter = document.createElement("meter");
      meter.min = 0;
      meter.max = 100;
      meter.low = 15;
      meter.value = marker.level;
      meter.setAttribute("aria-label", marker.name + ", " + marker.level + " prosenttia");
      meter.style.marginLeft = "8px";
      meter.style.verticalAlign = "middle";
      li.appendChild(meter);
    }
    return li;
  }

  function deviceCard(device) {
    const article = document.createElement("article");
    const heading = document.createElement("h3");
    heading.style.fontSize = "1rem";
    heading.style.marginBottom = "4px";
    heading.textContent = device.name;
    article.appendChild(heading);

    const seen = device.lastSeenAt ? "viimeksi nähty " + fmtStamp(device.lastSeenAt) : "ei ole vielä yhteydessä";
    article.appendChild(para(device.online ? "Yhteys: online" : "Yhteys: offline, " + seen));

    if (device.printer) {
      let text = "Tulostin: " + (PRINTER_STATES[device.printer.state] || device.printer.state || "tuntematon");
      if (device.printer.acceptingJobs === false) text += ", ei ota vastaan töitä";
      article.appendChild(para(text));
      if (device.printer.stateReasons && device.printer.stateReasons.length) {
        article.appendChild(para("Huomiot: " + device.printer.stateReasons.join(", "), "muted"));
      }
    } else {
      article.appendChild(para("Tulostimen tila ei tiedossa.", "muted"));
    }

    if (!device.suppliesAt) {
      article.appendChild(para("Tarvikeraporttia ei vielä ole.", "muted"));
    } else {
      const age = ageMs(device.suppliesAt);
      if (age !== null && age > STALE_MS) {
        article.appendChild(para("Varoitus: tarvikeraportti on vanhentunut, viimeisin " + fmtStamp(device.suppliesAt) + ".", "warn"));
      } else {
        article.appendChild(para("Tarvikeraportti: " + fmtStamp(device.suppliesAt), "muted"));
      }
    }

    if (device.low.length) {
      article.appendChild(para("Vähissä: " + device.low.join(", ") + ". Vaihda tarvike pian.", "warn"));
    }

    if (device.markers.length) {
      const list = document.createElement("ul");
      device.markers.forEach((marker) => list.appendChild(markerItem(marker, device.low)));
      article.appendChild(list);
    }
    return article;
  }

  async function loadSupplies() {
    try {
      const { items } = await call(SAPI);
      const box = $("supplies");
      box.textContent = "";
      items.forEach((device) => box.appendChild(deviceCard(device)));
      saySupplies(items.length ? "" : "Ei laitteita vielä.");
    } catch (error) {
      saySupplies("Tarvikkeiden haku epäonnistui: " + error.message);
    }
  }

  $("supplies-refresh").addEventListener("click", loadSupplies);

  /* ---- Kupongit ---- */
  const VAPI = "/api/v1/admin/vouchers";
  const VOUCHER_STATES = { active: "voimassa", used: "käytetty loppuun", expired: "vanhentunut", revoked: "peruttu" };
  const VOUCHER_EVENTS = { issue: "luotu", redeem: "lunastettu", use: "käytetty", revoke: "peruttu", reject: "hylätty" };
  const VOUCHER_REASONS = {
    locked: "liian monta yritystä",
    "unknown-code": "tuntematon koodi",
    "wrong-pin": "väärä PIN-koodi",
    revoked: "peruttu",
    expired: "vanhentunut",
    "used-up": "arkit käytetty",
  };
  let auditVoucher = null;

  function sayVouchers(text) { $("voucher-status").textContent = text; }

  function voucherRow(voucher) {
    const tr = document.createElement("tr");
    tr.appendChild(cell(voucher.code));
    tr.appendChild(cell(VOUCHER_STATES[voucher.state] || voucher.state));
    tr.appendChild(cell(voucher.sheetsUsed + " / " + voucher.sheetsTotal));
    tr.appendChild(cell(String(voucher.sheetsLeft)));
    tr.appendChild(cell(fmtStamp(voucher.expiresAt)));
    tr.appendChild(cell(voucher.purpose || "–"));
    const actions = document.createElement("td");
    actions.className = "actions";
    const log = button("Loki", "Näytä kupongin loki: " + voucher.code, () => showAudit(voucher), "secondary");
    log.dataset.key = voucher.id + ":audit";
    actions.appendChild(log);
    if (voucher.state !== "revoked") {
      const revoke = button("Peru", "Peru kuponki " + voucher.code, () => revokeVoucher(voucher), "danger");
      revoke.dataset.key = voucher.id + ":revoke";
      actions.appendChild(revoke);
    }
    tr.appendChild(actions);
    return tr;
  }

  async function loadVouchers() {
    try {
      const { items } = await call(VAPI);
      const tbody = $("vouchers");
      tbody.textContent = "";
      items.forEach((voucher) => tbody.appendChild(voucherRow(voucher)));
      sayVouchers(items.length ? "" : "Ei kuponkeja vielä.");
    } catch (error) {
      sayVouchers("Kuponkien haku epäonnistui: " + error.message);
    }
  }

  /** Shows the code and PIN once, as text; they are not kept anywhere else on the page. */
  function showIssued(code, pin) {
    const box = $("voucher-created");
    box.textContent = "";
    const heading = document.createElement("p");
    heading.textContent = "Kuponki luotu. Anna koodi ja PIN-koodi oikeutetulle nyt, niitä ei näytetä enää.";
    const codeBox = document.createElement("div");
    codeBox.className = "token";
    codeBox.textContent = "Koodi: " + code;
    const pinBox = document.createElement("div");
    pinBox.className = "token";
    pinBox.textContent = "PIN-koodi: " + pin;
    box.append(heading, codeBox, pinBox);
  }

  $("voucher-create").addEventListener("submit", async (event) => {
    event.preventDefault();
    const purpose = $("vo-purpose").value.trim();
    const payload = {
      sheets: Number($("vo-sheets").value),
      expiresInDays: Number($("vo-days").value),
      purpose: purpose || null,
    };
    try {
      const { voucher, code, pin } = await call(VAPI, { method: "POST", body: JSON.stringify(payload) });
      showIssued(code, pin);
      $("voucher-create").reset();
      sayVouchers("Kuponki luotu: " + voucher.sheetsTotal + " arkkia.");
      await loadVouchers();
    } catch (error) {
      sayVouchers("Luonti epäonnistui: " + error.message);
    }
  });

  async function revokeVoucher(voucher) {
    if (!window.confirm("Peruutetaanko kuponki " + voucher.code + "? Sitä ei voi enää käyttää.")) return;
    try {
      await call(VAPI + "/" + encodeURIComponent(voucher.id) + "/revoke", { method: "POST" });
      sayVouchers("Kuponki peruttu: " + voucher.code);
      await loadVouchers();
      if (auditVoucher && auditVoucher.id === voucher.id) await showAudit(voucher);
    } catch (error) {
      sayVouchers("Perumisen epäonnistui: " + error.message);
    }
  }

  function auditRow(entry) {
    const tr = document.createElement("tr");
    tr.appendChild(cell(fmtStamp(entry.at)));
    tr.appendChild(cell(VOUCHER_EVENTS[entry.event] || entry.event));
    tr.appendChild(cell(entry.sheets != null ? String(entry.sheets) : "–"));
    tr.appendChild(cell(entry.jobId || "–"));
    tr.appendChild(cell(entry.deviceScope ? scopeLabel(entry.deviceScope) : "–"));
    tr.appendChild(cell(entry.reason ? VOUCHER_REASONS[entry.reason] || entry.reason : "–"));
    return tr;
  }

  async function showAudit(voucher) {
    auditVoucher = voucher;
    $("voucher-audit-box").hidden = false;
    $("voucher-audit-title").textContent = voucher.code;
    const tbody = $("voucher-audit");
    tbody.textContent = "";
    try {
      const { items } = await call(VAPI + "/audit?voucherId=" + encodeURIComponent(voucher.id));
      items.forEach((entry) => tbody.appendChild(auditRow(entry)));
      sayVouchers(items.length ? "Lokissa " + items.length + " merkintää." : "Lokissa ei vielä merkintöjä.");
    } catch (error) {
      sayVouchers("Lokin haku epäonnistui: " + error.message);
    }
    $("voucher-audit-heading").focus();
  }

  $("voucher-audit-close").addEventListener("click", () => {
    $("voucher-audit-box").hidden = true;
    auditVoucher = null;
    $("vouchers").querySelector("button[data-key$=':audit']")?.focus();
  });

  /* ---- Tarra ---- */
  function saySticker(text) { $("sticker-status").textContent = text; }

  async function loadSticker() {
    try {
      const sticker = await call("/api/v1/admin/sticker");
      $("sticker-url").value = sticker.url;
    } catch (error) {
      saySticker("Tarran osoitteen haku epäonnistui: " + error.message);
    }
  }

  $("sticker-copy").addEventListener("click", async () => {
    const field = $("sticker-url");
    try {
      await navigator.clipboard.writeText(field.value);
      saySticker("Osoite kopioitu.");
    } catch (error) {
      field.select();
      saySticker("Kopiointi ei onnistunut. Osoite on valittu, kopioi se käsin.");
    }
  });

  $("sticker-rotate").addEventListener("click", async () => {
    if (!confirm("Vaihdetaanko tarran osoite? Vanha osoite lakkaa toimimasta heti, ja tarra on tulostettava uudelleen.")) return;
    try {
      const sticker = await call("/api/v1/admin/sticker/rotate", { method: "POST" });
      $("sticker-url").value = sticker.url;
      saySticker("Uusi osoite on käytössä. Vanha tarra ei toimi enää.");
    } catch (error) {
      saySticker("Vaihto epäonnistui: " + error.message);
    }
  });

  /* ---- Rajat ---- */
  const LIMIT_FIELDS = {
    phonePerHour: "lim-phone",
    devicePerHour: "lim-device",
    globalPerHour: "lim-global",
    servicePerHour: "lim-svc-hour",
    servicePerDay: "lim-svc-day",
    serviceTotalPerHour: "lim-svc-total",
  };

  function sayLimits(text) { $("limits-status").textContent = text; }

  async function loadLimits() {
    try {
      const limits = await call("/api/v1/admin/limits");
      for (const [name, id] of Object.entries(LIMIT_FIELDS)) $(id).value = String(limits[name]);
    } catch (error) {
      sayLimits("Rajojen haku epäonnistui: " + error.message);
    }
  }

  $("limits-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const body = {};
    for (const [name, id] of Object.entries(LIMIT_FIELDS)) {
      const value = $(id).value.trim();
      body[name] = value === "" ? NaN : Number(value);
    }
    if (Object.values(body).some((n) => !Number.isInteger(n) || n < 0 || n > 10000)) {
      sayLimits("Jokaisen rajan on oltava kokonaisluku 0:sta 10000:een.");
      return;
    }
    try {
      const limits = await call("/api/v1/admin/limits", { method: "PUT", body: JSON.stringify(body) });
      for (const [name, id] of Object.entries(LIMIT_FIELDS)) $(id).value = String(limits[name]);
      sayLimits("Rajat tallennettu.");
    } catch (error) {
      sayLimits("Tallennus epäonnistui: " + error.message);
    }
  });

  /* ---- Palvelut ---- */
  const SVC_API = "/api/v1/admin/services";
  function sayServices(text) { $("services-status").textContent = text; }

  function serviceRow(item) {
    const tr = document.createElement("tr");
    tr.appendChild(cell(item.clientId));
    tr.appendChild(cell(item.lastJobAt ? fmtStamp(item.lastJobAt) : "–"));
    tr.appendChild(cell(String(item.sheetsLastHour)));
    tr.appendChild(cell(String(item.sheetsLastDay)));
    tr.appendChild(cell(String(item.refusalsLastDay) + " (tunnuksia hylätty: " + item.rejectedTokensLastDay + ")"));
    tr.appendChild(cell(item.perHour + " / " + item.perDay + (item.overridden ? " (oma raja)" : "")));
    const actions = document.createElement("td");
    actions.className = "actions";
    actions.appendChild(button("Muokkaa rajoja", "Muokkaa rajoja: " + item.clientId, () => {
      $("svc-id").value = item.clientId;
      $("svc-hour").value = "";
      $("svc-day").value = "";
      $("svc-hour").focus();
    }, "secondary"));
    tr.appendChild(actions);
    return tr;
  }

  async function loadServices() {
    try {
      const data = await call(SVC_API);
      $("services-kill").textContent = data.printing === "off"
        ? "Palvelutulostus on POIS PÄÄLTÄ (ympäristömuuttuja SIPSI_SERVICE_PRINTING=off). Palvelut saavat virheen 503. Asetus muutetaan palvelimen ympäristössä, ei tältä sivulta."
        : data.tokensEnabled
          ? "Palvelutulostus on päällä. Sen voi kytkeä pois ympäristömuuttujalla SIPSI_SERVICE_PRINTING=off (palvelimen asetus, ei tältä sivulta)."
          : "Palvelutunnukset eivät ole käytössä (SIPSI_SERVICE_RESOURCE puuttuu palvelimen asetuksista).";
      const tbody = $("services");
      tbody.textContent = "";
      data.items.forEach((item) => tbody.appendChild(serviceRow(item)));
      if (!data.items.length) sayServices("Palvelutunnuksia ei ole vielä tulostanut.");
    } catch (error) {
      sayServices("Palveluiden haku epäonnistui: " + error.message);
    }
  }

  $("services-limits-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const id = $("svc-id").value.trim();
    const parse = (value) => {
      const text = value.trim();
      if (text === "") return null;
      const n = Number(text);
      return Number.isInteger(n) && n >= 0 && n <= 10000 ? n : undefined;
    };
    const perHour = parse($("svc-hour").value);
    const perDay = parse($("svc-day").value);
    if (perHour === undefined || perDay === undefined) {
      sayServices("Jokaisen rajan on oltava kokonaisluku 0:sta 10000:een, tai tyhjä.");
      return;
    }
    try {
      await call(SVC_API + "/" + encodeURIComponent(id) + "/limits", { method: "PUT", body: JSON.stringify({ perHour, perDay }) });
      sayServices("Palvelun rajat tallennettu: " + id);
      await loadServices();
    } catch (error) {
      sayServices("Tallennus epäonnistui: " + error.message);
    }
  });

  const GAPI = "/api/v1/admin/generators";
  function sayGenerators(text) { $("generators-status").textContent = text; }
  function sayGeneratorError(text) { $("generators-error").textContent = text; }

  function fmtRun(stamp) { return stamp ? stamp.replace("T", " ").slice(0, 16) + " (UTC)" : "ei vielä"; }

  function generatorCard(gen) {
    const box = document.createElement("section");
    box.className = "field";
    box.setAttribute("aria-labelledby", "gen-" + gen.id + "-heading");
    const heading = document.createElement("h3");
    heading.id = "gen-" + gen.id + "-heading";
    heading.style.fontSize = "1rem";
    heading.textContent = gen.label;
    box.appendChild(heading);
    box.appendChild(para("Tila: " + (gen.enabled ? "käytössä, ajetaan automaattisesti" : "pois käytöstä")));
    box.appendChild(para("Lähde: " + (gen.sourceConfigured ? "määritetty" : "ei vielä määritetty")));
    box.appendChild(para("Viimeksi ajettu: " + fmtRun(gen.lastRunAt)));
    box.appendChild(para("Esite: " + (gen.leafletId ? "luotu, päivittyy samaan paikkaan" : "ei vielä")));
    if (gen.lastError) box.appendChild(para("Viimeisin virhe: " + gen.lastError, "warn"));

    const toggleRow = document.createElement("div");
    toggleRow.className = "field";
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.id = "gen-enabled-" + gen.id;
    toggle.checked = gen.enabled;
    const toggleLabel = document.createElement("label");
    toggleLabel.htmlFor = toggle.id;
    toggleLabel.textContent = " Käytössä";
    toggle.addEventListener("change", async () => {
      try {
        const updated = await call(GAPI + "/" + encodeURIComponent(gen.id), { method: "PUT", body: JSON.stringify({ enabled: toggle.checked }) });
        sayGenerators((updated.enabled ? "Generaattori käytössä: " : "Generaattori pois käytöstä: ") + gen.label);
        await loadGenerators();
      } catch (error) {
        toggle.checked = !toggle.checked;
        sayGenerators("Tallennus epäonnistui: " + error.message);
      }
    });
    toggleRow.appendChild(toggle);
    toggleRow.appendChild(toggleLabel);
    box.appendChild(toggleRow);

    const actions = document.createElement("div");
    actions.className = "actions";
    actions.appendChild(button("Aja nyt", "Aja nyt: " + gen.label, async () => {
      try {
        const updated = await call(GAPI + "/" + encodeURIComponent(gen.id) + "/run", { method: "POST" });
        sayGenerators(updated.lastError ? "Ajo epäonnistui: " + updated.lastError : "Esite päivitetty: " + gen.label);
        await loadGenerators();
      } catch (error) {
        sayGenerators("Ajo epäonnistui: " + error.message);
      }
    }, ""));
    box.appendChild(actions);

    const configLabel = document.createElement("label");
    configLabel.htmlFor = "gen-config-" + gen.id;
    configLabel.textContent = "Asetukset (JSON)";
    const configText = document.createElement("textarea");
    configText.id = "gen-config-" + gen.id;
    configText.rows = 12;
    configText.spellcheck = false;
    configText.value = JSON.stringify(gen.config, null, 2);
    box.appendChild(configLabel);
    box.appendChild(document.createElement("br"));
    box.appendChild(configText);
    const saveConfig = button("Tallenna asetukset", "Tallenna asetukset: " + gen.label, async () => {
      let parsed;
      try {
        parsed = JSON.parse(configText.value);
      } catch (error) {
        configText.setAttribute("aria-invalid", "true");
        sayGeneratorError("Asetukset eivät ole kelvollista JSONia: " + error.message);
        return;
      }
      try {
        await call(GAPI + "/" + encodeURIComponent(gen.id), { method: "PUT", body: JSON.stringify({ config: parsed }) });
        configText.removeAttribute("aria-invalid");
        sayGeneratorError("");
        sayGenerators("Asetukset tallennettu: " + gen.label);
        await loadGenerators();
      } catch (error) {
        configText.setAttribute("aria-invalid", "true");
        sayGeneratorError("Asetukset eivät kelpaa: " + error.message);
      }
    }, "secondary");
    box.appendChild(saveConfig);
    return box;
  }

  async function loadGenerators() {
    try {
      const { items } = await call(GAPI);
      const box = $("generators");
      box.textContent = "";
      items.forEach((gen) => box.appendChild(generatorCard(gen)));
    } catch (error) {
      sayGenerators("Generaattorien haku epäonnistui: " + error.message);
    }
  }

  load();
  loadSticker();
  loadLimits();
  loadServices();
  loadLeaflets();
  loadJobs(false);
  loadSupplies();
  loadVouchers();
  loadGenerators();
})();
</script>
</body>
</html>
`;

/**
 * @param {import("fastify").FastifyInstance} app
 */
export function registerAdminPage(app) {
  app.get("/admin", async (request, reply) => reply.type("text/html; charset=utf-8").send(PAGE));
}
