import { HttpError } from "./errors.js";
import { LIMIT_MAX } from "./settings.js";

/**
 * Service clients (Tunnus client_credentials callers, see caller.js): per-client limit overrides and the
 * admin summary of who has printed (docs/service-tokens-plan.md, 3.5 and 3.6). "Today" means the last 24 hours.
 */
const CLIENT_ID = /^[A-Za-z0-9._-]{1,128}$/;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** @param {number} ms @returns {string} stored timestamp form (ISO without Z) */
function stampOf(ms) {
  return new Date(ms).toISOString().replace("Z", "");
}

/**
 * @param {{ db: import("./db.js").Database, settings: ReturnType<import("./settings.js").createSettingsStore>, now?: () => number }} deps
 */
export function createServiceAdmin({ db, settings, now = () => Date.now() }) {
  /**
   * @param {string} clientId
   * @param {{ perHour?: number | null, perDay?: number | null }} body  a field not sent keeps its override; null clears it
   */
  async function setClientLimits(clientId, body) {
    if (!CLIENT_ID.test(clientId)) throw new HttpError(400, "unknown service client id");
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new HttpError(400, "send perHour and perDay as a JSON object");
    }
    const unknown = Object.keys(body).filter((key) => key !== "perHour" && key !== "perDay");
    if (unknown.length) throw new HttpError(400, `unknown field: ${unknown.join(", ")}`);
    if (body.perHour === undefined && body.perDay === undefined) {
      throw new HttpError(400, "send perHour, perDay or both");
    }
    const { rows: current } = await db.query("SELECT per_hour, per_day FROM service_limits WHERE client_id = $1", [clientId]);
    // A field that is not sent keeps its current override; null removes it.
    const values = { perHour: current[0]?.per_hour ?? null, perDay: current[0]?.per_day ?? null };
    for (const name of ["perHour", "perDay"]) {
      if (body[name] === undefined) continue;
      const value = body[name];
      if (value !== null && (!Number.isInteger(value) || value < 0 || value > LIMIT_MAX)) {
        throw new HttpError(400, `${name} must be a whole number from 0 to ${LIMIT_MAX}, or null for the default`);
      }
      values[name] = value;
    }
    if (values.perHour === null && values.perDay === null) {
      await db.query("DELETE FROM service_limits WHERE client_id = $1", [clientId]);
    } else {
      await db.query(
        "INSERT INTO service_limits (client_id, per_hour, per_day) VALUES ($1, $2, $3) ON CONFLICT (client_id) DO UPDATE SET per_hour = EXCLUDED.per_hour, per_day = EXCLUDED.per_day",
        [clientId, values.perHour, values.perDay],
      );
    }
    return clientLimitView(clientId);
  }

  /** @param {string} clientId */
  async function clientLimitView(clientId) {
    const limits = await settings.getLimits();
    const { rows } = await db.query("SELECT per_hour, per_day FROM service_limits WHERE client_id = $1", [clientId]);
    const row = rows[0];
    return {
      clientId,
      perHour: row?.per_hour ?? limits.servicePerHour,
      perDay: row?.per_day ?? limits.servicePerDay,
      overridden: Boolean(row && (row.per_hour !== null || row.per_day !== null)),
      overrides: { perHour: row?.per_hour ?? null, perDay: row?.per_day ?? null },
    };
  }

  return {
    setClientLimits,
    clientLimitView,

    /**
     * Service clients seen in the job log, the audit log or the limit table, newest activity first.
     * @returns {Promise<{ items: object[] }>}
     */
    async summary() {
      const at = now();
      const hourStart = stampOf(at - HOUR_MS);
      const dayStart = stampOf(at - DAY_MS);
      const limits = await settings.getLimits();

      const last = await db.query(
        "SELECT scope, MAX(created_at) AS last_at FROM print_jobs WHERE scope LIKE 'service:%' GROUP BY scope",
      );
      const hour = await db.query(
        "SELECT scope, COALESCE(SUM(sheets), 0)::int AS sheets FROM print_jobs WHERE scope LIKE 'service:%' AND status != 'CANCELLED' AND created_at >= $1 GROUP BY scope",
        [hourStart],
      );
      const day = await db.query(
        "SELECT scope, COALESCE(SUM(sheets), 0)::int AS sheets FROM print_jobs WHERE scope LIKE 'service:%' AND status != 'CANCELLED' AND created_at >= $1 GROUP BY scope",
        [dayStart],
      );
      const refused = await db.query(
        "SELECT actor_id, COUNT(*)::int AS n FROM audit_log WHERE actor_type = 'service' AND action LIKE 'job.refused.%' AND \"at\" >= $1 GROUP BY actor_id",
        [dayStart],
      );
      const rejected = await db.query(
        "SELECT actor_id, COUNT(*)::int AS n FROM audit_log WHERE action = 'token.rejected' AND \"at\" >= $1 GROUP BY actor_id",
        [dayStart],
      );
      const overrides = await db.query("SELECT client_id FROM service_limits");

      const clients = new Map();
      const entry = (clientId) => {
        if (!clients.has(clientId)) {
          clients.set(clientId, {
            clientId,
            lastJobAt: null,
            sheetsLastHour: 0,
            sheetsLastDay: 0,
            refusalsLastDay: 0,
            rejectedTokensLastDay: 0,
          });
        }
        return clients.get(clientId);
      };
      const idOf = (scope) => scope.slice("service:".length);
      for (const row of last.rows) entry(idOf(row.scope)).lastJobAt = row.last_at;
      for (const row of hour.rows) entry(idOf(row.scope)).sheetsLastHour = row.sheets;
      for (const row of day.rows) entry(idOf(row.scope)).sheetsLastDay = row.sheets;
      for (const row of refused.rows) if (row.actor_id) entry(row.actor_id).refusalsLastDay = row.n;
      for (const row of rejected.rows) if (row.actor_id) entry(row.actor_id).rejectedTokensLastDay = row.n;
      for (const row of overrides.rows) entry(row.client_id);

      const { rows: limitRows } = await db.query("SELECT client_id, per_hour, per_day FROM service_limits");
      const byClient = new Map(limitRows.map((row) => [row.client_id, row]));
      const items = [...clients.values()].map((item) => {
        const row = byClient.get(item.clientId);
        return {
          ...item,
          perHour: row?.per_hour ?? limits.servicePerHour,
          perDay: row?.per_day ?? limits.servicePerDay,
          overridden: Boolean(row && (row.per_hour !== null || row.per_day !== null)),
        };
      });
      items.sort((a, b) => (b.lastJobAt ?? "").localeCompare(a.lastJobAt ?? "") || a.clientId.localeCompare(b.clientId));
      return { items };
    },
  };
}
