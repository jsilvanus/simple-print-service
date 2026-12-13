import { randomUUID } from "node:crypto";
import { HttpError } from "./errors.js";
import { isServiceScope } from "./quota.js";

export const MAX_COPIES = 10;
/** A service client may have this many jobs waiting before new ones are refused (queue guard). */
export const SERVICE_QUEUE_LIMIT = 20;
/** Idempotency-Key: a retry within this window returns the original job. */
export const IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60 * 1000;
const STATUSES = ["QUEUED", "PRINTING", "DONE", "FAILED", "CANCELLED"];
const ADMIN_PAGE_DEFAULT = 50;
const ADMIN_PAGE_MAX = 200;
// Stored timestamps: ISO without the trailing Z, milliseconds optional.
const STORED_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z?$/;

/** @returns {string} ISO timestamp without a trailing Z. */
function now() {
  return new Date().toISOString().replace("Z", "");
}

/**
 * Who a job is attributed to in the log: "service:<client_id>", "device:<id>" or "phone" (no session id).
 * @param {string} scope
 */
export function actorOf(scope) {
  if (isServiceScope(scope) || scope.startsWith("device:")) return scope;
  return "phone";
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
 * Admin view of a job: the public DTO plus the leaflet title, the scope (who prints) and the actor.
 * Only the admin list and cancel answer with this shape.
 * @param {object} row a print_jobs row joined with leaflets.title as leaflet_title
 */
export function toAdminJobDto(row) {
  return { ...toJobDto(row), leafletTitle: row.leaflet_title ?? null, scope: row.scope, actor: row.actor ?? null };
}

/** Serialises quota checks and job inserts across all replicas (pg_advisory_xact_lock). */
const QUOTA_LOCK = 730_011_002;

const QUOTA_MESSAGES = {
  global: "the printer has reached its hourly limit, try again later",
  scope: "this device has reached its hourly sheet limit, try again later",
  service: "this service has reached its hourly sheet limit, try again later",
  "service-day": "this service has reached its daily sheet limit, try again tomorrow",
  "service-total": "the services together have reached their hourly sheet limit, try again later",
  queue: "this service already has too many jobs waiting, try again later",
};
/** Seconds a service client should wait after a queue refusal (the printer drains the queue meanwhile). */
const QUEUE_RETRY_SECONDS = 60;

/**
 * A quota or queue refusal: 429 with the numbers, and Retry-After for service callers.
 * @param {{ reason: string, limit: number, used: number, retryAfterSeconds?: number }} verdict
 */
function quotaError(verdict) {
  const error = new HttpError(429, QUOTA_MESSAGES[verdict.reason] ?? QUOTA_MESSAGES.scope, {
    details: { limit: verdict.limit, used: verdict.used, reason: verdict.reason },
    headers: verdict.retryAfterSeconds ? { "Retry-After": String(verdict.retryAfterSeconds) } : undefined,
  });
  error.refusal = verdict.reason;
  return error;
}

/**
 * Print jobs. A job is created QUEUED; the agent claims it and reports the result.
 * Quota is checked when the job is created, and the sheets are counted from then on.
 * A job made under a voucher (options.voucherId) is paid from the voucher instead of the
 * per-scope limit; it still counts against the global hourly cap.
 *
 * Creating a job is one transaction: the quota check, the voucher spend and the insert commit
 * together or not at all. The quota lock makes the check see every job already committed.
 *
 * Service callers (scope "service:<client_id>") also get: the serviceAllowed gate on the leaflet,
 * an Idempotency-Key (a repeat returns the original job, charges nothing), the queue guard and an
 * audit row for each created or refused job (docs/service-tokens-plan.md, 3.3 to 3.6).
 * @param {{
 *   db: import("./db.js").Database,
 *   quota: ReturnType<import("./quota.js").createQuota>,
 *   leaflets: {
 *     has: (id: string) => Promise<boolean>,
 *     isActive?: (id: string) => Promise<boolean>,
 *     isVoucherUpload?: (id: string) => Promise<boolean>,
 *     isServiceAllowed?: (id: string) => Promise<boolean>,
 *   },
 *   vouchers?: ReturnType<import("./vouchers.js").createVoucherStore> | null,
 *   audit?: ReturnType<import("./audit.js").createAuditLog> | null,
 *   onCreated?: () => unknown,
 *   isDispatched?: (id: string) => boolean,
 * }} deps
 */
export function createJobStore({
  db,
  quota,
  leaflets,
  vouchers = null,
  audit = null,
  onCreated = () => {},
  isDispatched = () => false,
}) {
  /** @param {string} id @param {import("./db.js").Query} [q] */
  async function selectOne(id, q = db.query) {
    const { rows } = await q("SELECT * FROM print_jobs WHERE id = $1", [id]);
    return rows[0];
  }

  /** @param {string} id */
  async function selectAdminOne(id) {
    const { rows } = await db.query(
      "SELECT print_jobs.*, leaflets.title AS leaflet_title FROM print_jobs JOIN leaflets ON leaflets.id = print_jobs.leaflet_id WHERE print_jobs.id = $1",
      [id],
    );
    return rows[0];
  }

  /**
   * The job a service client got for this Idempotency-Key within the last 24 hours, if any.
   * @param {string} clientScope "service:<client_id>"
   * @param {string} key
   * @param {import("./db.js").Query} [q]
   */
  async function replayFor(clientScope, key, q = db.query) {
    const cutoff = new Date(Date.now() - IDEMPOTENCY_WINDOW_MS).toISOString().replace("Z", "");
    const { rows } = await q(
      "SELECT job_id FROM idempotency_keys WHERE client_id = $1 AND key = $2 AND created_at >= $3",
      [clientScope.slice("service:".length), key, cutoff],
    );
    if (!rows[0]) return null;
    const job = await selectOne(rows[0].job_id, q);
    return job ? toJobDto(job) : null;
  }

  /**
   * Places one job. Returns the job and whether it is a replay of an earlier request.
   * @returns {Promise<{ job: ReturnType<typeof toJobDto>, replayed: boolean }>}
   */
  async function place(scope, body, { voucherId = null, upload = null, idempotencyKey = null, jti = null } = {}) {
    const service = isServiceScope(scope);
    // A service caller never pays from a voucher: vouchers are for people at the phone.
    const voucher = service ? null : voucherId;
    if (service && idempotencyKey) {
      const replay = await replayFor(scope, idempotencyKey);
      if (replay) return { job: replay, replayed: true };
    }

    const input = body ?? {};
    if (typeof input.leafletId !== "string" || !(await leaflets.has(input.leafletId))) {
      throw new HttpError(400, "leafletId must name an existing leaflet with a PDF");
    }
    if (upload) {
      if (!voucher || typeof leaflets.isVoucherUpload !== "function" || !(await leaflets.isVoucherUpload(input.leafletId))) {
        throw new HttpError(400, "leafletId must name a voucher upload");
      }
    } else if (typeof leaflets.isActive === "function" && !(await leaflets.isActive(input.leafletId))) {
      throw new HttpError(400, "leaflet is not currently active");
    }
    if (service && typeof leaflets.isServiceAllowed === "function" && !(await leaflets.isServiceAllowed(input.leafletId))) {
      throw new HttpError(403, "leaflet not allowed for services");
    }
    const copies = input.copies ?? 1;
    if (!Number.isInteger(copies) || copies < 1 || copies > MAX_COPIES) {
      throw new HttpError(400, `copies must be a whole number from 1 to ${MAX_COPIES}`);
    }
    const color = input.color ?? true;
    if (typeof color !== "boolean") throw new HttpError(400, "color must be true or false");
    // One sheet per copy for catalogue leaflets; duplex and page counts come with the generators (task 9).
    // A voucher upload counts its pages times its copies (the caller computes it).
    const sheets = upload ? upload.sheets : copies;
    if (voucher && !vouchers) throw new HttpError(403, "vouchers are not enabled");

    const id = randomUUID();
    const stamp = now();
    const actor = actorOf(scope);
    let result;
    try {
      result = await db.tx(async (q) => {
        await q("SELECT pg_advisory_xact_lock($1)", [QUOTA_LOCK]);
        if (service && idempotencyKey) {
          // Under the lock: a duplicate that raced the first request sees its committed job here.
          const replay = await replayFor(scope, idempotencyKey, q);
          if (replay) return { job: replay, replayed: true };
        }
        if (service) {
          const { rows } = await q("SELECT COUNT(*)::int AS waiting FROM print_jobs WHERE scope = $1 AND status = 'QUEUED'", [scope]);
          if (rows[0].waiting >= SERVICE_QUEUE_LIMIT) {
            throw quotaError({ reason: "queue", limit: SERVICE_QUEUE_LIMIT, used: rows[0].waiting, retryAfterSeconds: QUEUE_RETRY_SECONDS });
          }
        }
        const verdict = voucher ? await quota.checkGlobal({ sheets }, q) : await quota.check({ scope, sheets }, q);
        if (!verdict.ok) throw quotaError(verdict);
        if (voucher) await vouchers.consume(voucher, sheets, id, scope, q);
        await q(
          "INSERT INTO print_jobs (id, leaflet_id, scope, copies, color, sheets, status, error, created_at, updated_at, voucher_id, actor) VALUES ($1, $2, $3, $4, $5, $6, 'QUEUED', NULL, $7, $8, $9, $10)",
          [id, input.leafletId, scope, copies, color ? 1 : 0, sheets, stamp, stamp, voucher, actor],
        );
        if (service && idempotencyKey) {
          // An expired key (older than 24 hours) may be reused: the row is replaced, under the lock.
          await q(
            "INSERT INTO idempotency_keys (client_id, key, job_id, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT (client_id, key) DO UPDATE SET job_id = EXCLUDED.job_id, created_at = EXCLUDED.created_at",
            [scope.slice("service:".length), idempotencyKey, id, stamp],
          );
        }
        if (service && audit) {
          await audit.write(
            { actorType: "service", actorId: scope.slice("service:".length), action: "job.create", jobId: id, leafletId: input.leafletId, sheets, jti },
            q,
          );
        }
        return { job: toJobDto(await selectOne(id, q)), replayed: false };
      });
    } catch (error) {
      // The transaction rolled back; the refusal itself is still recorded (service callers only).
      if (service && audit && error instanceof HttpError && error.refusal) {
        await audit
          .write({
            actorType: "service",
            actorId: scope.slice("service:".length),
            action: "job.refused.quota",
            leafletId: input.leafletId,
            sheets,
            reason: error.refusal,
            jti,
          })
          .catch(() => {});
      }
      throw error;
    }
    if (!result.replayed) await onCreated();
    return result;
  }

  return {
    /**
     * @param {string} scope Who prints ("phone:...", "device:..." or "service:...").
     * @param {unknown} body {leafletId, copies?, color?}
     * @param {{ voucherId?: string | null, upload?: { sheets: number } | null }} [options]
     *   voucherId: set when the request carries a valid voucher token.
     *   upload: internal only (never set from a request). The leaflet is a hidden voucher upload, which is
     *   inactive by design, so the active check is skipped; its sheet count (pages x copies) is given here.
     */
    async create(scope, body, options = {}) {
      return (await place(scope, body, options)).job;
    },

    /**
     * A job from a service client, with its Idempotency-Key.
     * @param {string} scope "service:<client_id>"
     * @param {unknown} body
     * @param {{ idempotencyKey: string, jti?: string | null }} options
     * @returns {Promise<{ job: ReturnType<typeof toJobDto>, replayed: boolean }>} replayed: the original job, nothing charged
     */
    async createForService(scope, body, { idempotencyKey, jti = null }) {
      return place(scope, body, { idempotencyKey, jti });
    },

    /**
     * Returns a job only to the scope that created it (others get 404, so ids cannot be probed).
     * @param {string} id @param {string} scope
     */
    async getForScope(id, scope) {
      const row = await selectOne(id);
      if (!row || row.scope !== scope) throw new HttpError(404, "job not found");
      return toJobDto(row);
    },

    /**
     * Queued jobs the agent hub may send, oldest first, skipping ids in `exclude`.
     * @param {Set<string>} exclude
     */
    async nextQueued(exclude) {
      const { rows } = await db.query(
        "SELECT print_jobs.id, print_jobs.leaflet_id, print_jobs.copies, print_jobs.color, leaflets.sides FROM print_jobs JOIN leaflets ON leaflets.id = print_jobs.leaflet_id WHERE print_jobs.status = 'QUEUED' ORDER BY print_jobs.created_at, print_jobs.id LIMIT 50",
      );
      return rows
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
    async listForScope(scope) {
      const { rows } = await db.query(
        "SELECT * FROM print_jobs WHERE scope = $1 ORDER BY created_at DESC, id LIMIT 100",
        [scope],
      );
      return rows.map(toJobDto);
    },

    /**
     * Admin list, newest first. Filters are optional; `before` is the created_at of the last
     * item of the previous page (nextBefore). Ties on created_at at a page edge are not repeated,
     * but two jobs in the same millisecond are unlikely in practice.
     * @param {{ status?: string, leafletId?: string, scope?: string, limit?: number, before?: string }} [filter]
     * @returns {Promise<{ items: ReturnType<typeof toAdminJobDto>[], nextBefore: string | null }>}
     */
    async listAll(filter = {}) {
      const { status, leafletId, scope, before } = filter;
      const where = [];
      const params = [];
      if (status !== undefined) {
        if (!STATUSES.includes(status)) throw new HttpError(400, `status must be one of ${STATUSES.join(", ")}`);
        params.push(status);
        where.push(`print_jobs.status = $${params.length}`);
      }
      if (leafletId !== undefined) {
        if (typeof leafletId !== "string" || !leafletId) throw new HttpError(400, "leafletId must be a non-empty string");
        params.push(leafletId);
        where.push(`print_jobs.leaflet_id = $${params.length}`);
      }
      if (scope !== undefined) {
        if (typeof scope !== "string" || !scope) throw new HttpError(400, "scope must be a non-empty string");
        params.push(scope);
        where.push(`print_jobs.scope = $${params.length}`);
      }
      const pageSize = filter.limit ?? ADMIN_PAGE_DEFAULT;
      if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > ADMIN_PAGE_MAX) {
        throw new HttpError(400, `limit must be a whole number from 1 to ${ADMIN_PAGE_MAX}`);
      }
      if (before !== undefined) {
        const ms = typeof before === "string" && STORED_STAMP.test(before) ? Date.parse(before.endsWith("Z") ? before : `${before}Z`) : NaN;
        if (!Number.isFinite(ms)) throw new HttpError(400, "before must be an ISO timestamp, such as the nextBefore of the previous page");
        params.push(new Date(ms).toISOString().replace("Z", ""));
        where.push(`print_jobs.created_at < $${params.length}`);
      }
      params.push(pageSize + 1);
      const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
      const { rows } = await db.query(
        `SELECT print_jobs.*, leaflets.title AS leaflet_title FROM print_jobs JOIN leaflets ON leaflets.id = print_jobs.leaflet_id ${clause} ORDER BY print_jobs.created_at DESC, print_jobs.id DESC LIMIT $${params.length}`,
        params,
      );
      const hasMore = rows.length > pageSize;
      const items = rows.slice(0, pageSize).map(toAdminJobDto);
      return { items, nextBefore: hasMore ? items[items.length - 1].createdAt : null };
    },

    /**
     * Cancels a job that is still QUEUED and has not been handed to a printer.
     * @param {string} id
     */
    async cancel(id) {
      if (!(await selectOne(id))) throw new HttpError(404, "job not found");
      if (isDispatched(id)) throw new HttpError(409, "job has already been sent to a printer");
      // Conditional on status, so a job that moved on in the meantime is not changed.
      const changed = await db.query(
        "UPDATE print_jobs SET status = 'CANCELLED', error = NULL, updated_at = $1 WHERE id = $2 AND status = 'QUEUED'",
        [now(), id],
      );
      if (changed.rowCount === 0) throw new HttpError(409, "only queued jobs can be cancelled");
      return toAdminJobDto(await selectAdminOne(id));
    },

    /**
     * Moves a job to a new status (used by the agent protocol).
     * @param {string} id @param {string} status @param {string | null} [error]
     */
    async setStatus(id, status, error = null) {
      if (!STATUSES.includes(status)) throw new HttpError(400, "unknown job status");
      if (!(await selectOne(id))) throw new HttpError(404, "job not found");
      await db.query("UPDATE print_jobs SET status = $1, error = $2, updated_at = $3 WHERE id = $4", [status, error, now(), id]);
      return toJobDto(await selectOne(id));
    },

    /**
     * Idempotency keys older than 24 hours are no longer honoured; this removes them.
     * @returns {Promise<{ deleted: number }>}
     */
    async purgeIdempotencyKeys() {
      const cutoff = new Date(Date.now() - IDEMPOTENCY_WINDOW_MS).toISOString().replace("Z", "");
      const result = await db.query("DELETE FROM idempotency_keys WHERE created_at < $1", [cutoff]);
      return { deleted: result.rowCount };
    },
  };
}
