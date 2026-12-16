/**
 * One CSV cell, safe to open in Excel (Dec 2026, review of #813).
 *
 * Formula guard: a text cell starting with = + - @, a tab or a carriage return
 * is read as a formula by spreadsheet apps ("=HYPERLINK(…)" in a ticket subject),
 * so it gets a leading single quote. Then the cell is quoted when it holds a
 * comma, a quote, CR or LF (quotes doubled).
 *
 * A real number (typeof 'number') is written as is, negatives included: only a
 * writer that knows the column is numeric passes a number. Everything else is
 * text. Keep in sync with backend/src/utils/csv.js.
 */
const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  let s = value instanceof Date ? value.toISOString() : String(value);
  if (FORMULA_START.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One CSV line from a list of cells. */
export function csvLine(cells) {
  return cells.map(csvCell).join(',');
}

/**
 * The formula guard alone, for writers that let a library do the quoting
 * (SheetJS sheet_to_csv): text starting with = + - @, tab or CR gets a leading
 * single quote; numbers, dates and empty values are returned as they are.
 */
export function guardFormula(value) {
  if (typeof value !== 'string') return value;
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}
