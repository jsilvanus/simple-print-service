import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { signLeafletLink } from "./signing.js";

const execFileAsync = promisify(execFile);

/**
 * PDF page count and page rendering. Two backends, chosen by WORK_BACKEND:
 *  - "local" (default): poppler-utils (pdfinfo, pdftoppm) on this host. The image needs poppler installed
 *    (Dockerfile build arg LOCAL_PROCESSING=true).
 *  - "fleet": an fffleet "pdf" job. The worker fetches the leaflet PDF through a signed link on this server,
 *    so the leaflet must already be stored when the job runs.
 * Both backends expose the same methods: getPageCount(buffer, { leafletId }) and
 * renderPagePng(buffer, page, { dpi, leafletId }).
 */

/**
 * Fails loudly when the local backend is selected but poppler is not on PATH.
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function assertLocalPopplerInstalled(env = process.env) {
  for (const tool of ["pdfinfo", "pdftoppm"]) {
    try {
      await execFileAsync(tool, ["-v"], { timeout: 5_000, env });
    } catch (err) {
      if (err && err.code === "ENOENT") {
        throw new Error(
          `WORK_BACKEND=local needs ${tool} (poppler-utils), which is not installed. ` +
            `Install poppler-utils, or build with LOCAL_PROCESSING=true, or set WORK_BACKEND=fleet.`,
        );
      }
    }
  }
}

/**
 * Extracts the page count of a PDF buffer using `pdfinfo` (poppler-utils).
 * Returns null if `pdfinfo` is unavailable or the PDF cannot be parsed.
 * @param {Buffer} pdfBuffer
 * @returns {Promise<number | null>}
 */
export async function getPdfPageCount(pdfBuffer) {
  const dir = await mkdtemp(join(tmpdir(), "sipsi-pdfinfo-"));
  const pdfPath = join(dir, "input.pdf");
  try {
    await writeFile(pdfPath, pdfBuffer);
    const { stdout } = await execFileAsync("pdfinfo", [pdfPath], { timeout: 15_000 });
    const match = /^Pages:\s+(\d+)/m.exec(stdout);
    if (!match) return null;
    const count = Number(match[1]);
    return Number.isInteger(count) && count > 0 ? count : null;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Renders a 1-based page of a PDF buffer to a PNG buffer using `pdftoppm` (poppler-utils).
 * Returns null if `pdftoppm` is unavailable or rendering fails.
 * @param {Buffer} pdfBuffer
 * @param {number} pageNumber 1-based page number
 * @param {{ dpi?: number }} [options]
 * @returns {Promise<Buffer | null>}
 */
export async function renderPdfPagePng(pdfBuffer, pageNumber, { dpi = 150 } = {}) {
  if (!Number.isInteger(pageNumber) || pageNumber < 1) return null;
  const dir = await mkdtemp(join(tmpdir(), "sipsi-pdftoppm-"));
  const pdfPath = join(dir, "input.pdf");
  const outPrefix = join(dir, "page");
  try {
    await writeFile(pdfPath, pdfBuffer);
    await execFileAsync(
      "pdftoppm",
      ["-png", "-r", String(dpi), "-f", String(pageNumber), "-l", String(pageNumber), "-singlefile", pdfPath, outPrefix],
      { timeout: 30_000 },
    );
    return await readFile(`${outPrefix}.png`);
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Local (poppler) renderer. Its methods ignore the optional leafletId.
 */
export function createLocalPdfRenderer() {
  return {
    getPageCount: (pdfBuffer) => getPdfPageCount(pdfBuffer),
    renderPagePng: (pdfBuffer, pageNumber, options) => renderPdfPagePng(pdfBuffer, pageNumber, options),
  };
}

/**
 * Default renderer (kept for existing callers). Same as createLocalPdfRenderer().
 */
export function createPdfRenderer() {
  return createLocalPdfRenderer();
}

/**
 * Renderer that runs the poppler work as fffleet "pdf" jobs.
 * @param {object} options
 * @param {{ submit: (spec: object) => Promise<{ done: Promise<any> }> }} options.fleet fffleet client
 * @param {string} options.publicUrl SIPSI_PUBLIC_URL: the worker must reach this server
 * @param {string} options.linkSecret SIPSI_LINK_SECRET: signs the short-lived PDF link
 * @param {number} [options.linkTtlSeconds] how long a link stays valid (default 15 min)
 * @param {number} [options.jobTimeoutMs]
 * @param {() => number} [options.now] Unix seconds
 */
export function createFleetPdfRenderer({
  fleet,
  publicUrl,
  linkSecret,
  linkTtlSeconds = 15 * 60,
  jobTimeoutMs = 120_000,
  now = () => Math.floor(Date.now() / 1000),
}) {
  if (!fleet) throw new Error("fleet PDF renderer needs an fffleet client");
  if (!publicUrl || !linkSecret) {
    throw new Error("WORK_BACKEND=fleet needs SIPSI_PUBLIC_URL and SIPSI_LINK_SECRET (the worker fetches the PDF through a signed link)");
  }
  const base = publicUrl.replace(/\/+$/, "");

  function inputLink(leafletId) {
    if (typeof leafletId !== "string" || leafletId.length === 0) {
      throw new Error("fleet PDF work needs the leaflet id");
    }
    const expires = now() + linkTtlSeconds;
    const sig = signLeafletLink(linkSecret, leafletId, expires);
    return `${base}/api/v1/signed/leaflets/${encodeURIComponent(leafletId)}?exp=${expires}&sig=${sig}`;
  }

  /** Runs one pdf job and returns its output list. Any failure throws, so nothing is silently skipped. */
  async function run(leafletId, pdf) {
    const job = await fleet.submit({
      id: `pdf-${randomUUID()}`,
      kind: "batch",
      type: "pdf",
      inputs: [{ name: "document", uri: inputLink(leafletId), contentType: "application/pdf" }],
      pdf,
      timeoutMs: jobTimeoutMs,
    });
    const final = await job.done;
    if (!final || final.state !== "succeeded") {
      const code = final?.error?.code ?? "UNKNOWN";
      throw new Error(`fleet pdf job ${pdf.op} ended ${final?.state ?? "without a result"} (${code})`);
    }
    return final.result?.outputs ?? [];
  }

  return {
    async getPageCount(_pdfBuffer, { leafletId } = {}) {
      const [info] = await run(leafletId, { op: "pageCount" });
      const count = info?.data?.pageCount;
      return Number.isInteger(count) && count > 0 ? count : null;
    },
    async renderPagePng(_pdfBuffer, pageNumber, { dpi = 150, leafletId } = {}) {
      if (!Number.isInteger(pageNumber) || pageNumber < 1) return null;
      const [page] = await run(leafletId, { op: "renderPage", page: pageNumber, dpi });
      return page?.base64 ? Buffer.from(page.base64, "base64") : null;
    },
  };
}

/**
 * Picks the renderer from the environment (WORK_BACKEND=local|fleet, default local).
 * The fleet client is loaded only for the fleet backend, so the local path does not need it.
 * @param {NodeJS.ProcessEnv} env
 */
export async function createPdfRendererFromEnv(env = process.env) {
  const backend = env.WORK_BACKEND || "local";
  if (backend === "local") {
    await assertLocalPopplerInstalled(env);
    return createLocalPdfRenderer();
  }
  if (backend === "fleet") {
    if (!env.FFFLEET_URL) throw new Error("WORK_BACKEND=fleet needs FFFLEET_URL");
    const { createFleet } = await import("fffleet");
    const fleet = createFleet({
      url: env.FFFLEET_URL,
      clientId: env.FFFLEET_CLIENT_ID,
      clientSecret: env.FFFLEET_CLIENT_SECRET,
      fallback: "none",
    });
    return createFleetPdfRenderer({
      fleet,
      publicUrl: env.SIPSI_PUBLIC_URL,
      linkSecret: env.SIPSI_LINK_SECRET || null,
    });
  }
  throw new Error(`WORK_BACKEND must be "local" or "fleet", got "${backend}"`);
}
