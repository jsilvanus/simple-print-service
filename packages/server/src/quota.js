/**
 * Sheet quotas. A scope is who prints: "phone:<session>", "device:<id>" (kiosk or tablet).
 * Limits per hour: one per scope type, plus one global cap across all scopes.
 * The defaults are in settings.js (LIMIT_DEFAULTS, see docs/plan.md); the admin changes them there,
 * and every check reads the current values.
 */
export const DEFAULT_LIMITS = Object.freeze({
  phonePerHour: 10,
  devicePerHour: 20,
  globalPerHour: 60,
});

const HOUR_MS = 60 * 60 * 1000;

/** Stored timestamps are ISO strings without the trailing Z (see leaflets.js). */
function sinceIso(nowMs) {
  return new Date(nowMs - HOUR_MS).toISOString().replace("Z", "");
}

/**
 * Every check takes an optional query function, so that the jobs store can run it inside its
 * transaction (under the quota lock) and the count, the limits and the insert see the same state.
 * @param {import("./db.js").Database} db
 * @param {Partial<typeof DEFAULT_LIMITS> | ((q: import("./db.js").Query) => Promise<typeof DEFAULT_LIMITS>)} [source]
 *   A function that reads the current limits (the app passes the settings store), or a fixed object
 *   (tests). Missing keys fall back to DEFAULT_LIMITS.
 */
export function createQuota(db, source = DEFAULT_LIMITS) {
  /** @param {import("./db.js").Query} q */
  const readLimits = async (q) => {
    const current = typeof source === "function" ? await source(q) : source;
    return { ...DEFAULT_LIMITS, ...current };
  };

  /** @param {number} sheets @param {number} nowMs @param {import("./db.js").Query} q @param {typeof DEFAULT_LIMITS} limits */
  async function checkGlobal(sheets, nowMs, q, limits) {
    const { rows } = await q(
      "SELECT COALESCE(SUM(sheets), 0)::int AS used FROM print_jobs WHERE status != 'CANCELLED' AND created_at >= $1",
      [sinceIso(nowMs)],
    );
    const globalUsed = rows[0].used;
    if (globalUsed + sheets > limits.globalPerHour) {
      return { ok: false, reason: "global", limit: limits.globalPerHour, used: globalUsed };
    }
    return { ok: true };
  }

  /**
   * @param {string} scope "phone:..." or "device:..."
   * @param {typeof DEFAULT_LIMITS} limits
   * @returns {number} Per-scope hourly limit.
   */
  function limitFor(scope, limits) {
    return scope.startsWith("phone:") ? limits.phonePerHour : limits.devicePerHour;
  }

  return {
    /**
     * Checks whether `sheets` more sheets fit for this scope and globally.
     * @param {{ scope: string, sheets: number, nowMs?: number }} input
     * @param {import("./db.js").Query} [q] query function (default: the database)
     * @returns {Promise<{ ok: true } | { ok: false, reason: "scope" | "global", limit: number, used: number }>}
     */
    async check({ scope, sheets, nowMs = Date.now() }, q = db.query) {
      const limits = await readLimits(q);
      const { rows } = await q(
        "SELECT COALESCE(SUM(sheets), 0)::int AS used FROM print_jobs WHERE scope = $1 AND status != 'CANCELLED' AND created_at >= $2",
        [scope, sinceIso(nowMs)],
      );
      const used = rows[0].used;
      const limit = limitFor(scope, limits);
      if (used + sheets > limit) return { ok: false, reason: "scope", limit, used };
      return checkGlobal(sheets, nowMs, q, limits);
    },
    /**
     * Only the global hourly cap. Used for jobs paid from a voucher: they skip the per-phone and
     * per-device limit, but still count against the whole printer.
     * @param {{ sheets: number, nowMs?: number }} input
     * @param {import("./db.js").Query} [q]
     * @returns {Promise<{ ok: true } | { ok: false, reason: "global", limit: number, used: number }>}
     */
    async checkGlobal({ sheets, nowMs = Date.now() }, q = db.query) {
      return checkGlobal(sheets, nowMs, q, await readLimits(q));
    },
  };
}
