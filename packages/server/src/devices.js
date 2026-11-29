import { createHash, randomBytes, randomUUID } from "node:crypto";
import { HttpError } from "./errors.js";

const MAX_SUPPLIES_BYTES = 8 * 1024;

/** @returns {string} ISO timestamp without a trailing Z. */
function stamp() {
  return new Date().toISOString().replace("Z", "");
}

/** @param {string} token */
function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Device tokens for print agents. The token is shown once when created; only its SHA-256
 * hash is stored. A revoked token can no longer connect.
 * @param {{ db: import("node:sqlite").DatabaseSync }} deps
 */
export function createDeviceStore({ db }) {
  const insert = db.prepare(
    "INSERT INTO device_tokens (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)",
  );
  const byHash = db.prepare("SELECT * FROM device_tokens WHERE token_hash = ? AND revoked_at IS NULL");
  const byId = db.prepare("SELECT * FROM device_tokens WHERE id = ?");
  const list = db.prepare("SELECT * FROM device_tokens ORDER BY created_at, id");
  const revoke = db.prepare("UPDATE device_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL");
  const touch = db.prepare("UPDATE device_tokens SET last_seen_at = ? WHERE id = ?");
  const saveSupplies = db.prepare("UPDATE device_tokens SET supplies_json = ?, supplies_at = ? WHERE id = ?");

  /** @param {any} row */
  function toDto(row) {
    return {
      id: row.id,
      name: row.name,
      createdAt: row.created_at,
      revokedAt: row.revoked_at,
      lastSeenAt: row.last_seen_at,
      supplies: row.supplies_json ? { ...JSON.parse(row.supplies_json), at: row.supplies_at } : null,
    };
  }

  return {
    /**
     * @param {string} name
     * @returns {{ device: ReturnType<typeof toDto>, token: string }} token is returned once
     */
    create(name) {
      const trimmed = typeof name === "string" ? name.trim() : "";
      if (!trimmed || trimmed.length > 64) throw new HttpError(400, "name must be 1 to 64 characters");
      const id = randomUUID();
      const token = randomBytes(32).toString("base64url");
      insert.run(id, trimmed, hashToken(token), stamp());
      return { device: toDto(byId.get(id)), token };
    },

    /** @param {string} token @returns {ReturnType<typeof toDto> | null} */
    verify(token) {
      if (typeof token !== "string" || token.length < 16) return null;
      const row = byHash.get(hashToken(token));
      return row ? toDto(row) : null;
    },

    list() {
      return list.all().map(toDto);
    },

    /** @param {string} id */
    revoke(id) {
      if (!byId.get(id)) throw new HttpError(404, "device not found");
      revoke.run(stamp(), id);
      return toDto(byId.get(id));
    },

    /** @param {string} id */
    touch(id) {
      touch.run(stamp(), id);
    },

    /**
     * Stores the latest supplies report of a device (size-capped).
     * @param {string} id @param {object} report
     */
    saveSupplies(id, report) {
      const json = JSON.stringify(report);
      if (Buffer.byteLength(json) > MAX_SUPPLIES_BYTES) return false;
      saveSupplies.run(json, stamp(), id);
      return true;
    },
  };
}
