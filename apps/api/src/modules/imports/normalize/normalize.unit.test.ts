import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  mappingProfileSchema,
  normalizedRowSchema,
  type MappingProfile,
} from '@reconly/shared';
import { describe, expect, it } from 'vitest';
import { MAX_SAFE_MINOR_BIGINT, parseAmount } from './amount.js';
import { validateCurrency } from './currency.js';
import { parseDate, parseDateTime } from './date.js';
import { normalizeReference } from './reference.js';
import { normalizeRow, type OrgDefaults } from './row.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ORG_DEFAULTS: OrgDefaults = { defaultCurrency: 'INR', timezone: 'Asia/Kolkata' };

function createPrng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function formatBigIntForTest(
  minor: bigint,
  exponent: number,
  grouping: 'none' | 'western' | 'indian',
): string {
  const neg = minor < 0n;
  const abs = neg ? -minor : minor;
  const div = 10n ** BigInt(exponent);
  const whole = (abs / div).toString();
  const frac = exponent > 0 ? (abs % div).toString().padStart(exponent, '0') : '';

  let grouped = whole;
  if (grouping === 'western' && whole.length > 3) {
    const parts: string[] = [];
    for (let i = whole.length; i > 0; i -= 3) {
      parts.unshift(whole.slice(Math.max(0, i - 3), i));
    }
    grouped = parts.join(',');
  } else if (grouping === 'indian' && whole.length > 3) {
    const last3 = whole.slice(-3);
    const rest = whole.slice(0, -3);
    const parts: string[] = [];
    for (let i = rest.length; i > 0; i -= 2) {
      parts.unshift(rest.slice(Math.max(0, i - 2), i));
    }
    grouped = `${parts.join(',')},${last3}`;
  }

  return `${neg ? '-' : ''}${grouped}${exponent > 0 ? `.${frac}` : ''}`;
}

describe('Row normalizers unit tests', () => {
  it('a) parseAmount handles major_decimal, minor_integer, groupings, stripSymbols, rejections, and round-trip property', () => {
    expect(
      parseAmount('₹ 1,00,000.50', {
        unit: 'major_decimal',
        grouping: 'indian',
        stripSymbols: ['₹'],
        exponent: 2,
      }),
    ).toEqual({ ok: true, empty: false, minor: 10_000_050n });

    expect(
      parseAmount('100,000.50', {
        unit: 'major_decimal',
        grouping: 'western',
        stripSymbols: [],
        exponent: 2,
      }),
    ).toEqual({ ok: true, empty: false, minor: 10_000_050n });

    expect(
      parseAmount('10.500', {
        unit: 'major_decimal',
        grouping: 'none',
        stripSymbols: [],
        exponent: 2,
      }),
    ).toEqual({ ok: true, empty: false, minor: 1050n });

    expect(
      parseAmount('10.005', {
        unit: 'major_decimal',
        grouping: 'none',
        stripSymbols: [],
        exponent: 2,
      }),
    ).toMatchObject({ ok: false, code: 'amount_precision_loss' });

    expect(
      parseAmount('1000', {
        unit: 'minor_integer',
        grouping: 'none',
        stripSymbols: [],
        exponent: 2,
      }),
    ).toEqual({ ok: true, empty: false, minor: 1000n });

    expect(
      parseAmount('10.00', {
        unit: 'minor_integer',
        grouping: 'none',
        stripSymbols: [],
        exponent: 2,
      }),
    ).toMatchObject({ ok: false, code: 'invalid_amount' });

    for (const bad of ['1,2,3', '1e5', '.50', '(100.00)', '1 000', '100.', '1,00,000,000.00']) {
      expect(
        parseAmount(bad, {
          unit: 'major_decimal',
          grouping: 'auto',
          stripSymbols: [],
          exponent: 2,
        }),
        `Expected ${bad} to be rejected`,
      ).toMatchObject({ ok: false, code: 'invalid_amount' });
    }

    expect(
      parseAmount('9007199254740992', {
        unit: 'minor_integer',
        grouping: 'none',
        stripSymbols: [],
        exponent: 2,
      }),
    ).toMatchObject({ ok: false, code: 'amount_out_of_range' });

    expect(
      parseAmount('₹   ', {
        unit: 'major_decimal',
        grouping: 'auto',
        stripSymbols: ['₹'],
        exponent: 2,
      }),
    ).toEqual({ ok: true, empty: true });

    // Round-trip property test with seeded PRNG
    const rng = createPrng(12345);
    const fixedValues = [0n, 1n, 99n, 100n, 100050n, MAX_SAFE_MINOR_BIGINT];
    for (const exp of [0, 2, 3]) {
      for (const grouping of ['none', 'western', 'indian'] as const) {
        for (const val of fixedValues) {
          const text = formatBigIntForTest(val, exp, grouping);
          const parsed = parseAmount(text, {
            unit: 'major_decimal',
            grouping,
            stripSymbols: [],
            exponent: exp,
          });
          expect(parsed).toEqual({ ok: true, empty: false, minor: val });
        }
        for (let i = 0; i < 25; i++) {
          const val = BigInt(Math.floor(rng() * 100_000_000));
          const text = formatBigIntForTest(val, exp, grouping);
          const parsed = parseAmount(text, {
            unit: 'major_decimal',
            grouping,
            stripSymbols: [],
            exponent: exp,
          });
          expect(parsed).toEqual({ ok: true, empty: false, minor: val });
        }
      }
    }
  });

  it('b) validates currencies, normalizes references, and parses dates/datetimes with DST & leap rules', () => {
    expect(validateCurrency('INR')).toEqual({ ok: true, currency: 'INR', exponent: 2 });
    expect(validateCurrency('JPY')).toEqual({ ok: true, currency: 'JPY', exponent: 0 });
    expect(validateCurrency('KWD')).toEqual({ ok: true, currency: 'KWD', exponent: 3 });
    expect(validateCurrency('XXY')).toMatchObject({ ok: false, code: 'invalid_currency' });
    expect(validateCurrency('XXX')).toMatchObject({ ok: false, code: 'invalid_currency' });
    expect(validateCurrency('inr')).toMatchObject({ ok: false, code: 'invalid_currency' });

    expect(
      normalizeReference('  pay-001 ', {
        trim: true,
        uppercase: true,
        stripPrefixes: ['PA', 'PAY-'],
      }),
    ).toBe('001');
    expect(
      normalizeReference('PAY-', {
        trim: true,
        uppercase: true,
        stripPrefixes: ['PAY-'],
      }),
    ).toBeNull();

    // Calendar & format checks
    expect(parseDate('29-02-2028', 'DD-MM-YYYY')).toEqual({ ok: true, date: '2028-02-29' });
    expect(parseDate('29-02-2025', 'DD-MM-YYYY')).toMatchObject({ ok: false, code: 'invalid_date' });
    expect(parseDate('05/03/2026', 'DD/MM/YYYY')).toEqual({ ok: true, date: '2026-03-05' });
    expect(parseDate('05/03/2026', 'MM/DD/YYYY')).toEqual({ ok: true, date: '2026-05-03' });

    expect(parseDateTime('13-03-2026 24:00', 'DD-MM-YYYY HH:mm', 'Asia/Kolkata')).toMatchObject({
      ok: false,
      code: 'invalid_date',
    });
    expect(parseDateTime('13-03-2026 10:60', 'DD-MM-YYYY HH:mm', 'Asia/Kolkata')).toMatchObject({
      ok: false,
      code: 'invalid_date',
    });

    // Asia/Kolkata (+05:30) and UTC day boundary
    expect(
      parseDateTime('2026-03-31T20:00:00Z', 'ISO8601', 'Asia/Kolkata'),
    ).toEqual({
      ok: true,
      occurredAt: '2026-03-31T20:00:00.000Z',
      occurredAtPrecision: 'datetime',
      valueDate: '2026-04-01',
      warnings: [],
    });

    // America/New_York DST gap (2026-03-08 02:30 nonexistent)
    expect(
      parseDateTime('08-03-2026 02:30', 'DD-MM-YYYY HH:mm', 'America/New_York'),
    ).toMatchObject({ ok: false, code: 'nonexistent_local_time' });

    // America/New_York DST overlap (2026-11-01 01:30 -> earlier instant EDT = UTC-4 -> 05:30Z)
    const overlap = parseDateTime('01-11-2026 01:30', 'DD-MM-YYYY HH:mm', 'America/New_York');
    expect(overlap).toMatchObject({
      ok: true,
      occurredAt: '2026-11-01T05:30:00.000Z',
      occurredAtPrecision: 'datetime',
      valueDate: '2026-11-01',
    });
    if (overlap.ok) {
      expect(overlap.warnings.some((w) => w.code === 'ambiguous_local_time')).toBe(true);
    }
  });

  it('c) normalizeRow handles gateway and bank edge cases (settlement, net mismatch, debit_credit, formula text)', () => {
    const gwProfile: MappingProfile = mappingProfileSchema.parse({
      schemaVersion: 1,
      sourceKind: 'gateway',
      fields: {
        externalId: { column: 'txn_id' },
        reference: { column: 'reference' },
        settlementId: { column: 'settlement_id' },
        description: { column: 'description' },
        kind: { column: 'kind' },
      },
      amount: {
        mode: 'gross_fee_tax_net',
        grossColumn: 'gross_amount',
        feeColumn: 'fee',
        taxColumn: 'tax',
        netColumn: 'net_amount',
        unit: 'major_decimal',
        grouping: 'none',
        stripSymbols: [],
      },
      currency: { column: 'currency' },
      direction: { source: 'kind' },
      kindMap: {
        payment: 'payment',
        refund: 'refund',
        chargeback: 'chargeback',
        settlement: 'settlement',
      },
      dates: {
        timezone: 'Asia/Kolkata',
        occurredAt: { column: 'created_at', format: 'ISO8601' },
      },
    });
    const gwHeaders = ['txn_id', 'kind', 'reference', 'settlement_id', 'currency', 'gross_amount', 'fee', 'tax', 'net_amount', 'created_at', 'description'];

    // Net mismatch warning + formula description preserved
    const mismatch = normalizeRow(
      gwProfile,
      gwHeaders,
      ['T1', 'payment', 'PAY-1', '', 'INR', '100.00', '2.00', '0.36', '95.00', '2026-03-10T10:00:00+05:30', '=HYPERLINK("x")'],
      2,
      ORG_DEFAULTS,
    );
    expect(mismatch.normalized).not.toBeNull();
    expect(mismatch.normalized?.flags).toContain('net_mismatch');
    expect(mismatch.normalized?.description).toBe('=HYPERLINK("x")');
    expect(mismatch.issues.some((i) => i.code === 'net_mismatch' && i.severity === 'warning')).toBe(true);

    // Unknown kind
    const badKind = normalizeRow(
      gwProfile,
      gwHeaders,
      ['T2', 'mystery', 'PAY-2', '', 'INR', '100.00', '0.00', '0.00', '100.00', '2026-03-10T10:00:00+05:30', ''],
      3,
      ORG_DEFAULTS,
    );
    expect(badKind.normalized).toBeNull();
    expect(badKind.issues.some((i) => i.code === 'unknown_kind')).toBe(true);

    // Missing reference on payment row
    const noRef = normalizeRow(
      gwProfile,
      gwHeaders,
      ['T3', 'payment', '', '', 'INR', '100.00', '0.00', '0.00', '100.00', '2026-03-10T10:00:00+05:30', ''],
      4,
      ORG_DEFAULTS,
    );
    expect(noRef.normalized).toBeNull();
    expect(noRef.issues.some((i) => i.code === 'missing_required_field' && i.field === 'reference')).toBe(true);

    // Bank debit_credit both / neither
    const bankProfile: MappingProfile = mappingProfileSchema.parse({
      schemaVersion: 1,
      sourceKind: 'bank',
      fields: {
        externalId: { column: 'utr' },
        reference: { column: 'reference' },
        description: { column: 'narration' },
      },
      amount: {
        mode: 'debit_credit',
        debitColumn: 'debit',
        creditColumn: 'credit',
        unit: 'major_decimal',
        grouping: 'auto',
        stripSymbols: [],
      },
      currency: { fixed: 'INR' },
      direction: { source: 'debit_credit' },
      dates: {
        timezone: 'Asia/Kolkata',
        valueDate: { column: 'value_date', format: 'DD/MM/YYYY' },
      },
    });
    const bankHeaders = ['value_date', 'utr', 'reference', 'narration', 'debit', 'credit'];

    const both = normalizeRow(bankProfile, bankHeaders, ['10/03/2026', 'U1', 'R1', 'N', '10.00', '20.00'], 2, ORG_DEFAULTS);
    expect(both.normalized).toBeNull();
    expect(both.issues.some((i) => i.code === 'debit_and_credit_both')).toBe(true);

    const neither = normalizeRow(bankProfile, bankHeaders, ['10/03/2026', 'U2', 'R2', 'N', '', ''], 3, ORG_DEFAULTS);
    expect(neither.normalized).toBeNull();
    expect(neither.issues.some((i) => i.code === 'debit_and_credit_neither')).toBe(true);
  });

  it('f) fuzzes 500 seeded records deterministically and never leaks cell values into issue messages', () => {
    const profile: MappingProfile = mappingProfileSchema.parse({
      schemaVersion: 1,
      sourceKind: 'bank',
      fields: {
        externalId: { column: 'utr' },
        reference: { column: 'reference' },
        description: { column: 'narration' },
      },
      amount: {
        mode: 'debit_credit',
        debitColumn: 'debit',
        creditColumn: 'credit',
        unit: 'major_decimal',
        grouping: 'auto',
        stripSymbols: [],
      },
      currency: { fixed: 'INR' },
      direction: { source: 'debit_credit' },
      dates: {
        timezone: 'Asia/Kolkata',
        valueDate: { column: 'value_date', format: 'DD/MM/YYYY' },
      },
    });
    const headers = ['value_date', 'utr', 'reference', 'narration', 'debit', 'credit'];
    const rng = createPrng(555123);
    const tokens = ['', '10/03/2026', '31/02/2026', '100.00', '-5.00', '1,00,000.50', 'abc', 'SECRET_CELL_MARKER_XYZ'];

    for (let i = 0; i < 500; i++) {
      const record = headers.map(() => tokens[Math.floor(rng() * tokens.length)]!);
      const r1 = normalizeRow(profile, headers, record, i + 2, ORG_DEFAULTS);
      const r2 = normalizeRow(profile, headers, record, i + 2, ORG_DEFAULTS);
      expect(JSON.stringify(r1)).toBe(JSON.stringify(r2));
      if (r1.normalized) {
        expect(normalizedRowSchema.safeParse(r1.normalized).success).toBe(true);
      }
      expect(JSON.stringify(r1.issues)).not.toContain('SECRET_CELL_MARKER_XYZ');
    }
  });

  it('static guard: normalize source files do not use parseFloat, Number(), Date.parse, new Date(non-int), or Math.round', async () => {
    const files = (await readdir(__dirname)).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'),
    );
    expect(files.length).toBeGreaterThan(0);

    const forbidden = [/\bparseFloat\b/, /\bNumber\(/, /\bDate\.parse\b/, /\bMath\.round\b/];
    for (const file of files) {
      const content = await readFile(path.join(__dirname, file), 'utf8');
      for (const pattern of forbidden) {
        expect(pattern.test(content), `Forbidden ${pattern} in ${file}`).toBe(false);
      }
      // Only integer-timestamp "new Date(utcMs)" / "new Date(utcRes.utcMs)" are allowed in date.ts
      const newDateMatches = content.match(/new Date\([^)]*\)/g) ?? [];
      for (const m of newDateMatches) {
        expect(
          ['new Date(utcMs)', 'new Date(utcRes.utcMs)'].includes(m),
          `Disallowed new Date() in ${file}: ${m}`,
        ).toBe(true);
      }
    }
  });
});
