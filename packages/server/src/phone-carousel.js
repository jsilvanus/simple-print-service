/** Milliseconds a leaflet page stays on screen before the next page turns in (auto rotation). */
export const ROTATE_MS = 4000;

/** Length of one page turn (ms): half of it turns the old page out, half turns the new one in. */
export const TURN_MS = 500;

/**
 * The phone page's carousel arithmetic. Each function is inlined into the page script with
 * toString() (like safeReturnUrl), so none may use imports or module-level names, and none may
 * contain backticks or a dollar sign followed by a brace.
 */

/**
 * Index i wrapped into a ring of count items, both ways (-1 gives count - 1). 0 when count is 0.
 * @param {number} i
 * @param {number} count
 * @returns {number}
 */
export function wrapIndex(i, count) {
  if (!(count > 0)) return 0;
  return ((i % count) + count) % count;
}

/**
 * Number of pages a leaflet rotates through: its pageCount when that is more than 1, else 1
 * (a single-page leaflet, or one whose page count is unknown, just shows its cover).
 * @param {{ pageCount?: number | null } | null | undefined} leaflet
 * @returns {number}
 */
export function pagesOf(leaflet) {
  const n = leaflet ? Number(leaflet.pageCount) : 0;
  return n > 1 ? Math.floor(n) : 1;
}

/**
 * The page (1-based) that follows `page` in a leaflet of `pages` pages, wrapping after the last.
 * @param {number} page
 * @param {number} pages
 * @returns {number}
 */
export function nextPage(page, pages) {
  return pages > 1 ? wrapIndex(page, pages) + 1 : 1;
}

/**
 * Whether the visible leaflet should rotate now. Rotation needs the toggle on, reduced motion off,
 * more than one page, no hover or focus inside the carousel, no modal dialog open, the landing view
 * visible and the document visible.
 * @param {{ on: boolean, reduced: boolean, pages: number, hovered: boolean, focused: boolean, modal: boolean, visible: boolean, hidden: boolean }} state
 * @returns {boolean}
 */
export function rotationWanted({ on, reduced, pages, hovered, focused, modal, visible, hidden }) {
  return Boolean(on && !reduced && pages > 1 && !hovered && !focused && !modal && visible && !hidden);
}

/**
 * Accessible name of a leaflet's dot button.
 * @param {number} n one-based position
 * @param {string} title
 * @returns {string}
 */
export function dotLabel(n, title) {
  return "Esite " + n + ": " + title;
}

/**
 * Page position for screen readers, one-based.
 * @param {number} page
 * @param {number} pages
 * @returns {string}
 */
export function pageLabel(page, pages) {
  return "Sivu " + page + " / " + pages;
}

/**
 * The live count shown after the heading "Esitteet", for a zero-based index.
 * @param {number} i
 * @param {number} count
 * @returns {string}
 */
export function countLabel(i, count) {
  return " – esite " + (i + 1) + "/" + count;
}
