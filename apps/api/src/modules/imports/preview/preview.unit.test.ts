import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeHeaderFingerprint,
  importPreviewSchema,
  normalizeHeaderName,
} from '@reconly/shared';
import iconv from 'iconv-lite';
import { describe, expect, it } from 'vitest';
import { buildPreview } from './build-preview.js';
import { detectDelimiter, PreviewParseError } from './delimiter.js';
import { detectEncoding, detectLineEnding } from './encoding.js';
import { detectColumnTypes, isValidCalendarDate } from './type-detector.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function createPrng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('CSV preview unit tests', () => {
  it('a) detects UTF-8 with/without BOM, multibyte UTF-8, and Windows-1252 fallback', () => {
    const plain = Buffer.from('a,b\n1,hello\n', 'utf8');
    expect(detectEncoding(plain)).toMatchObject({
      name: 'utf-8',
      hasBom: false,
      assumed: false,
    });

    const withBom = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('a,b\n1,₹100 café\n', 'utf8'),
    ]);
    const bomRes = detectEncoding(withBom);
    expect(bomRes).toMatchObject({
      name: 'utf-8',
      hasBom: true,
      assumed: false,
    });
    expect(bomRes.text).toContain('₹100 café');

    const win1252 = iconv.encode('name,note\n1,café\n', 'win1252');
    const winRes = detectEncoding(win1252);
    expect(winRes).toMatchObject({
      name: 'windows-1252',
      hasBom: false,
      assumed: true,
    });
    expect(winRes.text).toContain('café');

    const preview = buildPreview(win1252);
    expect(preview.encoding).toEqual({
      name: 'windows-1252',
      hasBom: false,
      assumed: true,
    });
    expect(preview.warnings.some((w) => w.code === 'encoding_assumed')).toBe(true);
  });

  it('b) detects delimiters (comma, semicolon, tab, pipe), quoted fields/newlines, single-column, and line endings', () => {
    expect(detectDelimiter('a,b,c\n1,2,3\n')).toMatchObject({
      name: 'comma',
      confidence: 'high',
      singleColumn: false,
    });
    expect(detectDelimiter('a;b;c\n1;2;3\n')).toMatchObject({
      name: 'semicolon',
      confidence: 'high',
    });
    expect(detectDelimiter('a\tb\tc\n1\t2\t3\n')).toMatchObject({
      name: 'tab',
      confidence: 'high',
    });
    expect(detectDelimiter('a|b|c\n1|2|3\n')).toMatchObject({
      name: 'pipe',
      confidence: 'high',
    });

    // Semicolons inside quoted comma-delimited fields must not confuse detection
    const quoted = 'id,note,amt\n1,"a;b;c\nline2",10.00\n2,"d;e;f",20.00\n';
    const quotedPreview = buildPreview(quoted);
    expect(quotedPreview.delimiter).toEqual({ name: 'comma', confidence: 'high' });
    expect(quotedPreview.rows[0]?.[1]).toBe('a;b;c\nline2');

    // Single-column file defaults to comma low with single_column warning
    const singleCol = buildPreview('id\n1\n2\n3\n');
    expect(singleCol.delimiter).toEqual({ name: 'comma', confidence: 'low' });
    expect(singleCol.warnings.some((w) => w.code === 'single_column')).toBe(true);

    expect(detectLineEnding('a,b\n1,2\n')).toBe('lf');
    expect(detectLineEnding('a,b\r\n1,2\r\n')).toBe('crlf');
    expect(detectLineEnding('a,b\r1,2\r')).toBe('cr');
    expect(detectLineEnding('a,b\r\n1,2\n')).toBe('mixed');

    const mixedLe = buildPreview('a,b\r\n1,2\n');
    expect(mixedLe.lineEnding).toBe('mixed');
    expect(mixedLe.warnings.some((w) => w.code === 'mixed_line_endings')).toBe(true);
  });

  it('c) normalizes headers, computes order-sensitive SHA-256 fingerprint, and warns on empty/duplicate headers', () => {
    expect(normalizeHeaderName('\uFEFF  Gross   Amount \u00A0')).toBe('gross amount');

    const h1 = ['\uFEFFTxn  ID', 'Gross\tAmount', 'Created At'];
    const h2 = ['txn id', 'gross amount', 'created at'];
    const reordered = ['Created At', 'Txn ID', 'Gross Amount'];

    const fp1 = computeHeaderFingerprint(h1);
    const fp2 = computeHeaderFingerprint(h2);
    const fp3 = computeHeaderFingerprint(reordered);

    expect(fp1).toBe(fp2);
    expect(fp1).not.toBe(fp3);

    const independent = createHash('sha256')
      .update(['txn id', 'gross amount', 'created at'].join('\u001F'), 'utf8')
      .digest('hex');
    expect(fp1).toBe(independent);

    const dupEmpty = buildPreview('id,, ID ,extra\n1,2,3,4\n');
    expect(dupEmpty.warnings.some((w) => w.code === 'empty_header')).toBe(true);
    expect(dupEmpty.warnings.some((w) => w.code === 'duplicate_header')).toBe(true);
  });

  it('d) detects integer, decimal groupings, calendar dates, datetimes, mixed columns, and formula-like cells', () => {
    expect(isValidCalendarDate(2026, 2, 31)).toBe(false);
    expect(isValidCalendarDate(2025, 2, 29)).toBe(false);
    expect(isValidCalendarDate(2028, 2, 29)).toBe(true);

    const headers = [
      'int_col',
      'plain_dec',
      'west_dec',
      'ind_dec',
      'mixed_dec',
      'ambig_date',
      'bad_date',
      'iso_dt',
      'dmy_dt',
      'mixed_int',
      'formula_col',
      'empty_col',
    ];
    const rows = [
      [
        '-42',
        '-25.00',
        '100,000.50',
        '1,00,000.50',
        '100,000.50',
        '05/03/2026',
        '31-02-2026',
        '2026-03-13T11:38:00+05:30',
        '13-03-2026 11:38',
        '10',
        '=HYPERLINK("http://x")',
        '',
      ],
      [
        '100',
        '10.50',
        '1,234.00',
        '12,34,567.89',
        '1,00,000.50',
        '04/02/2026',
        '29-02-2025',
        '2026-03-14T00:00:00Z',
        '29-02-2028 23:59',
        '20',
        '-25.00',
        '',
      ],
      [
        '0',
        '0.01',
        '2,000.00',
        '5,00,000.00',
        '12.34',
        '01/01/2026',
        '29-02-2028',
        '2026-03-15T09:15:30+05:30',
        '01-01-2026 00:00',
        '30',
        '@SUM(1)',
        '',
      ],
      [
        '7',
        '99.99',
        '3,456.78',
        '1,20,000.00',
        '56.78',
        '10/11/2026',
        '01-01-2026',
        '2026-03-16T10:00:00+05:30',
        '02-01-2026 01:02',
        '40',
        '+1+1',
        '',
      ],
      [
        '8',
        '1.23',
        '4,567.89',
        '2,30,000.00',
        '90.12',
        '12/12/2026',
        '02-01-2026',
        '2026-03-17T12:00:00+05:30',
        '03-01-2026 03:04',
        'oops',
        'plain text',
        '',
      ],
    ];

    const cols = detectColumnTypes(headers, rows);
    const byName = Object.fromEntries(cols.map((c) => [c.name, c]));

    expect(byName.int_col?.detectedType).toBe('integer');
    expect(byName.plain_dec).toMatchObject({ detectedType: 'decimal', numberFormat: 'plain' });
    expect(byName.west_dec).toMatchObject({
      detectedType: 'decimal',
      numberFormat: 'western_grouping',
    });
    expect(byName.ind_dec).toMatchObject({
      detectedType: 'decimal',
      numberFormat: 'indian_grouping',
    });
    expect(byName.mixed_dec).toMatchObject({ detectedType: 'decimal', numberFormat: 'mixed' });
    expect(byName.ambig_date).toMatchObject({
      detectedType: 'date',
      dateFormatCandidates: ['DD/MM/YYYY', 'MM/DD/YYYY'],
    });
    expect(byName.bad_date?.detectedType).toBe('text');
    expect(byName.iso_dt).toMatchObject({
      detectedType: 'datetime',
      dateFormatCandidates: ['ISO-8601'],
    });
    expect(byName.dmy_dt).toMatchObject({
      detectedType: 'datetime',
      dateFormatCandidates: ['DD-MM-YYYY HH:mm'],
    });
    expect(byName.mixed_int?.detectedType).toBe('mixed');
    // "-25.00" is a valid decimal, not formula-like; =HYPERLINK, @SUM, +1+1 are 3 formula-like cells
    expect(byName.formula_col?.formulaLikeCount).toBe(3);
    expect(byName.empty_col?.detectedType).toBe('empty');
  });

  it('e) handles ragged rows, >200 columns, >200 char cells, header-only files, and 512 KiB cap', () => {
    const ragged = buildPreview('a,b,c\n1,2\n4,5,6\n');
    expect(ragged.warnings.some((w) => w.code === 'ragged_row' && w.record === 2)).toBe(true);

    const wideHeaders = Array.from({ length: 201 }, (_, i) => `c${i}`).join(',');
    expect(() => buildPreview(`${wideHeaders}\n`)).toThrowError(PreviewParseError);
    try {
      buildPreview(`${wideHeaders}\n`);
    } catch (err) {
      expect((err as PreviewParseError).code).toBe('too_many_columns');
    }

    const longCell = 'x'.repeat(250);
    const cellTrunc = buildPreview(`a,b\n${longCell},ok\n`);
    expect(cellTrunc.rows[0]?.[0]?.length).toBe(200);
    expect(cellTrunc.warnings.filter((w) => w.code === 'cell_truncated')).toHaveLength(1);

    const headerOnly = buildPreview('a,b,c\n');
    expect(headerOnly.rows).toEqual([]);
    expect(headerOnly.previewRowCount).toBe(0);
    expect(headerOnly.warnings.some((w) => w.code === 'no_data_rows')).toBe(true);

    // >50 rows under 512 KiB cap: moreRowsAvailable true, truncated false, no preview_truncated warning
    const sixtyRows = ['a,b', ...Array.from({ length: 60 }, (_, i) => `${i},val`)].join('\n');
    const underCap = buildPreview(sixtyRows);
    expect(underCap.previewRowCount).toBe(50);
    expect(underCap.moreRowsAvailable).toBe(true);
    expect(underCap.truncated).toBe(false);
    expect(underCap.warnings.some((w) => w.code === 'preview_truncated')).toBe(false);

    // 512 KiB cap (test with a smaller maxJsonBytes to verify row dropping)
    const manyRows = ['a,b', ...Array.from({ length: 20 }, (_, i) => `${i},${'y'.repeat(100)}`)].join('\n');
    const capped = buildPreview(manyRows, { maxJsonBytes: 1200 });
    expect(capped.truncated).toBe(true);
    expect(capped.moreRowsAvailable).toBe(true);
    expect(capped.previewRowCount).toBeLessThan(20);
    expect(capped.warnings.some((w) => w.code === 'preview_truncated')).toBe(true);
  });

  it('f) is deterministic and never throws uncaught exceptions across 200 seeded fuzz CSV inputs', () => {
    const sample = 'id,amt,dt\n1,10.00,2026-01-01\n2,20.50,2026-01-02\n';
    const json1 = JSON.stringify(buildPreview(sample));
    const json2 = JSON.stringify(buildPreview(sample));
    expect(json1).toBe(json2);

    const rng = createPrng(987654);
    const alphabet = ['a', 'b', '1', '2', ',', ';', '\t', '|', '"', '\n', '\r', '=', '-', '0', '.', '/'];

    for (let i = 0; i < 200; i++) {
      const len = Math.floor(rng() * 120);
      let raw = '';
      for (let j = 0; j < len; j++) {
        raw += alphabet[Math.floor(rng() * alphabet.length)]!;
      }
      try {
        const res = buildPreview(Buffer.from(raw, 'utf8'));
        expect(importPreviewSchema.safeParse(res).success).toBe(true);
      } catch (err) {
        expect(err).toBeInstanceOf(PreviewParseError);
      }
    }
  });

  it('g) enforces the no-float and no-Date rule in preview source files', async () => {
    const files = (await readdir(__dirname)).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'),
    );
    expect(files.length).toBeGreaterThan(0);

    const forbidden = [/\bparseFloat\b/, /\bNumber\(/, /\bDate\.parse\b/, /\bnew Date\(/];
    for (const file of files) {
      const content = await readFile(path.join(__dirname, file), 'utf8');
      for (const pattern of forbidden) {
        expect(
          pattern.test(content),
          `Forbidden pattern ${pattern} found in ${file}`,
        ).toBe(false);
      }
    }
  });
});

