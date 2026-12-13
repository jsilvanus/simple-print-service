import { HttpError } from "../errors.js";
import { ConfigError, SourceError } from "./common.js";
import { renderSheet, SheetError } from "./pdf-sheet.js";
import * as churchYear from "./church-year.js";
import * as eventList from "./event-list.js";

/**
 * Generators: each one builds a sheet from a source and publishes it as a normal leaflet with a stored PDF.
 * The leaflet is flagged with generated_kind, so a refresh replaces its PDF in place (same id, same position)
 * and the admin sees it in the library like any other leaflet. State per generator (enabled, config, the leaflet
 * it feeds, last run, last error) is in the `generators` table.
 *
 * Runs never throw into the caller: a failure is stored in last_error, and the scheduler keeps going.
 */

export const REGISTRY = Object.freeze({
  [churchYear.KIND]: churchYear.generator,
  [eventList.KIND]: eventList.generator,
});
export const GENERATOR_IDS = Object.freeze(Object.keys(REGISTRY));

/** Messages from the generator and source code are shown to the admin. Anything else stays in the server log. */
function safeMessage(error) {
  if (error instanceof ConfigError || error instanceof SourceError || error instanceof SheetError || error instanceof HttpError) {
    return error.message.slice(0, 300);
  }
  return "generator failed (see the server log)";
}

/**
 * @param {object} deps
 * @param {import("../db.js").Database} deps.db
 * @param {{ create: Function, update: Function, setPdf: Function }} deps.leaflets the leaflet store
 * @param {{ annoUrl?: string | null, annoToken?: string }} [deps.sources] SIPSI_ANNO_URL and SIPSI_ANNO_TOKEN
 * @param {typeof fetch} [deps.fetchImpl]
 * @param {() => number} [deps.now] Unix milliseconds
 * @param {(message: string) => void} [deps.log]
 */
export function createGenerators({ db, leaflets, sources = {}, fetchImpl = fetch, now = () => Date.now(), log = () => {} }) {
  const running = new Set();
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null;

  const stamp = () => new Date(now()).toISOString().replace("Z", "");

  function genOf(id) {
    const gen = REGISTRY[id];
    if (!gen) throw new HttpError(404, "generator not found");
    return gen;
  }

  async function load(id) {
    const { rows } = await db.query("SELECT * FROM generators WHERE id = $1", [id]);
    if (!rows[0]) throw new HttpError(404, "generator not found");
    return rows[0];
  }

  /** The stored config, normalised; a stored value that no longer parses falls back to the defaults. */
  function configOf(gen, row) {
    try {
      return gen.parseConfig(JSON.parse(row.config_json || "{}"));
    } catch {
      return gen.parseConfig({});
    }
  }

  /** The config as the admin sees it: a token is never sent back, only a mask. */
  function visibleConfig(id, config) {
    if (id === eventList.KIND) return { ...config, token: config.token ? eventList.TOKEN_MASK : "" };
    return config;
  }

  function item(row) {
    const gen = genOf(row.id);
    const config = configOf(gen, row);
    const sourceConfigured = row.id === churchYear.KIND ? Boolean(sources.annoUrl) : Boolean(config.url);
    return {
      id: row.id,
      label: gen.label,
      enabled: Boolean(row.enabled),
      config: visibleConfig(row.id, config),
      sourceConfigured,
      leafletId: row.leaflet_id ?? null,
      lastRunAt: row.last_run_at ?? null,
      lastError: row.last_error ?? null,
    };
  }

  /**
   * The leaflet a generator feeds: refreshed in place when it still exists and is flagged for this generator,
   * otherwise created last in the display order.
   */
  async function publish(id, leafletId, { title, subtitle }, pdf, at) {
    let existing = null;
    if (leafletId) {
      const { rows } = await db.query("SELECT id, generated_kind FROM leaflets WHERE id = $1", [leafletId]);
      if (rows[0] && rows[0].generated_kind === id) existing = rows[0];
    }
    let leafletRef;
    if (existing) {
      leafletRef = existing.id;
      await leaflets.update(existing.id, { title });
    } else {
      const created = await leaflets.create({
        title,
        description: subtitle ? `${subtitle}. Päivittyy automaattisesti.` : "Päivittyy automaattisesti.",
        isActive: true,
      });
      leafletRef = created.id;
    }
    await leaflets.setPdf(leafletRef, pdf);
    await db.query("UPDATE leaflets SET generated_kind = $1, generated_at = $2 WHERE id = $3", [id, at, leafletRef]);
    return leafletRef;
  }

  /** One run: source -> model -> PDF -> leaflet. Never throws; the outcome is stored on the generator row. */
  async function execute(id) {
    const gen = genOf(id);
    const row = await load(id);
    const at = stamp();
    try {
      const config = configOf(gen, row);
      const model = await gen.build(config, {
        fetch: fetchImpl,
        now: now(),
        annoUrl: sources.annoUrl ?? null,
        annoToken: sources.annoToken ?? "",
      });
      const pdf = await renderSheet(model, { format: config.format });
      const leafletId = await publish(id, row.leaflet_id, model, pdf, at);
      await db.query("UPDATE generators SET leaflet_id = $1, last_run_at = $2, last_error = NULL WHERE id = $3", [leafletId, at, id]);
      return { id, ok: true, leafletId };
    } catch (error) {
      const message = safeMessage(error);
      log(`generator ${id} failed: ${error?.message ?? error}`);
      await db.query("UPDATE generators SET last_run_at = $1, last_error = $2 WHERE id = $3", [at, message, id]);
      return { id, ok: false, error: message };
    }
  }

  function stopTimer() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  async function runDue() {
    const { rows } = await db.query("SELECT id FROM generators WHERE enabled = 1 ORDER BY id");
    const results = [];
    for (const { id } of rows) {
      if (running.has(id)) continue;
      results.push(await runGuarded(id));
    }
    return results;
  }

  async function runGuarded(id) {
    if (running.has(id)) throw new HttpError(409, "generator is already running");
    running.add(id);
    try {
      return await execute(id);
    } finally {
      running.delete(id);
    }
  }

  return {
    /** Makes sure every generator has its row (idempotent; called when the app starts). */
    async ensure() {
      for (const id of GENERATOR_IDS) {
        await db.query("INSERT INTO generators (id, enabled, config_json) VALUES ($1, 0, '{}') ON CONFLICT (id) DO NOTHING", [id]);
      }
    },

    async list() {
      const { rows } = await db.query("SELECT * FROM generators ORDER BY id");
      return rows.map(item);
    },

    async get(id) {
      genOf(id);
      return item(await load(id));
    },

    /**
     * Changes enabled and/or config. The config is checked before anything is written. A masked token keeps
     * the stored one.
     * @param {string} id
     * @param {unknown} body
     */
    async update(id, body) {
      const gen = genOf(id);
      const current = await load(id);
      if (typeof body !== "object" || body === null || Array.isArray(body)) throw new HttpError(400, "send a JSON object with enabled and/or config");
      const unknown = Object.keys(body).filter((k) => k !== "enabled" && k !== "config");
      if (unknown.length) throw new HttpError(400, `unknown field: ${unknown.join(", ")}`);
      if (body.enabled !== undefined && typeof body.enabled !== "boolean") throw new HttpError(400, "enabled must be true or false");

      let configJson = current.config_json;
      if (body.config !== undefined) {
        let incoming = body.config;
        if (id === eventList.KIND && incoming && typeof incoming === "object" && incoming.token === eventList.TOKEN_MASK) {
          incoming = { ...incoming, token: configOf(gen, current).token };
        }
        try {
          configJson = JSON.stringify(gen.parseConfig(incoming));
        } catch (error) {
          if (error instanceof ConfigError) throw new HttpError(400, error.message);
          throw error;
        }
      }
      const enabled = body.enabled === undefined ? current.enabled : body.enabled ? 1 : 0;
      await db.query("UPDATE generators SET enabled = $1, config_json = $2 WHERE id = $3", [enabled, configJson, id]);
      return item(await load(id));
    },

    /**
     * Runs one generator now. Refused when it is disabled or already running. A failed run is reported in the
     * returned item (lastError), with status 200.
     * @param {string} id
     */
    async run(id) {
      genOf(id);
      const row = await load(id);
      if (!row.enabled) throw new HttpError(409, "generator is disabled; enable it first");
      await runGuarded(id);
      return item(await load(id));
    },

    /** Runs every enabled generator once, one after another. Used by the scheduler. */
    runDue,

    /**
     * Starts the scheduler: every `intervalMinutes`, run the enabled generators. 0 (or less) disables it.
     * The timer does not keep the process alive.
     * @param {number} intervalMinutes
     * @returns {boolean} true when the scheduler is running
     */
    start(intervalMinutes) {
      stopTimer();
      if (!(intervalMinutes > 0)) return false;
      timer = setInterval(() => {
        runDue().catch((error) => log(`generator schedule failed: ${error?.message ?? error}`));
      }, intervalMinutes * 60_000);
      timer.unref?.();
      return true;
    },

    stop: stopTimer,
  };
}
