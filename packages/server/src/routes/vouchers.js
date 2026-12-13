import { HttpError } from "../errors.js";
import { signVoucherToken, verifyVoucherToken } from "../signing.js";
import { MAX_COPIES } from "../jobs.js";

/** How long a voucher token lasts. Short on purpose: the phone asks again after a while. */
export const VOUCHER_TOKEN_TTL_SECONDS = 15 * 60;

/**
 * Voucher redeem and token check. POST /api/v1/vouchers/redeem exchanges a code and PIN for a
 * token. The token comes back in the X-Voucher-Token header; a valid one sets request.voucher
 * ({ id, expires }) for the routes that use it. A token that is present but not valid is refused
 * with 401 rather than quietly ignored. Without voucherSecret the feature is off: redeem answers 404
 * and the header is never read.
 * @param {import("fastify").FastifyInstance} app
 * @param {{
 *   vouchers: ReturnType<import("../vouchers.js").createVoucherStore>,
 *   voucherSecret: string | null,
 *   now?: () => number,
 * }} deps
 */
export function registerVoucherRoutes(app, { vouchers, voucherSecret, now = () => Date.now() }) {
  app.decorateRequest("voucher", null);

  app.addHook("onRequest", async (request) => {
    if (!voucherSecret) return;
    const header = request.headers["x-voucher-token"];
    if (header === undefined) return;
    const claims = verifyVoucherToken({
      secret: voucherSecret,
      token: typeof header === "string" ? header.trim() : "",
      now: Math.floor(now() / 1000),
    });
    if (!claims) throw new HttpError(401, "voucher token is not valid or has expired");
    request.voucher = { id: claims.voucherId, expires: claims.expires };
  });

  app.post("/api/v1/vouchers/redeem", async (request) => {
    if (!voucherSecret) throw new HttpError(404, "not found");
    const body = request.body ?? {};
    if (typeof body.code !== "string" || typeof body.pin !== "string") {
      throw new HttpError(400, "send code and pin as text");
    }
    // A wrong code or PIN, an expired, revoked or used-up voucher all give the store's generic 401.
    const voucher = await vouchers.redeem(body.code, body.pin);
    const expires = Math.floor(now() / 1000) + VOUCHER_TOKEN_TTL_SECONDS;
    return {
      token: signVoucherToken(voucherSecret, voucher.id, expires),
      expiresAt: new Date(expires * 1000).toISOString(),
      sheetsLeft: voucher.sheetsLeft,
    };
  });
}

/**
 * Feature switches for the phone page (public, no sign-in): redeem is on with SIPSI_VOUCHER_SECRET, upload
 * with that and SIPSI_PHONE_PDF_UPLOAD=on. Also the print route, which answers 404 when upload is off.
 * @param {import("fastify").FastifyInstance} app
 * @param {{
 *   uploads: ReturnType<import("../voucher-upload.js").createVoucherUploads> | null,
 *   voucherSecret: string | null,
 *   resolveScope: (request: import("fastify").FastifyRequest) => Promise<string | null>,
 * }} deps
 */
export function registerVoucherUploadRoutes(app, { uploads, voucherSecret, resolveScope }) {
  app.get("/api/v1/vouchers/config", async () => ({
    redeem: voucherSecret !== null,
    upload: uploads !== null,
  }));

  // One PDF per request, as multipart field 'file'. copies and color are in the query string, so the
  // multipart limit on fields can stay at zero. The filename is not read or stored.
  app.post("/api/v1/vouchers/print", async (request, reply) => {
    if (!uploads) throw new HttpError(404, "not found");
    const scope = await resolveScope(request);
    if (!scope) throw new HttpError(401, "sign in with a phone session or a device token");
    if (!request.voucher) throw new HttpError(403, "a voucher token is needed to upload a PDF");

    const copies = parseCopies(request.query?.copies);
    const color = parseColor(request.query?.color);

    const file = await request.file();
    if (!file || file.fieldname !== "file") throw new HttpError(400, "send the PDF as multipart field 'file'");
    // toBuffer() throws FST_REQ_FILE_TOO_LARGE above the multipart limit (mapped to 413 by the app).
    const data = await file.toBuffer();
    if (data.length > uploads.maxBytes) throw new HttpError(413, "PDF is too large");
    if (data.length < 5 || data.subarray(0, 5).toString("latin1") !== "%PDF-") {
      throw new HttpError(400, "file is not a PDF");
    }

    const job = await uploads.submit({ scope, voucherId: request.voucher.id, data, copies, color });
    return reply.code(201).send(job);
  });
}

/** @param {unknown} value the copies query parameter (default 1) */
function parseCopies(value) {
  if (value === undefined) return 1;
  const copies = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(copies) || copies < 1 || copies > MAX_COPIES) {
    throw new HttpError(400, `copies must be a whole number from 1 to ${MAX_COPIES}`);
  }
  return copies;
}

/** @param {unknown} value the color query parameter, "true" or "false" (default true) */
function parseColor(value) {
  if (value === undefined || value === "true") return true;
  if (value === "false") return false;
  throw new HttpError(400, "color must be true or false");
}
