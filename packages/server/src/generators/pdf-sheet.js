import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { isIsoDate } from "./common.js";

/**
 * A small renderer for one-page-style sheets (A5 or A4, portrait) built from a document model:
 *
 *   { title, subtitle?, date?: "YYYY-MM-DD", sections: [{ heading?, lines?: string[], items?: string[] }] }
 *
 * `lines` are paragraphs, `items` are bulleted entries (hanging indent). Text is wrapped by measured width,
 * headings are kept with the text that follows them, and the sheet breaks onto a new page when it is full.
 * Fonts are the PDF standard Helvetica family, which uses WinAnsi (Latin-1 plus common punctuation): ä, ö, å,
 * Ä, Ö, Å, € and typographic dashes and quotes are kept; any other character is written as "?".
 * No network, no native code: pdf-lib only.
 */

/** Page sizes in PostScript points, portrait. */
export const PAGE_SIZES = Object.freeze({
  A5: [419.53, 595.28],
  A4: [595.28, 841.89],
});

const MARGIN = 36;
const FOOTER_SIZE = 8;

/** Font size and line height per role (points). */
const STYLE = Object.freeze({
  title: { size: 20, lineHeight: 25, font: "bold", before: 0, after: 4 },
  subtitle: { size: 12, lineHeight: 16, font: "oblique", before: 0, after: 2 },
  date: { size: 9, lineHeight: 12, font: "regular", before: 0, after: 6 },
  heading: { size: 13, lineHeight: 17, font: "bold", before: 10, after: 3 },
  body: { size: 11, lineHeight: 15, font: "regular", before: 0, after: 0 },
});
const BULLET_INDENT = 12;
const BULLET = "•";

const MAX_TITLE = 200;
const MAX_LINE = 1000;
const MAX_SECTIONS = 60;
const MAX_LINES = 600;

export class SheetError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "SheetError";
  }
}

/**
 * Checks the document model and returns a clean copy. Throws SheetError with a message for the first problem.
 * @param {unknown} model
 */
export function validateSheet(model) {
  if (typeof model !== "object" || model === null || Array.isArray(model)) {
    throw new SheetError("sheet model must be an object");
  }
  const title = typeof model.title === "string" ? model.title.trim() : "";
  if (!title) throw new SheetError("sheet title is required");
  if (title.length > MAX_TITLE) throw new SheetError(`sheet title must be at most ${MAX_TITLE} characters`);
  const subtitle = model.subtitle == null ? null : String(model.subtitle).trim() || null;
  let date = null;
  if (model.date != null) {
    if (!isIsoDate(model.date)) {
      throw new SheetError("sheet date must be an ISO date (YYYY-MM-DD)");
    }
    date = model.date;
  }
  if (!Array.isArray(model.sections)) throw new SheetError("sheet sections must be an array");
  if (model.sections.length > MAX_SECTIONS) throw new SheetError(`sheet has more than ${MAX_SECTIONS} sections`);

  let total = 0;
  const sections = model.sections.map((section, index) => {
    if (typeof section !== "object" || section === null) throw new SheetError(`section ${index + 1} must be an object`);
    const heading = section.heading == null ? null : String(section.heading).trim() || null;
    const lines = [];
    for (const [key, bullet] of [["lines", false], ["items", true]]) {
      if (section[key] === undefined) continue;
      if (!Array.isArray(section[key]) || section[key].some((v) => typeof v !== "string")) {
        throw new SheetError(`section ${index + 1} ${key} must be an array of strings`);
      }
      for (const value of section[key]) {
        if (value.trim() === "") continue;
        if (value.length > MAX_LINE) throw new SheetError(`a line in section ${index + 1} is longer than ${MAX_LINE} characters`);
        total += 1;
        lines.push({ text: value, bullet });
      }
    }
    if (total > MAX_LINES) throw new SheetError(`sheet has more than ${MAX_LINES} lines`);
    return { heading, lines };
  });
  return { title, subtitle, date, sections };
}

/**
 * Replaces characters WinAnsi cannot show and control characters, and normalises the text.
 * @param {string} text
 * @param {(ch: string) => boolean} canEncode
 */
export function cleanText(text, canEncode) {
  const normalised = String(text).normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  let out = "";
  for (const ch of normalised) out += canEncode(ch) ? ch : "?";
  return out;
}

/**
 * Greedy word wrap by measured width. A word wider than the column is split by character.
 * @param {string} text
 * @param {(s: string) => number} width measures a string in points
 * @param {number} maxWidth
 * @returns {string[]} at least one line (empty text gives [""])
 */
export function wrapText(text, width, maxWidth) {
  const words = text.split(" ").filter((w) => w.length > 0);
  if (words.length === 0) return [""];
  const lines = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (width(candidate) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    current = "";
    if (width(word) <= maxWidth) {
      current = word;
      continue;
    }
    // Break an over-long word into pieces that fit.
    let piece = "";
    for (const ch of word) {
      if (piece && width(piece + ch) > maxWidth) {
        lines.push(piece);
        piece = ch;
      } else {
        piece += ch;
      }
    }
    current = piece;
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Lays the model out on pages. Pure given the fonts: returns the pages as lists of draw operations.
 * @param {ReturnType<typeof validateSheet>} sheet
 * @param {{ regular: any, bold: any, oblique: any }} fonts pdf-lib fonts
 * @param {[number, number]} pageSize
 * @returns {Array<Array<{ text: string, font: any, size: number, x: number, y: number }>>}
 */
export function layoutSheet(sheet, fonts, pageSize) {
  const [pageWidth, pageHeight] = pageSize;
  const contentWidth = pageWidth - 2 * MARGIN;
  const bottom = MARGIN + FOOTER_SIZE + 10;
  const canEncode = (ch) => {
    try {
      fonts.regular.encodeText(ch);
      return true;
    } catch {
      return false;
    }
  };
  const fontFor = (kind) => fonts[STYLE[kind].font];
  const measure = (kind) => (s) => fontFor(kind).widthOfTextAtSize(s, STYLE[kind].size);

  const pages = [[]];
  let y = pageHeight - MARGIN;
  const current = () => pages[pages.length - 1];
  const newPage = () => {
    pages.push([]);
    y = pageHeight - MARGIN;
  };

  /** Writes wrapped text in one role; `indent` shifts the continuation lines (bullets). */
  const place = (kind, text, { x = MARGIN, indent = 0, bulletMark = false } = {}) => {
    const style = STYLE[kind];
    const cleaned = cleanText(text, canEncode);
    const width = measure(kind);
    const avail = contentWidth - (x - MARGIN) - indent;
    const lines = wrapText(cleaned, width, avail);
    lines.forEach((line, i) => {
      if (y - style.lineHeight < bottom) newPage();
      const offset = i === 0 && bulletMark ? 0 : indent;
      const drawText = i === 0 && bulletMark ? `${BULLET} ${line}` : line;
      current().push({ text: drawText, font: fontFor(kind), size: style.size, x: x + offset, y: y - style.size });
      y -= style.lineHeight;
    });
  };

  place("title", sheet.title);
  if (sheet.subtitle) place("subtitle", sheet.subtitle);
  if (sheet.date) place("date", sheet.date);
  y -= STYLE.title.after;

  for (const section of sheet.sections) {
    if (section.heading) {
      // Keep a heading with at least its first line below it.
      const needed = STYLE.heading.before + STYLE.heading.lineHeight + STYLE.body.lineHeight;
      if (y - needed < bottom) newPage();
      else if (current().length > 0) y -= STYLE.heading.before;
      place("heading", section.heading);
      y -= STYLE.heading.after;
    }
    for (const line of section.lines) {
      if (line.bullet) place("body", line.text, { indent: BULLET_INDENT, bulletMark: true });
      else place("body", line.text);
    }
    y -= STYLE.body.after;
  }
  return pages;
}

/**
 * Renders the model to PDF bytes.
 * @param {unknown} model
 * @param {{ format?: "A5" | "A4" }} [options]
 * @returns {Promise<Buffer>}
 */
export async function renderSheet(model, { format = "A5" } = {}) {
  const pages = await sheetPages(model, { format });
  return pages.bytes;
}

/**
 * Number of pages the model needs at the given format (the same layout as renderSheet).
 * @param {unknown} model
 * @param {{ format?: "A5" | "A4" }} [options]
 * @returns {Promise<number>}
 */
export async function sheetPageCount(model, { format = "A5" } = {}) {
  return (await sheetPages(model, { format })).pageCount;
}

async function sheetPages(model, { format }) {
  const size = PAGE_SIZES[format];
  if (!size) throw new SheetError(`format must be A5 or A4, got "${format}"`);
  const sheet = validateSheet(model);

  const doc = await PDFDocument.create();
  doc.setTitle(sheet.title);
  doc.setProducer("SiPSi generators");
  doc.setCreator("SiPSi generators");
  const fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    oblique: await doc.embedFont(StandardFonts.HelveticaOblique),
  };
  const pages = layoutSheet(sheet, fonts, size);
  const total = pages.length;
  pages.forEach((ops, index) => {
    const page = doc.addPage(size);
    for (const op of ops) {
      page.drawText(op.text, { x: op.x, y: op.y, size: op.size, font: op.font, color: rgb(0, 0, 0) });
    }
    const label = total > 1 ? `${index + 1} / ${total}` : "";
    if (label) {
      const w = fonts.regular.widthOfTextAtSize(label, FOOTER_SIZE);
      page.drawText(label, { x: (size[0] - w) / 2, y: MARGIN / 2, size: FOOTER_SIZE, font: fonts.regular, color: rgb(0.3, 0.3, 0.3) });
    }
  });
  const bytes = await doc.save();
  return { bytes: Buffer.from(bytes), pageCount: total };
}
