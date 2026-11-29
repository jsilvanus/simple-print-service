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
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {typeof DEFAULT_LIMITS} limits
 */
export function createQuota(db, limits = DEFAULT_LIMITS) {
  const sumForScope = db.prepare(
    "SELECT COALESCE(SUM(sheets), 0) AS used FROM print_jobs WHERE scope = ? AND status != 'CANCELLED' AND created_at >= ?",
  );
  const sumGlobal = db.prepare(
    "SELECT COALESCE(SUM(sheets), 0) AS used FROM print_jobs WHERE status != 'CANCELLED' AND created_at >= ?",
  );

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
     * @returns {{ ok: true } | { ok: false, reason: "scope" | "global", limit: number, used: number }}
     */
    check({ scope, sheets, nowMs = Date.now() }) {
      const since = sinceIso(nowMs);
      const used = sumForScope.get(scope, since).used;
      const limit = limitFor(scope);
      if (used + sheets > limit) return { ok: false, reason: "scope", limit, used };
      const globalUsed = sumGlobal.get(since).used;
      if (globalUsed + sheets > limits.globalPerHour) {
        return { ok: false, reason: "global", limit: limits.globalPerHour, used: globalUsed };
      }
      return { ok: true };
    },
  };
}
