/**
 * Minimal RFC 4180 CSV helpers used by the admin data exports.
 *
 * - Cells containing `"`, `,`, CR or LF are quoted and inner quotes doubled.
 * - Strings starting with a spreadsheet formula trigger (`=`, `+`, `-`, `@`,
 *   tab, CR) are prefixed with `'` so Excel/Sheets never evaluate untrusted
 *   user content (CSV injection guard).
 * - Dates serialize as ISO 8601, objects/arrays as JSON, null/undefined as an
 *   empty cell. Numbers and booleans are emitted verbatim.
 */

const FORMULA_TRIGGER = /^[=+\-@\t\r]/;

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';

  let text: string;
  if (value instanceof Date) {
    text = Number.isNaN(value.getTime()) ? '' : value.toISOString();
  } else if (typeof value === 'object') {
    text = JSON.stringify(value);
  } else {
    text = String(value);
  }

  if (FORMULA_TRIGGER.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** One CSV record (no trailing newline). */
export function csvLine(cells: readonly unknown[]): string {
  return cells.map(csvCell).join(',');
}

/** Header + rows joined with CRLF, terminating CRLF included. */
export function toCsv(header: readonly string[], rows: ReadonlyArray<readonly unknown[]>): string {
  return [csvLine(header), ...rows.map((row) => csvLine(row))].join('\r\n') + '\r\n';
}
