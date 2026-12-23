import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  mappingProfileSchema,
  type MappingProfile,
} from '@reconly/shared';
import { parse as parseCsvSync } from 'csv-parse/sync';
import { describe, expect, it } from 'vitest';
import { buildPreview } from '../preview/build-preview.js';
import { normalizeRow, type OrgDefaults } from '../normalize/row.js';
import { hashMappingConfig } from './mapping.repo.js';
import { suggestMapping } from './suggest.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../../../../');
const ORG_DEFAULTS: OrgDefaults = { defaultCurrency: 'INR', timezone: 'Asia/Kolkata' };

function loadFixtureProfile(filename: string): MappingProfile {
  const raw = readFileSync(
    path.resolve(REPO_ROOT, 'tests/fixtures/mapping-profiles', filename),
    'utf8',
  );
  return mappingProfileSchema.parse(JSON.parse(raw));
}

export const CONFIRMED_FORMAT_A_PROFILE: MappingProfile = loadFixtureProfile('gateway-a.json');
export const CONFIRMED_FORMAT_B_PROFILE: MappingProfile = loadFixtureProfile('gateway-b.json');
export const CONFIRMED_BANK_PROFILE: MappingProfile = loadFixtureProfile('bank.json');

const GENERATOR_REASON_TO_ISSUE_CODE: Record<string, string> = {
  invalid_amount: 'invalid_amount',
  excess_decimal_precision: 'amount_precision_loss',
  unsupported_currency: 'invalid_currency',
  invalid_date: 'invalid_date',
  missing_required_reference: 'missing_required_field',
};

describe('Mapping profile fixtures', () => {
  it('validates all shared mapping profile fixtures against mappingProfileSchema', () => {
    for (const file of ['gateway-a.json', 'gateway-b.json', 'bank.json']) {
      const raw = JSON.parse(
        readFileSync(path.resolve(REPO_ROOT, 'tests/fixtures/mapping-profiles', file), 'utf8'),
      );
      const parsed = mappingProfileSchema.safeParse(raw);
      expect(parsed.success, `Fixture ${file} failed validation`).toBe(true);
    }
  });
});

describe('Mapping suggestion, schema refinements, and sample-wide consistency', () => {
  it('d) suggestMapping produces expected suggestions for format A, format B, and bank previews', async () => {
    const prevA = buildPreview(await readFile(path.join(REPO_ROOT, 'samples/gateway-transactions.csv')));
    const sugA = suggestMapping('gateway', prevA, ORG_DEFAULTS);
    expect(sugA.profile).not.toBeNull();
    expect(sugA.needsConfirmation).toEqual([]);
    expect(sugA.fieldConfidence.amount).toBe('high');
    expect(sugA.fieldConfidence['dates.occurredAt']).toBe('high');

    const prevB = buildPreview(await readFile(path.join(REPO_ROOT, 'samples/format-b/gateway-transactions.csv')));
    const sugB = suggestMapping('gateway', prevB, ORG_DEFAULTS);
    expect(sugB.profile).not.toBeNull();
    expect(sugB.profile?.amount.unit).toBe('minor_integer');
    expect(sugB.fieldConfidence.amount).toBe('low');
    expect(sugB.needsConfirmation).toContain('amount.unit');

    const prevBank = buildPreview(await readFile(path.join(REPO_ROOT, 'samples/bank-statement.csv')));
    const sugBank = suggestMapping('bank', prevBank, ORG_DEFAULTS);
    // Bank CSV has no currency column, so profile stays null until user confirms fixed currency
    expect(sugBank.needsConfirmation).toContain('currency');
    expect(sugBank.fieldConfidence.amount).toBe('high');
    expect(sugBank.fieldConfidence.direction).toBe('high');
    expect(sugBank.fieldConfidence['dates.valueDate']).toBe('high');
  });

  it('e) SAMPLE-WIDE CONSISTENCY: normalizes every row of all 3 committed samples against ground-truth.json', async () => {
    const gwACsv = parseCsvSync(
      await readFile(path.join(REPO_ROOT, 'samples/gateway-transactions.csv'), 'utf8'),
    ) as string[][];
    const gwBCsv = parseCsvSync(
      await readFile(path.join(REPO_ROOT, 'samples/format-b/gateway-transactions.csv'), 'utf8'),
    ) as string[][];
    const bankCsv = parseCsvSync(
      await readFile(path.join(REPO_ROOT, 'samples/bank-statement.csv'), 'utf8'),
    ) as string[][];
    const groundTruth = JSON.parse(
      await readFile(path.join(REPO_ROOT, 'samples/ground-truth.json'), 'utf8'),
    ) as Array<{
      caseId: string;
      scenario: string;
      gatewayRowIds: string[];
      bankRowIds: string[];
      expectedMinor: { expected: string; observed: string; diff: string } | null;
      expectedValidation: string | null;
    }>;

    const gtByGwId = new Map<string, (typeof groundTruth)[number]>();
    const gtByBankId = new Map<string, (typeof groundTruth)[number]>();
    for (const entry of groundTruth) {
      for (const id of entry.gatewayRowIds) gtByGwId.set(id, entry);
      for (const id of entry.bankRowIds) gtByBankId.set(id, entry);
    }

    const headersA = gwACsv[0]!;
    const headersB = gwBCsv[0]!;
    const headersBank = bankCsv[0]!;

    const normAByTxn = new Map<string, ReturnType<typeof normalizeRow>>();
    for (let i = 1; i < gwACsv.length; i++) {
      const row = gwACsv[i]!;
      const res = normalizeRow(CONFIRMED_FORMAT_A_PROFILE, headersA, row, i + 1, ORG_DEFAULTS);
      const txnId = row[0]!;
      normAByTxn.set(txnId, res);

      const gt = gtByGwId.get(txnId)!;
      expect(gt, `Missing GT for ${txnId}`).toBeDefined();
      if (gt.expectedValidation && gt.expectedValidation !== 'valid') {
        expect(res.normalized, `Expected rejection for ${txnId} (${gt.expectedValidation})`).toBeNull();
        const expectedCode = GENERATOR_REASON_TO_ISSUE_CODE[gt.expectedValidation];
        expect(
          res.issues.some((iss) => iss.code === expectedCode),
          `Expected ${expectedCode} for ${txnId}, got ${JSON.stringify(res.issues)}`,
        ).toBe(true);
      } else {
        expect(res.normalized, `Unexpected rejection for ${txnId}: ${JSON.stringify(res.issues)}`).not.toBeNull();
        expect(res.issues.filter((iss) => iss.severity === 'error')).toEqual([]);
      }
    }

    const normBByTxn = new Map<string, ReturnType<typeof normalizeRow>>();
    for (let i = 1; i < gwBCsv.length; i++) {
      const row = gwBCsv[i]!;
      const resB = normalizeRow(CONFIRMED_FORMAT_B_PROFILE, headersB, row, i + 1, ORG_DEFAULTS);
      const txnId = row[0]!;
      normBByTxn.set(txnId, resB);

      const resA = normAByTxn.get(txnId)!;
      if (resA.normalized === null) {
        expect(resB.normalized).toBeNull();
      } else {
        expect(resB.normalized).not.toBeNull();
        expect(resB.normalized!.amountMinor).toBe(resA.normalized.amountMinor);
        expect(resB.normalized!.grossMinor).toBe(resA.normalized.grossMinor);
        expect(resB.normalized!.feeMinor).toBe(resA.normalized.feeMinor);
        expect(resB.normalized!.taxMinor).toBe(resA.normalized.taxMinor);
        expect(resB.normalized!.netMinor).toBe(resA.normalized.netMinor);
        expect(resB.normalized!.kind).toBe(resA.normalized.kind);
        expect(resB.normalized!.direction).toBe(resA.normalized.direction);
        expect(resB.normalized!.reference).toBe(resA.normalized.reference);
        expect(resB.normalized!.occurredAt).toBe(resA.normalized.occurredAt);
        expect(resB.normalized!.valueDate).toBe(resA.normalized.valueDate);
      }
    }

    // Check fee_tax_single and batch_settlement sums
    for (const entry of groundTruth) {
      if (entry.scenario === 'fee_tax_single') {
        const n = normAByTxn.get(entry.gatewayRowIds[0]!)!.normalized!;
        expect(BigInt(n.netMinor!)).toBe(
          BigInt(n.grossMinor!) - BigInt(n.feeMinor!) - BigInt(n.taxMinor!),
        );
      }
      if (entry.scenario === 'batch_settlement') {
        let sumPayments = 0n;
        let settlementNet = 0n;
        for (const id of entry.gatewayRowIds) {
          const n = normAByTxn.get(id)!.normalized!;
          if (n.kind === 'settlement') {
            settlementNet = BigInt(n.netMinor!);
          } else {
            sumPayments += BigInt(n.netMinor!)
            expect(BigInt(n.netMinor!)).toBe(
              BigInt(n.grossMinor!) - BigInt(n.feeMinor!) - BigInt(n.taxMinor!),
            );
          }
        }
        expect(settlementNet).toBe(sumPayments);
      }
    }

    // Check every bank row normalizes cleanly and matches expected observed amount where present
    for (let i = 1; i < bankCsv.length; i++) {
      const row = bankCsv[i]!;
      const res = normalizeRow(CONFIRMED_BANK_PROFILE, headersBank, row, i + 1, ORG_DEFAULTS);
      expect(res.normalized, `Bank row ${i + 1} failed: ${JSON.stringify(res.issues)}`).not.toBeNull();
      const utr = row[1]!;
      const gt = gtByBankId.get(utr)!;
      expect(gt).toBeDefined();
      if (gt.expectedMinor && entryHasSingleBankRow(gt)) {
        expect(res.normalized!.amountMinor).toBe(gt.expectedMinor.observed);
      }
    }
  });

  it('g) validates schema refinements and stable canonical config hash', () => {
    expect(
      mappingProfileSchema.safeParse({
        ...CONFIRMED_BANK_PROFILE,
        direction: { source: 'fixed', value: 'credit' },
      }).success,
    ).toBe(false);

    expect(
      mappingProfileSchema.safeParse({
        ...CONFIRMED_FORMAT_A_PROFILE,
        amount: { ...CONFIRMED_FORMAT_A_PROFILE.amount, stripSymbols: ['1'] },
      }).success,
    ).toBe(false);

    // Key-order independent config hash
    const reordered: MappingProfile = {
      dates: CONFIRMED_BANK_PROFILE.dates,
      direction: CONFIRMED_BANK_PROFILE.direction,
      currency: CONFIRMED_BANK_PROFILE.currency,
      amount: CONFIRMED_BANK_PROFILE.amount,
      referenceOptions: CONFIRMED_BANK_PROFILE.referenceOptions,
      fields: CONFIRMED_BANK_PROFILE.fields,
      sourceKind: CONFIRMED_BANK_PROFILE.sourceKind,
      schemaVersion: CONFIRMED_BANK_PROFILE.schemaVersion,
    };
    expect(hashMappingConfig(CONFIRMED_BANK_PROFILE)).toBe(hashMappingConfig(reordered));
  });
});

function entryHasSingleBankRow(gt: { bankRowIds: string[]; scenario: string }): boolean {
  return gt.bankRowIds.length === 1 && gt.scenario !== 'ambiguous_pair';
}
