import { randomUUID } from "node:crypto";
import { HttpError } from "./errors.js";

const MAX_TITLE = 200;
const MAX_DESCRIPTION = 2000;
const VALID_SIDES = new Set(["one-sided", "two-sided-long-edge", "two-sided-short-edge"]);

function checkSides(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !VALID_SIDES.has(value)) {
    throw new HttpError(400, "sides must be one-sided, two-sided-long-edge, or two-sided-short-edge");
  }
  return value;
}

/** @returns {string} ISO timestamp without a trailing Z (matches the other SiPSi times). */
function now() {
  return new Date().toISOString().replace("Z", "");
}

/**
 * Shapes a database row for the API (no storage keys leave the server).
 * @param {object} row
 */
export function toLeafletDto(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    hasPdf: row.storage_key != null,
    sizeBytes: row.size_bytes ?? null,
    sides: row.sides || "one-sided",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Validates a title or description from a request body.
 * @param {unknown} value
 * @param {{ field: string, max: number, required: boolean }} rule
 * @returns {string | undefined}
 */
function checkText(value, { field, max, required }) {
  if (value === undefined) {
    if (required) throw new HttpError(400, `${field} is required`);
    return undefined;
  }
  if (typeof value !== "string") throw new HttpError(400, `${field} must be a string`);
  const text = value.trim();
  if (required && text.length === 0) throw new HttpError(400, `${field} must not be empty`);
  if (text.length > max) throw new HttpError(400, `${field} must be at most ${max} characters`);
  return text;
}

/**
 * Leaflet library: metadata in the database, PDF bytes in storage.
 * @param {{ db: import("node:sqlite").DatabaseSync, storage: import("./storage.js").LocalStorage }} deps
 */
export function createLeafletStore({ db, storage }) {
  const selectAll = db.prepare("SELECT * FROM leaflets ORDER BY created_at, id");
  const selectOne = db.prepare("SELECT * FROM leaflets WHERE id = ?");
  const insert = db.prepare(
    "INSERT INTO leaflets (id, title, description, sides, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const updateMeta = db.prepare("UPDATE leaflets SET title = ?, description = ?, sides = ?, updated_at = ? WHERE id = ?");
  const updateFile = db.prepare(
    "UPDATE leaflets SET storage_key = ?, size_bytes = ?, updated_at = ? WHERE id = ?",
  );
  const remove = db.prepare("DELETE FROM leaflets WHERE id = ?");

  /** @param {string} id */
  function requireRow(id) {
    const row = selectOne.get(id);
    if (!row) throw new HttpError(404, "leaflet not found");
    return row;
  }

  return {
    list() {
      return selectAll.all().map(toLeafletDto);
    },

    get(id) {
      return toLeafletDto(requireRow(id));
    },

    /** True when the leaflet exists and has a PDF (only those can be printed). */
    has(id) {
      const row = selectOne.get(id);
      return Boolean(row && row.storage_key);
    },

    /** @param {unknown} body */
    create(body) {
      const input = body ?? {};
      const title = checkText(input.title, { field: "title", max: MAX_TITLE, required: true });
      const description = checkText(input.description, { field: "description", max: MAX_DESCRIPTION, required: false }) ?? "";
      const sides = checkSides(input.sides, "one-sided");
      const id = randomUUID();
      const stamp = now();
      insert.run(id, title, description, sides, stamp, stamp);
      return toLeafletDto(requireRow(id));
    },

    /** @param {string} id @param {unknown} body */
    update(id, body) {
      const row = requireRow(id);
      const input = body ?? {};
      const title = checkText(input.title, { field: "title", max: MAX_TITLE, required: false }) ?? row.title;
      if (title.length === 0) throw new HttpError(400, "title must not be empty");
      const description =
        checkText(input.description, { field: "description", max: MAX_DESCRIPTION, required: false }) ?? row.description;
      const sides = checkSides(input.sides, row.sides || "one-sided");
      updateMeta.run(title, description, sides, now(), id);
      return toLeafletDto(requireRow(id));
    },

    /**
     * Stores a PDF for a leaflet and replaces any earlier file.
     * The caller has checked the size; this checks the PDF signature.
     * @param {string} id @param {Buffer} data
     */
    async setPdf(id, data) {
      const row = requireRow(id);
      if (data.length < 5 || data.subarray(0, 5).toString("latin1") !== "%PDF-") {
        throw new HttpError(415, "file is not a PDF");
      }
      const key = `leaflets/${id}/${randomUUID()}.pdf`;
      await storage.put(key, data);
      updateFile.run(key, data.length, now(), id);
      if (row.storage_key) await storage.remove(row.storage_key);
      return toLeafletDto(requireRow(id));
    },

    /** @param {string} id @returns {Promise<Buffer>} */
    async getPdf(id) {
      const row = requireRow(id);
      if (!row.storage_key) throw new HttpError(404, "leaflet has no PDF yet");
      return storage.get(row.storage_key);
    },

    /** @param {string} id */
    async delete(id) {
      const row = requireRow(id);
      remove.run(id);
      if (row.storage_key) await storage.remove(row.storage_key);
    },
  };
}
