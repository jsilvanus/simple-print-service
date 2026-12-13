/**
 * Sheet quotas. A scope is who prints: "phone:<session>", "device:<id>" (kiosk or tablet).
 * Limits per hour: one per scope type, plus one global cap across all scopes.
 * Defaults come from the plan (docs/plan.md); the admin UI will change them later.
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
 * transaction (under the quota lock) and the count and the insert see the same state.
 * @param {import("./db.js").Database} db
 * @param {typeof DEFAULT_LIMITS} limits
 */
export function createQuota(db, limits = DEFAULT_LIMITS) {
  /** @param {number} sheets @param {number} nowMs @param {import("./db.js").Query} q */
  async function checkGlobal(sheets, nowMs, q) {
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
   * @returns {number} Per-scope hourly limit.
   */
  function limitFor(scope) {
    return scope.startsWith("phone:") ? limits.phonePerHour : limits.devicePerHour;
  }

  return {
    limits,
    /**
     * Checks whether `sheets` more sheets fit for this scope and globally.
     * @param {{ scope: string, sheets: number, nowMs?: number }} input
     * @param {import("./db.js").Query} [q] query function (default: the database)
     * @returns {Promise<{ ok: true } | { ok: false, reason: "scope" | "global", limit: number, used: number }>}
     */
    async check({ scope, sheets, nowMs = Date.now() }, q = db.query) {
      const { rows } = await q(
        "SELECT COALESCE(SUM(sheets), 0)::int AS used FROM print_jobs WHERE scope = $1 AND status != 'CANCELLED' AND created_at >= $2",
        [scope, sinceIso(nowMs)],
      );
      const used = rows[0].used;
      const limit = limitFor(scope);
      if (used + sheets > limit) return { ok: false, reason: "scope", limit, used };
      return checkGlobal(sheets, nowMs, q);
    },
    /**
     * Only the global hourly cap. Used for jobs paid from a voucher: they skip the per-phone and
     * per-device limit, but still count against the whole printer.
     * @param {{ sheets: number, nowMs?: number }} input
     * @param {import("./db.js").Query} [q]
     * @returns {Promise<{ ok: true } | { ok: false, reason: "global", limit: number, used: number }>}
     */
    checkGlobal({ sheets, nowMs = Date.now() }, q = db.query) {
      return checkGlobal(sheets, nowMs, q);
    },
  };
}
