import { randomBytes, randomInt, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { HttpError } from "./errors.js";

/**
 * Print vouchers for free-form printing (docs/plan.md, "Print vouchers"). A deacon issues a code
 * and a PIN; the holder redeems both on the phone UI and gets a short-lived token. Store no
 * personal data: the only free text is an optional purpose.
 */

/** No 0, 1, I, L or O, so that a code read aloud or copied by hand is not confused. */
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const CODE_LENGTH = 8;

export const VOUCHER_DEFAULTS = Object.freeze({ sheets: 50, expiresInDays: 30 });
export const VOUCHER_MAX = Object.freeze({ sheets: 500, expiresInDays: 365, purpose: 200 });

/** Failed redeem attempts per code inside the sliding window before the code is locked. */
export const ATTEMPT_LIMIT = 5;
export const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
/** Bound on how many codes the attempt counter remembers at once. */
const MAX_TRACKED_CODES = 10000;

const DAY_MS = 24 * 60 * 60 * 1000;
const SCRYPT = Object.freeze({ N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const KEY_LENGTH = 32;
/** Used for unknown codes so that they cost the same time as a known code with a wrong PIN. */
const DUMMY_SALT = Buffer.alloc(16);

/** Stored timestamps: ISO without the trailing Z, as in the other stores. */
function toStamp(ms) {
  return new Date(ms).toISOString().replace("Z", "");
}

/** Codes are typed by people: spaces and hyphens are dropped and letters are upper-cased. */
function normalizeCode(code) {
  if (typeof code !== "string") return "";
  return code.replace(/[\s-]/g, "").toUpperCase();
}

/** @param {string | number} pin @param {Buffer} salt */
function hashPin(pin, salt) {
  return scryptSync(String(pin), salt, KEY_LENGTH, SCRYPT);
}

function newCode() {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i += 1) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

function newPin() {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** @param {unknown} value @param {number} max @param {string} field */
function checkWhole(value, max, field) {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new HttpError(400, `${field} must be a whole number from 1 to ${max}`);
  }
  return value;
}

/**
 * @param {{ db: import("node:sqlite").DatabaseSync, now?: () => number }} deps
 *   `now` returns Unix milliseconds; tests pass a fake clock.
 */
export function createVoucherStore({ db, now = () => Date.now() }) {
  const insertVoucher = db.prepare(
    "INSERT INTO vouchers (id, code, pin_hash, pin_salt, sheets_total, sheets_used, expires_at, revoked_at, purpose, created_at) VALUES (?, ?, ?, ?, ?, 0, ?, NULL, ?, ?)",
  );
  const selectByCode = db.prepare("SELECT * FROM vouchers WHERE code = ?");
  const selectById = db.prepare("SELECT * FROM vouchers WHERE id = ?");
  const selectAll = db.prepare("SELECT * FROM vouchers ORDER BY created_at DESC, id");
  const revokeOne = db.prepare("UPDATE vouchers SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL");
  // One statement decides: revoked, expired or not enough sheets left means no row changes.
  const useSheets = db.prepare(
    "UPDATE vouchers SET sheets_used = sheets_used + ? WHERE id = ? AND revoked_at IS NULL AND expires_at > ? AND sheets_used + ? <= sheets_total",
  );
  const insertAudit = db.prepare(
    "INSERT INTO voucher_audit (at, voucher_id, event, device_scope, sheets, job_id, reason) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  const selectAuditAll = db.prepare("SELECT * FROM voucher_audit ORDER BY at DESC, id DESC LIMIT ?");
  const selectAuditFor = db.prepare("SELECT * FROM voucher_audit WHERE voucher_id = ? ORDER BY at DESC, id DESC LIMIT ?");

  /** @type {Map<string, number[]>} failed redeem attempts per submitted code, Unix ms */
  const failures = new Map();

  /** Failures inside the window; forgets the code when none are left. */
  function recentFailures(key, t) {
    const list = (failures.get(key) ?? []).filter((at) => t - at < ATTEMPT_WINDOW_MS);
    if (list.length) failures.set(key, list);
    else failures.delete(key);
    return list;
  }

  function recordFailure(key, t) {
    if (failures.size >= MAX_TRACKED_CODES) {
      for (const k of [...failures.keys()]) recentFailures(k, t);
    }
    const list = recentFailures(key, t);
    list.push(t);
    failures.set(key, list);
  }

  /** @param {object} entry */
  function audit({ voucherId = null, event, deviceScope = null, sheets = null, jobId = null, reason = null }) {
    insertAudit.run(toStamp(now()), voucherId, event, deviceScope, sheets, jobId, reason);
  }

  /** @param {object} row a vouchers row @param {string} [stamp] the current time as a stored stamp */
  function toDto(row, stamp = toStamp(now())) {
    const sheetsLeft = Math.max(0, row.sheets_total - row.sheets_used);
    let state = "active";
    if (row.revoked_at) state = "revoked";
    else if (row.expires_at <= stamp) state = "expired";
    else if (sheetsLeft === 0) state = "used";
    return {
      id: row.id,
      code: row.code,
      purpose: row.purpose,
      sheetsTotal: row.sheets_total,
      sheetsUsed: row.sheets_used,
      sheetsLeft,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      createdAt: row.created_at,
      state,
    };
  }

  function toAuditDto(row) {
    return {
      id: row.id,
      at: row.at,
      voucherId: row.voucher_id,
      event: row.event,
      deviceScope: row.device_scope,
      sheets: row.sheets,
      jobId: row.job_id,
      reason: row.reason,
    };
  }

  return {
    /**
     * Issues a voucher. The PIN is returned here once; only its scrypt hash is stored.
     * @param {{ sheets?: number, expiresInDays?: number, purpose?: string | null }} [input]
     * @returns {{ id: string, code: string, pin: string, sheetsTotal: number, expiresAt: string, purpose: string | null }}
     */
    issue(input = {}) {
      const sheets = checkWhole(input.sheets ?? VOUCHER_DEFAULTS.sheets, VOUCHER_MAX.sheets, "sheets");
      const days = checkWhole(input.expiresInDays ?? VOUCHER_DEFAULTS.expiresInDays, VOUCHER_MAX.expiresInDays, "expiresInDays");
      let purpose = input.purpose ?? null;
      if (purpose !== null) {
        if (typeof purpose !== "string") throw new HttpError(400, "purpose must be text");
        purpose = purpose.trim();
        if (purpose.length > VOUCHER_MAX.purpose) {
          throw new HttpError(400, `purpose must be at most ${VOUCHER_MAX.purpose} characters`);
        }
        if (!purpose) purpose = null;
      }

      const t = now();
      const stamp = toStamp(t);
      const expiresAt = toStamp(t + days * DAY_MS);
      const id = randomUUID();
      const pin = newPin();
      const salt = randomBytes(16);
      let code = null;
      for (let attempt = 0; attempt < 5 && code === null; attempt += 1) {
        const candidate = newCode();
        try {
          insertVoucher.run(id, candidate, hashPin(pin, salt).toString("hex"), salt.toString("hex"), sheets, expiresAt, purpose, stamp);
          code = candidate;
        } catch (error) {
          if (!/UNIQUE/i.test(error.message)) throw error;
        }
      }
      if (code === null) throw new Error("could not find a free voucher code");
      audit({ voucherId: id, event: "issue", sheets });
      return { id, code, pin, sheetsTotal: sheets, expiresAt, purpose };
    },

    /**
     * Redeems a code and PIN. Every failure gives the same 401 message; the reason is only in the
     * audit log. After ATTEMPT_LIMIT failures for one code inside ATTEMPT_WINDOW_MS the code answers
     * 429 until the oldest failure is outside the window.
     * @param {string} code
     * @param {string} pin
     * @param {{ deviceScope?: string | null }} [options]
     * @returns {{ id: string, sheetsLeft: number, expiresAt: string }}
     */
    redeem(code, pin, { deviceScope = null } = {}) {
      const key = normalizeCode(code);
      const t = now();
      const row = key ? selectByCode.get(key) : undefined;
      const voucherId = row?.id ?? null;

      if (recentFailures(key, t).length >= ATTEMPT_LIMIT) {
        audit({ voucherId, event: "reject", deviceScope, reason: "locked" });
        throw new HttpError(429, "too many attempts, try again later");
      }

      const pinText = typeof pin === "string" ? pin.trim() : "";
      let reason = null;
      if (!row) {
        hashPin(pinText, DUMMY_SALT);
        reason = "unknown-code";
      } else if (!timingSafeEqualHex(row.pin_hash, hashPin(pinText, Buffer.from(row.pin_salt, "hex")))) {
        reason = "wrong-pin";
      } else if (row.revoked_at) {
        reason = "revoked";
      } else if (row.expires_at <= toStamp(t)) {
        reason = "expired";
      } else if (row.sheets_used >= row.sheets_total) {
        reason = "used-up";
      }

      if (reason !== null) {
        // Failures while locked are not counted, so the lock cannot be extended by hammering it.
        recordFailure(key, t);
        audit({ voucherId, event: "reject", deviceScope, reason });
        throw new HttpError(401, "code or PIN is not valid");
      }

      failures.delete(key);
      audit({ voucherId: row.id, event: "redeem", deviceScope });
      return { id: row.id, sheetsLeft: row.sheets_total - row.sheets_used, expiresAt: row.expires_at };
    },

    /**
     * Revokes a voucher. Revoking twice is harmless and writes one audit entry.
     * @param {string} id
     */
    revoke(id) {
      const row = selectById.get(id);
      if (!row) throw new HttpError(404, "voucher not found");
      if (!row.revoked_at) {
        revokeOne.run(toStamp(now()), id);
        audit({ voucherId: id, event: "revoke" });
      }
      return toDto(selectById.get(id));
    },

    /**
     * Spends sheets from a voucher, atomically: the sheets never go above sheets_total. Also
     * refuses revoked and expired vouchers. Works alone or inside the caller's transaction.
     * @param {string} voucherId
     * @param {number} sheets
     * @param {string} jobId
     * @param {string | null} [deviceScope]
     * @returns {{ sheetsLeft: number }}
     */
    consume(voucherId, sheets, jobId, deviceScope = null) {
      checkWhole(sheets, VOUCHER_MAX.sheets, "sheets");
      const stamp = toStamp(now());
      db.exec("SAVEPOINT voucher_use");
      try {
        const changed = useSheets.run(sheets, voucherId, stamp, sheets).changes;
        if (changed === 0) throw new HttpError(403, "this voucher cannot cover these sheets");
        audit({ voucherId, event: "use", deviceScope, sheets, jobId });
        db.exec("RELEASE voucher_use");
      } catch (error) {
        db.exec("ROLLBACK TO voucher_use");
        db.exec("RELEASE voucher_use");
        throw error;
      }
      const row = selectById.get(voucherId);
      return { sheetsLeft: row.sheets_total - row.sheets_used };
    },

    /** @param {string} id @returns {ReturnType<typeof toDto> | null} */
    find(id) {
      const row = selectById.get(id);
      return row ? toDto(row) : null;
    },

    /** Every voucher, newest first. Never includes the PIN or its hash. */
    list() {
      const stamp = toStamp(now());
      return selectAll.all().map((row) => toDto(row, stamp));
    },

    /**
     * Audit entries, newest first. Without a voucher id, the latest entries for all vouchers.
     * @param {string | null} [voucherId]
     * @param {{ limit?: number }} [options]
     */
    audit(voucherId = null, { limit = 200 } = {}) {
      const rows = voucherId ? selectAuditFor.all(voucherId, limit) : selectAuditAll.all(limit);
      return rows.map(toAuditDto);
    },
  };
}

/** @param {string} hexStored @param {Buffer} computed */
function timingSafeEqualHex(hexStored, computed) {
  const stored = Buffer.from(hexStored, "hex");
  return stored.length === computed.length && timingSafeEqual(stored, computed);
}
