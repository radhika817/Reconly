/**
 * Escapes a single field according to RFC 4180.
 * Quotes fields containing commas, double quotes, CR, or LF,
 * and doubles any internal double quotes.
 */
export function escapeCsvField(value: string): string {
  if (
    value.includes(',') ||
    value.includes('"') ||
    value.includes('\n') ||
    value.includes('\r')
  ) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

/**
 * Formats one CSV row with LF line ending ("\n").
 */
export function formatCsvRow(fields: readonly string[]): string {
  return `${fields.map(escapeCsvField).join(',')}\n`;
}

