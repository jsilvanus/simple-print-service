/**
 * Plain-text helpers for the human output. No colours, so the output pipes cleanly.
 */

/** @param {unknown} value */
export function cell(value) {
  if (value === null || value === undefined || value === "") return "-";
  return String(value);
}

/** @param {unknown} value */
export function yesNo(value) {
  return value ? "yes" : "no";
}

/**
 * Left-aligned table with a header row.
 * @param {string[]} headers
 * @param {unknown[][]} rows
 */
export function table(headers, rows) {
  const cells = [headers, ...rows.map((row) => row.map(cell))];
  const widths = headers.map((_, column) => Math.max(...cells.map((row) => row[column].length)));
  return cells
    .map((row) => row.map((text, column) => (column === row.length - 1 ? text : text.padEnd(widths[column]))).join("  ").trimEnd())
    .join("\n");
}

/**
 * Two-column "label: value" block.
 * @param {[string, unknown][]} pairs
 */
export function keyValue(pairs) {
  const width = Math.max(...pairs.map(([label]) => label.length));
  return pairs.map(([label, value]) => `${label.padEnd(width)}  ${cell(value)}`).join("\n");
}
