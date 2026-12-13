import { HttpError } from "./errors.js";

/**
 * Audit log (audit_log table, docs/service-tokens-plan.md 3.6). Who did what, with no personal data:
 * actors are services (client id), devices (device id), phones (no id) or unknown callers.
 * Actions: job.create (service), job.refused.quota, job.refused.scope, token.rejected.
 * Rows older than the retention (SIPSI_AUDIT_RETENTION_DAYS, default 90) are purged hourly.
 */
export const DEFAULT_AUDIT_RETENTION_DAYS = 90;
export const ACTOR_TYPES = Object.freeze(["service", "phone", "device", "unknown"]);
const REJECT_LOG_EVERY_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_PAGE = 50;
const MAX_PAGE = 200;
const STORED_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z?$/;

/** @param {number} ms @returns {string} ISO without the trailing Z (the stored form). */
export function toStamp(ms) {
  return new Date(ms).toISOString().replace("Z", "");
}

/**
 * @param {{ db: import("./db.js").Database, retentionDays?: number, now?: () => number }} deps
 */
export function createAuditLog({ db, retentionDays = DEFAULT_AUDIT_RETENTION_DAYS, now = () => Date.now() }) {
  /** Last time a token.rejected line was written, per client (or "unknown"). Bounded in size. @type {Map<string, number>} */
  const lastRejectLine = new Map();

  /**
   * One audit row.
   * @param {{ actorType: string, actorId?: string | null, action: string, jobId?: string | null, leafletId?: string | null, sheets?: number | null, reason?: string | null, jti?: string | null }} entry
   * @param {import("./db.js").Query} [q] inside a transaction, the row commits with the change it records
   */
  async function write(entry, q = db.query) {
    await q(
      'INSERT INTO audit_log ("at", actor_type, actor_id, action, job_id, leaflet_id, sheets, reason, jti) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [
        toStamp(now()),
        entry.actorType,
        entry.actorId ?? null,
        entry.action,
        entry.jobId ?? null,
        entry.leafletId ?? null,
        entry.sheets ?? null,
        entry.reason ?? null,
        entry.jti ?? null,
      ],
    );
  }

  return {
    write,
    /**
     * token.rejected, at most one line per client per minute: a bad client cannot fill the table.
     * @param {{ clientId?: string | null, reason: string, jti?: string | null }} rejection
     * @returns {Promise<boolean>} true when a line was written
     */
    async writeRejected({ clientId = null, reason, jti = null }) {
      const key = clientId ?? "unknown";
      const at = now();
      const last = lastRejectLine.get(key);
      if (last !== undefined && at - last < REJECT_LOG_EVERY_MS) return false;
      if (lastRejectLine.size > 1000) {
        for (const [k, t] of lastRejectLine) if (at - t >= REJECT_LOG_EVERY_MS) lastRejectLine.delete(k);
      }
      lastRejectLine.set(key, at);
      await write({
        actorType: clientId ? "service" : "unknown",
        actorId: clientId,
        action: "token.rejected",
        reason,
        jti,
      });
      return true;
    },

    /**
     * Newest first. `before` is the `at` of the last row of the previous page (nextBefore).
     * @param {{ actorType?: string, limit?: number, before?: string }} [filter]
     * @returns {Promise<{ items: object[], nextBefore: string | null }>}
     */
    async list({ actorType, limit = DEFAULT_PAGE, before } = {}) {
      const where = [];
      const params = [];
      if (actorType !== undefined) {
        if (!ACTOR_TYPES.includes(actorType)) throw new HttpError(400, `actorType must be one of ${ACTOR_TYPES.join(", ")}`);
        params.push(actorType);
        where.push(`actor_type = $${params.length}`);
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) {
        throw new HttpError(400, `limit must be a whole number from 1 to ${MAX_PAGE}`);
      }
      if (before !== undefined) {
        if (typeof before !== "string" || !STORED_STAMP.test(before)) {
          throw new HttpError(400, "before must be an ISO timestamp, such as the nextBefore of the previous page");
        }
        params.push(toStamp(Date.parse(before.endsWith("Z") ? before : `${before}Z`)));
        where.push(`"at" < $${params.length}`);
      }
      params.push(limit + 1);
      const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const { rows } = await db.query(
        `SELECT * FROM audit_log ${clause} ORDER BY "at" DESC, id DESC LIMIT $${params.length}`,
        params,
      );
      const hasMore = rows.length > limit;
      const items = rows.slice(0, limit).map(toAuditDto);
      return { items, nextBefore: hasMore ? items[items.length - 1].at : null };
    },

    /**
     * Removes rows older than the retention.
     * @returns {Promise<{ deleted: number }>}
     */
    async purge() {
      const cutoff = toStamp(now() - retentionDays * DAY_MS);
      const result = await db.query('DELETE FROM audit_log WHERE "at" < $1', [cutoff]);
      return { deleted: result.rowCount };
    },

    retentionDays,
  };
}

/** @param {object} row an audit_log row */
export function toAuditDto(row) {
  return {
    id: row.id,
    at: row.at,
    actorType: row.actor_type,
    actorId: row.actor_id ?? null,
    action: row.action,
    jobId: row.job_id ?? null,
    leafletId: row.leaflet_id ?? null,
    sheets: row.sheets ?? null,
    reason: row.reason ?? null,
    jti: row.jti ?? null,
  };
}
