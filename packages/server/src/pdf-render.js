import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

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
 * Default PDF renderer backed by poppler-utils.
 */
export function createPdfRenderer() {
  return {
    getPageCount: getPdfPageCount,
    renderPagePng: renderPdfPagePng,
  };
}
