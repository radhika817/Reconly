const FORMULA_PREFIX_CHARS = new Set(['=', '+', '-', '@', '\t', '\r']);
const SAFE_NUMERIC_REGEX = /^-?\d+(\.\d+)?$/;

export interface CsvCell {
  value: string | null | undefined;
  kind: 'text' | 'numeric';
}

/**
 * Applies CSV formula-injection escaping and RFC 4180 quoting to a single cell.
 * - Text cells beginning with =, +, -, @, TAB, or CR are prefixed with `'`.
 * - Numeric cells are exempt ONLY when the entire value matches ^-?\d+(\.\d+)?$.
 */
export function escapeCsvCell(raw: string | null | undefined, kind: 'text' | 'numeric'): string {
  const str = raw ?? '';
  let safe = str;

  if (safe.length > 0) {
    const isSafeNumeric = kind === 'numeric' && SAFE_NUMERIC_REGEX.test(safe);
    if (!isSafeNumeric && FORMULA_PREFIX_CHARS.has(safe[0]!)) {
      safe = `'${safe}`;
    }
  }

  if (
    safe.includes('"') ||
    safe.includes(',') ||
    safe.includes('\n') ||
    safe.includes('\r')
  ) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

export function formatCsvRow(cells: readonly CsvCell[]): string {
  return `${cells.map((c) => escapeCsvCell(c.value, c.kind)).join(',')}\n`;
}

