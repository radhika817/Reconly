import { parse } from 'csv-parse/sync';
import { describe, expect, it } from 'vitest';
import { escapeCsvCell, formatCsvRow } from './csv-writer.js';

describe('CSV writer & formula-injection escaping', () => {
  it('prefixes =, +, -, @, TAB, CR on text cells', () => {
    expect(escapeCsvCell('=HYPERLINK("http://evil")', 'text')).toBe('"\'=HYPERLINK(""http://evil"")"');
    expect(escapeCsvCell('+1+1', 'text')).toBe("'+1+1");
    expect(escapeCsvCell('-2+3', 'text')).toBe("'-2+3");
    expect(escapeCsvCell('@SUM(1)', 'text')).toBe("'@SUM(1)");
    expect(escapeCsvCell('\tcmd', 'text')).toBe("'\tcmd");
    expect(escapeCsvCell('\rcmd', 'text')).toBe('"\'\rcmd"');
  });

  it('exempts safe numeric values like -25.00 but escapes -2+3 in numeric cells', () => {
    expect(escapeCsvCell('-25.00', 'numeric')).toBe('-25.00');
    expect(escapeCsvCell('1000', 'numeric')).toBe('1000');
    expect(escapeCsvCell('-2+3', 'numeric')).toBe("'-2+3");
  });

  it('round-trips quotes, commas, newlines, and ₹ via RFC 4180', () => {
    const line = formatCsvRow([
      { value: 'REF, "1"\nLine2 ₹500', kind: 'text' },
      { value: '-25.00', kind: 'numeric' },
    ]);
    const parsed = parse(line, { bom: true }) as string[][];
    expect(parsed[0]).toEqual(['REF, "1"\nLine2 ₹500', '-25.00']);
  });
});

