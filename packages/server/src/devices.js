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
 * @param {{ db: import("./db.js").Database }} deps
 */
export function createDeviceStore({ db }) {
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

  /** @param {string} id */
  async function byId(id) {
    const { rows } = await db.query("SELECT * FROM device_tokens WHERE id = $1", [id]);
    return rows[0];
  }

  return {
    /**
     * @param {string} name
     * @returns {Promise<{ device: ReturnType<typeof toDto>, token: string }>} token is returned once
     */
    async create(name) {
      const trimmed = typeof name === "string" ? name.trim() : "";
      if (!trimmed || trimmed.length > 64) throw new HttpError(400, "name must be 1 to 64 characters");
      const id = randomUUID();
      const token = randomBytes(32).toString("base64url");
      await db.query("INSERT INTO device_tokens (id, name, token_hash, created_at) VALUES ($1, $2, $3, $4)", [
        id,
        trimmed,
        hashToken(token),
        stamp(),
      ]);
      return { device: toDto(await byId(id)), token };
    },

    /** @param {string} token @returns {Promise<ReturnType<typeof toDto> | null>} */
    async verify(token) {
      if (typeof token !== "string" || token.length < 16) return null;
      const { rows } = await db.query("SELECT * FROM device_tokens WHERE token_hash = $1 AND revoked_at IS NULL", [
        hashToken(token),
      ]);
      return rows[0] ? toDto(rows[0]) : null;
    },

    async list() {
      const { rows } = await db.query("SELECT * FROM device_tokens ORDER BY created_at, id");
      return rows.map(toDto);
    },

    /** @param {string} id */
    async revoke(id) {
      if (!(await byId(id))) throw new HttpError(404, "device not found");
      await db.query("UPDATE device_tokens SET revoked_at = $1 WHERE id = $2 AND revoked_at IS NULL", [stamp(), id]);
      return toDto(await byId(id));
    },

    /** @param {string} id */
    async touch(id) {
      await db.query("UPDATE device_tokens SET last_seen_at = $1 WHERE id = $2", [stamp(), id]);
    },

    /**
     * Stores the latest supplies report of a device (size-capped).
     * @param {string} id @param {object} report
     * @returns {Promise<boolean>} false when the report is too large and was not stored
     */
    async saveSupplies(id, report) {
      const json = JSON.stringify(report);
      if (Buffer.byteLength(json) > MAX_SUPPLIES_BYTES) return false;
      await db.query("UPDATE device_tokens SET supplies_json = $1, supplies_at = $2 WHERE id = $3", [json, stamp(), id]);
      return true;
    },
  };
}
