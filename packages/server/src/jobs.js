import { randomUUID } from "node:crypto";
import { HttpError } from "./errors.js";

const MAX_COPIES = 10;
const STATUSES = ["QUEUED", "PRINTING", "DONE", "FAILED", "CANCELLED"];
const ADMIN_PAGE_DEFAULT = 50;
const ADMIN_PAGE_MAX = 200;
// Stored timestamps: ISO without the trailing Z, milliseconds optional.
const STORED_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z?$/;

/** @returns {string} ISO timestamp without a trailing Z. */
function now() {
  return new Date().toISOString().replace("Z", "");
}

/** @param {object} row */
export function toJobDto(row) {
  return {
    id: row.id,
    leafletId: row.leaflet_id,
    copies: row.copies,
    color: row.color === 1,
    sheets: row.sheets,
    status: row.status,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Admin view of a job: the public DTO plus the leaflet title and the scope (who prints).
 * Only the admin list and cancel answer with this shape.
 * @param {object} row a print_jobs row joined with leaflets.title as leaflet_title
 */
export function toAdminJobDto(row) {
  return { ...toJobDto(row), leafletTitle: row.leaflet_title ?? null, scope: row.scope };
}

/**
 * Print jobs. A job is created QUEUED; the agent (task 4) claims it and reports the result.
 * Quota is checked when the job is created, and the sheets are counted from then on.
 * A job made under a voucher (options.voucherId) is paid from the voucher instead of the
 * per-scope limit; it still counts against the global hourly cap.
 * @param {{
 *   db: import("node:sqlite").DatabaseSync,
 *   quota: ReturnType<import("./quota.js").createQuota>,
 *   leaflets: { has: (id: string) => boolean },
 *   vouchers?: ReturnType<import("./vouchers.js").createVoucherStore> | null,
 * }} deps
 */
export function createJobStore({ db, quota, leaflets, vouchers = null, onCreated = () => {}, isDispatched = () => false }) {
  const insert = db.prepare(
    "INSERT INTO print_jobs (id, leaflet_id, scope, copies, color, sheets, status, error, created_at, updated_at, voucher_id) VALUES (?, ?, ?, ?, ?, ?, 'QUEUED', NULL, ?, ?, ?)",
  );
  const selectOne = db.prepare("SELECT * FROM print_jobs WHERE id = ?");
  const selectForScope = db.prepare("SELECT * FROM print_jobs WHERE scope = ? ORDER BY created_at DESC, id LIMIT 100");
  const selectQueued = db.prepare(
    "SELECT print_jobs.id, print_jobs.leaflet_id, print_jobs.copies, print_jobs.color, leaflets.sides FROM print_jobs JOIN leaflets ON leaflets.id = print_jobs.leaflet_id WHERE print_jobs.status = 'QUEUED' ORDER BY print_jobs.created_at, print_jobs.id LIMIT 50",
  );
  const setStatus = db.prepare("UPDATE print_jobs SET status = ?, error = ?, updated_at = ? WHERE id = ?");
  const selectAdminOne = db.prepare(
    "SELECT print_jobs.*, leaflets.title AS leaflet_title FROM print_jobs JOIN leaflets ON leaflets.id = print_jobs.leaflet_id WHERE print_jobs.id = ?",
  );
  const cancelQueued = db.prepare(
    "UPDATE print_jobs SET status = 'CANCELLED', error = NULL, updated_at = ? WHERE id = ? AND status = 'QUEUED'",
  );

  return {
    /**
     * @param {string} scope Who prints ("phone:..." or "device:...").
     * @param {unknown} body {leafletId, copies?, color?}
     * @param {{ voucherId?: string | null }} [options] set when the request carries a valid voucher token
     */
    create(scope, body, { voucherId = null } = {}) {
      const input = body ?? {};
      if (typeof input.leafletId !== "string" || !leaflets.has(input.leafletId)) {
        throw new HttpError(400, "leafletId must name an existing leaflet with a PDF");
      }
      if (typeof leaflets.isActive === "function" && !leaflets.isActive(input.leafletId)) {
        throw new HttpError(400, "leaflet is not currently active");
      }
      const copies = input.copies ?? 1;
      if (!Number.isInteger(copies) || copies < 1 || copies > MAX_COPIES) {
        throw new HttpError(400, `copies must be a whole number from 1 to ${MAX_COPIES}`);
      }
      const color = input.color ?? true;
      if (typeof color !== "boolean") throw new HttpError(400, "color must be true or false");
      // One sheet per copy for now; duplex and page counts come with the generators (task 9).
      const sheets = copies;
      if (voucherId && !vouchers) throw new HttpError(403, "vouchers are not enabled");
      const verdict = voucherId ? quota.checkGlobal({ sheets }) : quota.check({ scope, sheets });
      if (!verdict.ok) {
        const message =
          verdict.reason === "global"
            ? "the printer has reached its hourly limit, try again later"
            : "this device has reached its hourly sheet limit, try again later";
        const error = new HttpError(429, message);
        error.details = { limit: verdict.limit, used: verdict.used };
        throw error;
      }
      const id = randomUUID();
      const stamp = now();
      // The voucher spend and the job row commit together, or neither does.
      db.exec("BEGIN IMMEDIATE");
      try {
        if (voucherId) vouchers.consume(voucherId, sheets, id, scope);
        insert.run(id, input.leafletId, scope, copies, color ? 1 : 0, sheets, stamp, stamp, voucherId);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      onCreated();
      return toJobDto(selectOne.get(id));
    },

    /**
     * Returns a job only to the scope that created it (others get 404, so ids cannot be probed).
     * @param {string} id @param {string} scope
     */
    getForScope(id, scope) {
      const row = selectOne.get(id);
      if (!row || row.scope !== scope) throw new HttpError(404, "job not found");
      return toJobDto(row);
    },

    /**
     * Queued jobs the agent hub may send, oldest first, skipping ids in `exclude`.
     * @param {Set<string>} exclude
     */
    nextQueued(exclude) {
      return selectQueued
        .all()
        .filter((row) => !exclude.has(row.id))
        .map((row) => ({
          id: row.id,
          leafletId: row.leaflet_id,
          copies: row.copies,
          color: row.color === 1,
          sides: row.sides || "one-sided",
        }));
    },

    /** @param {string} scope */
    listForScope(scope) {
      return selectForScope.all(scope).map(toJobDto);
    },

    /**
     * Admin list, newest first. Filters are optional; `before` is the created_at of the last
     * item of the previous page (nextBefore). Ties on created_at at a page edge are not repeated,
     * but two jobs in the same millisecond are unlikely in practice.
     * @param {{ status?: string, leafletId?: string, scope?: string, limit?: number, before?: string }} [filter]
     * @returns {{ items: ReturnType<typeof toAdminJobDto>[], nextBefore: string | null }}
     */
    listAll(filter = {}) {
      const { status, leafletId, scope, before } = filter;
      const where = [];
      const params = [];
      if (status !== undefined) {
        if (!STATUSES.includes(status)) throw new HttpError(400, `status must be one of ${STATUSES.join(", ")}`);
        where.push("print_jobs.status = ?");
        params.push(status);
      }
      if (leafletId !== undefined) {
        if (typeof leafletId !== "string" || !leafletId) throw new HttpError(400, "leafletId must be a non-empty string");
        where.push("print_jobs.leaflet_id = ?");
        params.push(leafletId);
      }
      if (scope !== undefined) {
        if (typeof scope !== "string" || !scope) throw new HttpError(400, "scope must be a non-empty string");
        where.push("print_jobs.scope = ?");
        params.push(scope);
      }
      const pageSize = filter.limit ?? ADMIN_PAGE_DEFAULT;
      if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > ADMIN_PAGE_MAX) {
        throw new HttpError(400, `limit must be a whole number from 1 to ${ADMIN_PAGE_MAX}`);
      }
      if (before !== undefined) {
        const ms = typeof before === "string" && STORED_STAMP.test(before) ? Date.parse(before.endsWith("Z") ? before : `${before}Z`) : NaN;
        if (!Number.isFinite(ms)) throw new HttpError(400, "before must be an ISO timestamp, such as the nextBefore of the previous page");
        where.push("print_jobs.created_at < ?");
        params.push(new Date(ms).toISOString().replace("Z", ""));
      }
      const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const rows = db
        .prepare(
          `SELECT print_jobs.*, leaflets.title AS leaflet_title FROM print_jobs JOIN leaflets ON leaflets.id = print_jobs.leaflet_id ${clause} ORDER BY print_jobs.created_at DESC, print_jobs.id DESC LIMIT ?`,
        )
        .all(...params, pageSize + 1);
      const hasMore = rows.length > pageSize;
      const items = rows.slice(0, pageSize).map(toAdminJobDto);
      return { items, nextBefore: hasMore ? items[items.length - 1].createdAt : null };
    },

    /**
     * Cancels a job that is still QUEUED and has not been handed to a printer.
     * @param {string} id
     */
    cancel(id) {
      if (!selectOne.get(id)) throw new HttpError(404, "job not found");
      if (isDispatched(id)) throw new HttpError(409, "job has already been sent to a printer");
      const changed = cancelQueued.run(now(), id).changes;
      if (changed === 0) throw new HttpError(409, "only queued jobs can be cancelled");
      return toAdminJobDto(selectAdminOne.get(id));
    },

    /**
     * Moves a job to a new status (used by the agent protocol in task 4).
     * @param {string} id @param {string} status @param {string | null} [error]
     */
    setStatus(id, status, error = null) {
      if (!STATUSES.includes(status)) throw new HttpError(400, "unknown job status");
      if (!selectOne.get(id)) throw new HttpError(404, "job not found");
      setStatus.run(status, error, now(), id);
      return toJobDto(selectOne.get(id));
    },
  };
}
