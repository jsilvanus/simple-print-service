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
  main { max-width: 760px; margin: 0 auto; }
  h1 { font-size: 1.5rem; }
  h2 { font-size: 1.15rem; margin-top: 2rem; }
  button { font: inherit; padding: 8px 14px; border-radius: 6px; border: 2px solid var(--accent); background: var(--accent); color: var(--bg); cursor: pointer; }
  button.secondary { background: transparent; color: var(--accent); }
  button.danger { background: transparent; color: var(--danger); border-color: var(--danger); }
  button:focus-visible, input:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
  input { font: inherit; padding: 8px; border: 2px solid var(--muted); border-radius: 6px; min-width: 16rem; }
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
</main>
<script>
(() => {
  const API = "/api/v1/admin/devices";
  const $ = (id) => document.getElementById(id);

  function say(text) { $("status").textContent = text; }

  async function call(url, options = {}) {
    const res = await fetch(url, { headers: { "content-type": "application/json" }, ...options });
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

  load();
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
