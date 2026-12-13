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
          <th scope="col"><span class="muted">Toiminnot</span></th>
        </tr></thead>
        <tbody id="leaflets"></tbody>
      </table>
    </div>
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

  load();
  loadLeaflets();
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
