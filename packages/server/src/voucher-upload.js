import { HttpError } from "./errors.js";
import { isVoucherUploadRow, UPLOAD_TAG } from "./leaflets.js";

/**
 * Voucher PDF uploads (docs/VOUCHERS.md, "Upload"). A holder with a valid voucher token uploads a PDF
 * and prints it within the voucher's sheets. The PDF is stored as a hidden one-off leaflet (inactive,
 * tagged voucher-upload), so the job and agent pipeline and the signed download work as for any leaflet.
 * No filename, no personal data: the title only carries a short part of the voucher id.
 */

export const DEFAULT_MAX_VOUCHER_PDF_BYTES = 10 * 1024 * 1024;
export const DEFAULT_MAX_VOUCHER_PDF_PAGES = 20;
/** Uploaded PDFs are kept this long after they were made, once their jobs are finished. */
export const UPLOAD_RETENTION_MS = 24 * 60 * 60 * 1000;

const MAX_COPIES = 10;

/** Stored timestamps: ISO without the trailing Z, as in the other stores. */
function toStamp(ms) {
  return new Date(ms).toISOString().replace("Z", "");
}

/**
 * @param {{
 *   db: import("./db.js").Database,
 *   store: ReturnType<import("./leaflets.js").createLeafletStore>,
 *   storage: import("./storage.js").LocalStorage,
 *   vouchers: ReturnType<import("./vouchers.js").createVoucherStore>,
 *   jobs: ReturnType<import("./jobs.js").createJobStore>,
 *   maxBytes?: number,
 *   maxPages?: number,
 *   now?: () => number,
 *   log?: (message: string) => void,
 * }} deps
 */
export function createVoucherUploads({
  db,
  store,
  storage,
  vouchers,
  jobs,
  maxBytes = DEFAULT_MAX_VOUCHER_PDF_BYTES,
  maxPages = DEFAULT_MAX_VOUCHER_PDF_PAGES,
  now = () => Date.now(),
  log = () => {},
}) {
  /** Removes an upload that was not printed (no job refers to it). Errors are logged, not thrown. */
  async function discard(leafletId) {
    try {
      await store.delete(leafletId);
    } catch (error) {
      log(`could not discard voucher upload: ${error?.message ?? error}`);
    }
  }

  return {
    maxBytes,
    maxPages,

    /**
     * Stores the PDF as a hidden leaflet and queues a job for it, paid from the voucher. Every refusal
     * (page count, sheets, global cap) removes what was stored, so a refused upload leaves nothing behind.
     * @param {{ scope: string, voucherId: string, data: Buffer, copies: number, color: boolean }} input
     *   data is already checked for size and the %PDF signature by the route.
     */
    async submit({ scope, voucherId, data, copies, color }) {
      const voucher = await vouchers.find(voucherId);
      if (!voucher || voucher.state !== "active" || voucher.sheetsLeft < copies) {
        throw new HttpError(403, "this voucher cannot cover these sheets");
      }

      const leaflet = await store.create({
        title: `Kuponki ${voucherId.slice(0, 8)}`,
        tags: [UPLOAD_TAG],
        sides: "one-sided",
        isActive: false,
      });
      try {
        await store.setPdf(leaflet.id, data);
      } catch (error) {
        await discard(leaflet.id);
        throw error;
      }

      const pages = (await store.get(leaflet.id)).pageCount;
      if (!pages) {
        await discard(leaflet.id);
        throw new HttpError(400, "could not read the PDF pages");
      }
      if (pages > maxPages) {
        await discard(leaflet.id);
        throw new HttpError(400, `the PDF has ${pages} pages; at most ${maxPages} are allowed`);
      }

      // One-sided, so one sheet per page and copy.
      const sheets = pages * copies;
      if (sheets > voucher.sheetsLeft) {
        await discard(leaflet.id);
        throw new HttpError(403, "this voucher cannot cover these sheets");
      }

      try {
        return await jobs.create(scope, { leafletId: leaflet.id, copies, color }, { voucherId, upload: { sheets } });
      } catch (error) {
        await discard(leaflet.id);
        throw error;
      }
    },

    /**
     * Removes voucher uploads older than UPLOAD_RETENTION_MS whose jobs are finished. A leaflet no job
     * refers to is deleted. A leaflet that has jobs keeps its row (print_jobs refers to it) and loses
     * its files. Upload leaflets with a queued or printing job are left alone.
     * @returns {Promise<{ deleted: number, cleared: number, kept: number }>}
     */
    async purge() {
      const cutoff = toStamp(now() - UPLOAD_RETENTION_MS);
      const { rows } = await db.query(
        "SELECT * FROM leaflets WHERE created_at < $1 AND LOWER(tags) LIKE $2",
        [cutoff, `%${UPLOAD_TAG}%`],
      );
      const result = { deleted: 0, cleared: 0, kept: 0 };
      for (const row of rows.filter(isVoucherUploadRow)) {
        const { rows: open } = await db.query(
          "SELECT 1 FROM print_jobs WHERE leaflet_id = $1 AND status IN ('QUEUED', 'PRINTING') LIMIT 1",
          [row.id],
        );
        if (open.length) {
          result.kept += 1;
          continue;
        }
        // Row first, then files: a failed file removal leaves an orphan file, never a row pointing at nothing.
        // The NOT EXISTS keeps the foreign key intact (print_jobs.leaflet_id is ON DELETE RESTRICT).
        const removed = await db.query(
          "DELETE FROM leaflets WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM print_jobs WHERE leaflet_id = $1)",
          [row.id],
        );
        if (removed.rowCount > 0) {
          result.deleted += 1;
        } else {
          await db.query(
            "UPDATE leaflets SET storage_key = NULL, thumbnail_key = NULL, size_bytes = NULL, page_count = NULL, updated_at = $1 WHERE id = $2",
            [toStamp(now()), row.id],
          );
          result.cleared += 1;
        }
        for (const key of [row.storage_key, row.thumbnail_key]) {
          if (!key) continue;
          try {
            await storage.remove(key);
          } catch (error) {
            log(`could not remove a voucher upload file: ${error?.message ?? error}`);
          }
        }
      }
      return result;
    },
  };
}
