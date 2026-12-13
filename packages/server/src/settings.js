import { randomBytes, timingSafeEqual } from "node:crypto";
import { HttpError } from "./errors.js";

/**
 * Settings kept in the `settings` table (key/value TEXT): the sticker token and the hourly limits
 * the admin can change. Values are read on every check, so a change takes effect at once.
 */

export const STICKER_KEY = "sticker_token";

/** Hourly limits in sheets. Admin keys (PUT /api/v1/admin/limits) map to these settings keys. */
export const LIMIT_DEFAULTS = Object.freeze({
  phonePerHour: 10,
  devicePerHour: 20,
  globalPerHour: 60,
  servicePerHour: 30,
  servicePerDay: 100,
  serviceTotalPerHour: 40,
});
const LIMIT_SETTING = Object.freeze({
  phonePerHour: "phone_per_hour",
  devicePerHour: "device_per_hour",
  globalPerHour: "global_per_hour",
  servicePerHour: "service_per_hour",
  servicePerDay: "service_per_day",
  serviceTotalPerHour: "service_total_per_hour",
});
/** 0 switches that kind of printing off; the largest value keeps a typo from meaning "no limit". */
export const LIMIT_MAX = 10000;

/**
 * @param {{ db: import("./db.js").Database }} deps
 */
export function createSettingsStore({ db }) {
  /** @param {string} key @param {import("./db.js").Query} [q] */
  async function get(key, q = db.query) {
    const { rows } = await q("SELECT value FROM settings WHERE key = $1", [key]);
    return rows[0] ? rows[0].value : null;
  }

  /** @param {string} key @param {string} value @param {import("./db.js").Query} [q] */
  async function set(key, value, q = db.query) {
    await q(
      "INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
      [key, value],
    );
  }

  /**
   * Current hourly limits. A missing or unreadable setting falls back to the default.
   * @param {import("./db.js").Query} [q]
   * @returns {Promise<typeof LIMIT_DEFAULTS>}
   */
  async function getLimits(q = db.query) {
    const keys = Object.values(LIMIT_SETTING);
    const placeholders = keys.map((_, i) => `$${i + 1}`).join(", ");
    const { rows } = await q(`SELECT key, value FROM settings WHERE key IN (${placeholders})`, keys);
    const stored = new Map(rows.map((row) => [row.key, row.value]));
    const limits = {};
    for (const [name, key] of Object.entries(LIMIT_SETTING)) {
      const n = Number(stored.get(key));
      limits[name] = stored.has(key) && Number.isInteger(n) && n >= 0 && n <= LIMIT_MAX ? n : LIMIT_DEFAULTS[name];
    }
    return limits;
  }

  return {
    get,
    set,
    getLimits,

    /**
     * Stores the limits given (a partial object is fine). Unknown names and bad values are refused
     * before anything is written.
     * @param {unknown} body
     * @returns {Promise<typeof LIMIT_DEFAULTS>} the limits after the change
     */
    async setLimits(body) {
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        throw new HttpError(400, "send the limits as a JSON object");
      }
      const names = Object.keys(LIMIT_SETTING);
      const unknown = Object.keys(body).filter((key) => !names.includes(key));
      if (unknown.length) throw new HttpError(400, `unknown limit: ${unknown.join(", ")}`);
      const given = names.filter((name) => body[name] !== undefined);
      if (given.length === 0) throw new HttpError(400, `send at least one of ${names.join(", ")}`);
      for (const name of given) {
        const value = body[name];
        if (!Number.isInteger(value) || value < 0 || value > LIMIT_MAX) {
          throw new HttpError(400, `${name} must be a whole number from 0 to ${LIMIT_MAX}`);
        }
      }
      await db.tx(async (q) => {
        for (const name of given) await set(LIMIT_SETTING[name], String(body[name]), q);
      });
      return getLimits();
    },
  };
}

/**
 * The sticker token: the secret part of the phone page URL (/p/<token>). Created on first start,
 * replaced by rotate(). The old value stops working at once.
 * @param {{ db: import("./db.js").Database, settings: ReturnType<typeof createSettingsStore> }} deps
 */
export function createStickerStore({ db, settings }) {
  const newToken = () => randomBytes(24).toString("base64url");

  /** Creates the token when there is none yet (one write, only on the first start). */
  async function ensure() {
    await db.query("INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING", [
      STICKER_KEY,
      newToken(),
    ]);
  }

  /** @returns {Promise<string>} */
  async function current() {
    const token = await settings.get(STICKER_KEY);
    if (token) return token;
    await ensure();
    return settings.get(STICKER_KEY);
  }

  return {
    ensure,
    current,

    /** @returns {Promise<string>} the new token */
    async rotate() {
      const token = newToken();
      await settings.set(STICKER_KEY, token);
      return token;
    },

    /**
     * Constant-time comparison with the current token.
     * @param {unknown} given
     */
    async matches(given) {
      if (typeof given !== "string" || given.length === 0 || given.length > 128) return false;
      const expected = Buffer.from(await current());
      const actual = Buffer.from(given);
      return actual.length === expected.length && timingSafeEqual(actual, expected);
    },
  };
}
