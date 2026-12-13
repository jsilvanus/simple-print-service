import { randomUUID } from "node:crypto";
import { HttpError } from "./errors.js";
import { createPdfRenderer } from "./pdf-render.js";

const MAX_TITLE = 200;
const MAX_DESCRIPTION = 2000;
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 50;
const DESIGN_ID_RE = /^[A-Za-z0-9_-]{3,64}$/;
const VALID_SIDES = new Set(["one-sided", "two-sided-long-edge", "two-sided-short-edge"]);

function parseTags(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((t) => typeof t === "string") : [];
  } catch {
    return [];
  }
}

function checkTags(value, fallback) {
  if (value === undefined) return fallback;
  if (value === null) return [];
  if (!Array.isArray(value)) {
    throw new HttpError(400, "tags must be an array of strings");
  }
  const result = [];
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== "string") {
      throw new HttpError(400, "each tag must be a string");
    }
    const tag = item.trim();
    if (!tag) continue;
    if (tag.length > MAX_TAG_LENGTH) {
      throw new HttpError(400, `each tag must be at most ${MAX_TAG_LENGTH} characters`);
    }
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(tag);
  }
  if (result.length > MAX_TAGS) {
    throw new HttpError(400, `tags must have at most ${MAX_TAGS} items`);
  }
  return result;
}

function checkDesignId(value, fallback) {
  if (value === undefined) return fallback;
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !DESIGN_ID_RE.test(value.trim())) {
    throw new HttpError(400, "designId must be 3-64 alphanumeric, underscore, or hyphen characters");
  }
  return value.trim();
}

function checkSides(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !VALID_SIDES.has(value)) {
    throw new HttpError(400, "sides must be one-sided, two-sided-long-edge, or two-sided-short-edge");
  }
  return value;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function parseGateMs(value, bound) {
  if (value == null) return null;
  if (DATE_ONLY.test(value)) {
    return Date.parse(bound === "end" ? `${value}T23:59:59.999Z` : `${value}T00:00:00.000Z`);
  }
  return Date.parse(value);
}

function checkGateValue(value, field, fallback) {
  if (value === undefined) return fallback;
  if (value === null || value === "") return null;
  if (typeof value !== "string") throw new HttpError(400, `${field} must be an ISO date or datetime string`);
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (Number.isNaN(parseGateMs(trimmed, "start"))) {
    throw new HttpError(400, `${field} must be a valid ISO date or datetime`);
  }
  return trimmed;
}

export function isLeafletActive(row, nowMs = Date.now()) {
  if (row.is_active === 0 || row.is_active === false) return false;
  const startMs = parseGateMs(row.enable_on ?? null, "start");
  if (startMs !== null && nowMs < startMs) return false;
  const endMs = parseGateMs(row.disable_on ?? null, "end");
  if (endMs !== null && nowMs > endMs) return false;
  return true;
}

/** @returns {string} ISO timestamp without a trailing Z (matches the other SiPSi times). */
function now() {
  return new Date().toISOString().replace("Z", "");
}

/**
 * Shapes a database row for the API (no storage keys leave the server).
 * @param {object} row
 */
export function toLeafletDto(row, nowMs = Date.now()) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    hasPdf: row.storage_key != null,
    sizeBytes: row.size_bytes ?? null,
    pageCount: row.page_count ?? null,
    sides: row.sides || "one-sided",
    enableOn: row.enable_on ?? null,
    disableOn: row.disable_on ?? null,
    isActive: isLeafletActive(row, nowMs),
    designId: row.canva_design_id ?? null,
    tags: parseTags(row.tags),
    position: row.position ?? 0,
    thumbnailUrl: row.thumbnail_key ? `/api/v1/leaflets/${row.id}/thumbnail` : null,
    pdfUrl: row.storage_key ? `/api/v1/leaflets/${row.id}/pdf` : null,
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
export function createLeafletStore({ db, storage, pdfRenderer = createPdfRenderer() }) {
  const selectAll = db.prepare("SELECT * FROM leaflets ORDER BY position, created_at, id");
  const selectOne = db.prepare("SELECT * FROM leaflets WHERE id = ?");
  const selectNextPosition = db.prepare("SELECT COALESCE(MAX(position), 0) + 1 AS next FROM leaflets");
  const insert = db.prepare(
    "INSERT INTO leaflets (id, title, description, sides, enable_on, disable_on, is_active, canva_design_id, tags, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const updatePosition = db.prepare("UPDATE leaflets SET position = ? WHERE id = ?");
  const updateMeta = db.prepare(
    "UPDATE leaflets SET title = ?, description = ?, sides = ?, enable_on = ?, disable_on = ?, is_active = ?, canva_design_id = ?, tags = ?, updated_at = ? WHERE id = ?",
  );
  const updateFile = db.prepare(
    "UPDATE leaflets SET storage_key = ?, size_bytes = ?, page_count = ?, thumbnail_key = ?, updated_at = ? WHERE id = ?",
  );
  const remove = db.prepare("DELETE FROM leaflets WHERE id = ?");

  /** @param {string} id */
  function requireRow(id) {
    const row = selectOne.get(id);
    if (!row) throw new HttpError(404, "leaflet not found");
    return row;
  }

  return {
    list({ includeInactive = false, q = "", tag = "", nowMs = Date.now() } = {}) {
      let rows = selectAll.all();
      if (!includeInactive) {
        rows = rows.filter((r) => isLeafletActive(r, nowMs));
      }
      const tagNeedle = typeof tag === "string" ? tag.trim().toLowerCase() : "";
      if (tagNeedle) {
        rows = rows.filter((r) => parseTags(r.tags).some((t) => t.toLowerCase() === tagNeedle));
      }
      const needle = typeof q === "string" ? q.trim().toLowerCase() : "";
      if (needle) {
        rows = rows.filter(
          (r) =>
            r.title.toLowerCase().includes(needle) ||
            r.description.toLowerCase().includes(needle) ||
            (r.canva_design_id && r.canva_design_id.toLowerCase().includes(needle)) ||
            parseTags(r.tags).some((t) => t.toLowerCase().includes(needle)),
        );
      }
      return rows.map((r) => toLeafletDto(r, nowMs));
    },

    listTags({ includeInactive = false, q = "", nowMs = Date.now() } = {}) {
      let rows = selectAll.all();
      if (!includeInactive) {
        rows = rows.filter((r) => isLeafletActive(r, nowMs));
      }
      const byLower = new Map();
      for (const row of rows) {
        for (const tag of parseTags(row.tags)) {
          const key = tag.toLowerCase();
          if (!byLower.has(key)) byLower.set(key, tag);
        }
      }
      let items = Array.from(byLower.values()).sort((a, b) => a.localeCompare(b, "fi"));
      const needle = typeof q === "string" ? q.trim().toLowerCase() : "";
      if (needle) {
        items = items.filter((t) => t.toLowerCase().includes(needle));
      }
      return items;
    },

    get(id) {
      return toLeafletDto(requireRow(id));
    },

    /** True when the leaflet exists and has a PDF (only those can be printed). */
    has(id) {
      const row = selectOne.get(id);
      return Boolean(row && row.storage_key);
    },

    /** True when the leaflet has a PDF and is within its enableOn/disableOn window. */
    isActive(id, nowMs = Date.now()) {
      const row = selectOne.get(id);
      return Boolean(row && row.storage_key && isLeafletActive(row, nowMs));
    },

    /** @param {unknown} body */
    create(body) {
      const input = body ?? {};
      const title = checkText(input.title, { field: "title", max: MAX_TITLE, required: true });
      const description = checkText(input.description, { field: "description", max: MAX_DESCRIPTION, required: false }) ?? "";
      const sides = checkSides(input.sides, "one-sided");
      const enableOn = checkGateValue(input.enableOn, "enableOn", null);
      const disableOn = checkGateValue(input.disableOn, "disableOn", null);
      const isActive = input.isActive === undefined ? true : Boolean(input.isActive);
      const designId = checkDesignId(input.designId, null);
      const tags = checkTags(input.tags, []);
      if (enableOn && disableOn && parseGateMs(disableOn, "end") < parseGateMs(enableOn, "start")) {
        throw new HttpError(400, "disableOn must be on or after enableOn");
      }
      const id = randomUUID();
      const stamp = now();
      const position = selectNextPosition.get().next;
      insert.run(id, title, description, sides, enableOn, disableOn, isActive ? 1 : 0, designId, JSON.stringify(tags), position, stamp, stamp);
      return toLeafletDto(requireRow(id));
    },

    /**
     * Sets the display order: the given ids get positions 1..n in that order.
     * Leaflets not listed follow, keeping their current relative order.
     * @param {unknown} ids
     * @returns {ReturnType<typeof toLeafletDto>[]} the full admin list in the new order
     */
    reorder(ids) {
      if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) {
        throw new HttpError(400, "ids must be an array of leaflet ids");
      }
      const seen = new Set();
      for (const id of ids) {
        if (seen.has(id)) throw new HttpError(400, "ids must not repeat");
        if (!selectOne.get(id)) throw new HttpError(400, "ids must contain only known leaflet ids");
        seen.add(id);
      }
      const listed = new Set(ids);
      const rest = selectAll.all().filter((r) => !listed.has(r.id)).map((r) => r.id);
      const order = [...ids, ...rest];
      db.exec("BEGIN");
      try {
        order.forEach((id, index) => updatePosition.run(index + 1, id));
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      return selectAll.all().map((r) => toLeafletDto(r));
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
      const enableOn = checkGateValue(input.enableOn, "enableOn", row.enable_on ?? null);
      const disableOn = checkGateValue(input.disableOn, "disableOn", row.disable_on ?? null);
      const isActive = input.isActive === undefined ? row.is_active !== 0 : Boolean(input.isActive);
      const designId = checkDesignId(input.designId, row.canva_design_id ?? null);
      const tags = checkTags(input.tags, parseTags(row.tags));
      if (enableOn && disableOn && parseGateMs(disableOn, "end") < parseGateMs(enableOn, "start")) {
        throw new HttpError(400, "disableOn must be on or after enableOn");
      }
      updateMeta.run(title, description, sides, enableOn, disableOn, isActive ? 1 : 0, designId, JSON.stringify(tags), now(), id);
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
      // Store the row first: a fleet worker reads the PDF through the signed link, which looks it up by id.
      updateFile.run(key, data.length, null, null, now(), id);
      const pageCount = await pdfRenderer.getPageCount(data, { leafletId: id });
      const thumbBuf = await pdfRenderer.renderPagePng(data, 1, { dpi: 150, leafletId: id });
      let thumbnailKey = null;
      if (thumbBuf) {
        thumbnailKey = `leaflets/${id}/${randomUUID()}.png`;
        await storage.put(thumbnailKey, thumbBuf);
      }
      updateFile.run(key, data.length, pageCount, thumbnailKey, now(), id);
      if (row.storage_key) await storage.remove(row.storage_key);
      if (row.thumbnail_key) await storage.remove(row.thumbnail_key);
      return toLeafletDto(requireRow(id));
    },

    /** @param {string} id @returns {Promise<Buffer>} */
    async getPdf(id) {
      const row = requireRow(id);
      if (!row.storage_key) throw new HttpError(404, "leaflet has no PDF yet");
      return storage.get(row.storage_key);
    },

    /** @param {string} id @returns {Promise<Buffer>} */
    async getThumbnail(id) {
      const row = requireRow(id);
      if (!row.thumbnail_key) throw new HttpError(404, "leaflet has no thumbnail");
      return storage.get(row.thumbnail_key);
    },

    /** @param {string} id @param {number} page @returns {Promise<Buffer>} */
    async getPageImage(id, page) {
      const row = requireRow(id);
      if (!row.storage_key) throw new HttpError(404, "leaflet has no PDF yet");
      if (!Number.isInteger(page) || page < 1) throw new HttpError(404, "page out of range");
      if (row.page_count != null && page > row.page_count) throw new HttpError(404, "page out of range");
      const pdfBuf = await storage.get(row.storage_key);
      const png = await pdfRenderer.renderPagePng(pdfBuf, page, { dpi: 150, leafletId: id });
      if (!png) throw new HttpError(404, "page could not be rendered");
      return png;
    },

    /** @param {string} id */
    async delete(id) {
      const row = requireRow(id);
      remove.run(id);
      if (row.storage_key) await storage.remove(row.storage_key);
      if (row.thumbnail_key) await storage.remove(row.thumbnail_key);
    },
  };
}
