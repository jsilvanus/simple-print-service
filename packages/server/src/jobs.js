import { randomUUID } from "node:crypto";
import { HttpError } from "./errors.js";

const MAX_COPIES = 10;
const STATUSES = ["QUEUED", "PRINTING", "DONE", "FAILED", "CANCELLED"];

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
 * Print jobs. A job is created QUEUED; the agent (task 4) claims it and reports the result.
 * Quota is checked when the job is created, and the sheets are counted from then on.
 * @param {{ db: import("node:sqlite").DatabaseSync, quota: ReturnType<import("./quota.js").createQuota>, leaflets: { has: (id: string) => boolean } }} deps
 */
export function createJobStore({ db, quota, leaflets, onCreated = () => {} }) {
  const insert = db.prepare(
    "INSERT INTO print_jobs (id, leaflet_id, scope, copies, color, sheets, status, error, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'QUEUED', NULL, ?, ?)",
  );
  const selectOne = db.prepare("SELECT * FROM print_jobs WHERE id = ?");
  const selectForScope = db.prepare("SELECT * FROM print_jobs WHERE scope = ? ORDER BY created_at DESC, id LIMIT 100");
  const selectQueued = db.prepare(
    "SELECT print_jobs.id, print_jobs.leaflet_id, print_jobs.copies, print_jobs.color, leaflets.sides FROM print_jobs JOIN leaflets ON leaflets.id = print_jobs.leaflet_id WHERE print_jobs.status = 'QUEUED' ORDER BY print_jobs.created_at, print_jobs.id LIMIT 50",
  );
  const setStatus = db.prepare("UPDATE print_jobs SET status = ?, error = ?, updated_at = ? WHERE id = ?");

  return {
    /**
     * @param {string} scope Who prints ("phone:..." or "device:...").
     * @param {unknown} body {leafletId, copies?, color?}
     */
    create(scope, body) {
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
      const verdict = quota.check({ scope, sheets });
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
      insert.run(id, input.leafletId, scope, copies, color ? 1 : 0, sheets, stamp, stamp);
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
