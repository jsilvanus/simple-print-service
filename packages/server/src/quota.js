/**
 * Sheet quotas. A scope is who prints: "phone:<session>", "device:<id>" (kiosk or tablet) or
 * "service:<client_id>" (a Tunnus service client, see caller.js).
 *
 * Limits: one per phone, one per device, one per service client (hourly and daily, with per-client
 * overrides in service_limits), one for all services together, and one global hourly cap across
 * every scope. Services therefore never take more than their share of the printer: the phones keep
 * the rest of the global cap (docs/service-tokens-plan.md, 3.5).
 * The defaults are in settings.js (LIMIT_DEFAULTS, see docs/plan.md); the admin changes them there,
 * and every check reads the current values.
 */
export const DEFAULT_LIMITS = Object.freeze({
  phonePerHour: 10,
  devicePerHour: 20,
  globalPerHour: 60,
  servicePerHour: 30,
  servicePerDay: 100,
  serviceTotalPerHour: 40,
});

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const SERVICE_PREFIX = "service:";

/** @param {string} scope @returns {boolean} true for a service client's scope. */
export function isServiceScope(scope) {
  return typeof scope === "string" && scope.startsWith(SERVICE_PREFIX);
}

/** Stored timestamps are ISO strings without the trailing Z (see leaflets.js). */
function sinceIso(nowMs, windowMs = HOUR_MS) {
  return new Date(nowMs - windowMs).toISOString().replace("Z", "");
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

  /**
   * Sheets counted in a window. `where` is a SQL condition on print_jobs; the window starts windowMs before nowMs.
   * @param {import("./db.js").Query} q
   */
  async function sheetsSince(q, where, params, nowMs, windowMs = HOUR_MS) {
    const { rows } = await q(
      `SELECT COALESCE(SUM(sheets), 0)::int AS used FROM print_jobs WHERE ${where} AND status != 'CANCELLED' AND created_at >= $${params.length + 1}`,
      [...params, sinceIso(nowMs, windowMs)],
    );
    return rows[0].used;
  }

  /**
   * Seconds until the oldest counted job leaves the window: the earliest moment some sheets come back.
   * @param {import("./db.js").Query} q
   */
  async function retryAfter(q, where, params, nowMs, windowMs) {
    const { rows } = await q(
      `SELECT MIN(created_at) AS oldest FROM print_jobs WHERE ${where} AND status != 'CANCELLED' AND created_at >= $${params.length + 1}`,
      [...params, sinceIso(nowMs, windowMs)],
    );
    const oldest = rows[0]?.oldest;
    if (!oldest) return 1;
    const oldestMs = Date.parse(oldest.endsWith("Z") ? oldest : `${oldest}Z`);
    return Math.min(Math.max(Math.ceil((oldestMs + windowMs - nowMs) / 1000), 1), windowMs / 1000);
  }

  /** @param {number} sheets @param {number} nowMs @param {import("./db.js").Query} q @param {typeof DEFAULT_LIMITS} limits */
  async function checkGlobal(sheets, nowMs, q, limits) {
    const globalUsed = await sheetsSince(q, "TRUE", [], nowMs);
    if (globalUsed + sheets > limits.globalPerHour) {
      return { ok: false, reason: "global", limit: limits.globalPerHour, used: globalUsed };
    }
    return { ok: true };
  }

  /**
   * Service client: its own hourly and daily limit (overrides from service_limits), the total for all
   * services for an hour, then the global cap. Refusals carry Retry-After.
   * @param {string} scope "service:<client_id>"
   * @param {number} sheets @param {number} nowMs @param {import("./db.js").Query} q @param {typeof DEFAULT_LIMITS} limits
   */
  async function checkService(scope, sheets, nowMs, q, limits) {
    const clientId = scope.slice(SERVICE_PREFIX.length);
    const { rows } = await q("SELECT per_hour, per_day FROM service_limits WHERE client_id = $1", [clientId]);
    const perHour = rows[0]?.per_hour ?? limits.servicePerHour;
    const perDay = rows[0]?.per_day ?? limits.servicePerDay;
    const refuse = async (reason, limit, used, where, params, windowMs) => ({
      ok: false,
      reason,
      limit,
      used,
      retryAfterSeconds: await retryAfter(q, where, params, nowMs, windowMs),
    });

    const hourUsed = await sheetsSince(q, "scope = $1", [scope], nowMs);
    if (hourUsed + sheets > perHour) {
      return refuse("service", perHour, hourUsed, "scope = $1", [scope], HOUR_MS);
    }
    const dayUsed = await sheetsSince(q, "scope = $1", [scope], nowMs, DAY_MS);
    if (dayUsed + sheets > perDay) {
      return refuse("service-day", perDay, dayUsed, "scope = $1", [scope], DAY_MS);
    }
    const totalUsed = await sheetsSince(q, "scope LIKE 'service:%'", [], nowMs);
    if (totalUsed + sheets > limits.serviceTotalPerHour) {
      return refuse("service-total", limits.serviceTotalPerHour, totalUsed, "scope LIKE 'service:%'", [], HOUR_MS);
    }
    const globalUsed = await sheetsSince(q, "TRUE", [], nowMs);
    if (globalUsed + sheets > limits.globalPerHour) {
      return refuse("global", limits.globalPerHour, globalUsed, "TRUE", [], HOUR_MS);
    }
    return { ok: true };
  }

  /**
   * @param {string} scope "phone:...", "device:..." or "service:..."
   * @param {typeof DEFAULT_LIMITS} limits
   * @returns {number} Per-scope hourly limit (phones and devices).
   */
  function limitFor(scope, limits) {
    return scope.startsWith("phone:") ? limits.phonePerHour : limits.devicePerHour;
  }

  return {
    /**
     * Checks whether `sheets` more sheets fit for this scope and globally.
     * @param {{ scope: string, sheets: number, nowMs?: number }} input
     * @param {import("./db.js").Query} [q] query function (default: the database)
     * @returns {Promise<{ ok: true } | { ok: false, reason: "scope" | "service" | "service-day" | "service-total" | "global", limit: number, used: number, retryAfterSeconds?: number }>}
     */
    async check({ scope, sheets, nowMs = Date.now() }, q = db.query) {
      const limits = await readLimits(q);
      if (isServiceScope(scope)) return checkService(scope, sheets, nowMs, q, limits);
      const used = await sheetsSince(q, "scope = $1", [scope], nowMs);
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
