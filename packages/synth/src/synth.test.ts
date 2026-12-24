import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parse } from 'csv-parse/sync';
import { afterEach, describe, expect, it } from 'vitest';
import { formatCsvRow } from './csv.js';
import { parseIsoDate } from './dates.js';
import { generateDatasetInMemory, generateDatasetToDir } from './generator.js';
import {
  computeFeeAndTax,
  decimalStringToMinor,
  minorToDecimalString,
  minorToIndianDecimalString,
  minorToInternationalDecimalString,
  roundHalfUpBps,
} from './money.js';
import { createPrng } from './prng.js';
import {
  generateAmbiguousPair,
  generateAmountDateMatch,
  generateAmountMismatch,
  generateBatchSettlement,
  generateCleanExactMatch,
  generateDuplicateGateway,
  generateFeeDifference,
  generateFeeTaxSingle,
  generateMalformedRows,
  generateMissingInBank,
  generateMissingInGateway,
  generatePendingOrDelayed,
  generateRefundMatch,
  generateRefundMissing,
  type ScenarioContext,
} from './scenarios.js';
import { verifyDatasetDir } from './verifier.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');

function makeTestContext(seed = 42): ScenarioContext {
  const rng = createPrng(seed);
  let t = 0;
  let u = 0;
  return {
    rng,
    asOfEpochDay: parseIsoDate('2026-03-31').epochDay,
    usedUniqueAmounts: new Set<bigint>(),
    nextTxnId: () => `TXN-${++t}`,
    nextUtr: () => `UTR${++u}`,
  };
}

describe('@reconly/synth', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('PRNG is deterministic for a given seed and diverges across seeds', () => {
    const a = createPrng(42);
    const b = createPrng(42);
    const c = createPrng(43);

    const seqA = Array.from({ length: 20 }, () => a.nextInt(1, 10000));
    const seqB = Array.from({ length: 20 }, () => b.nextInt(1, 10000));
    const seqC = Array.from({ length: 20 }, () => c.nextInt(1, 10000));

    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
    for (const n of seqA) {
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(10000);
    }
  });

  it('minorToDecimalString formats zero, small, large, negative, and thousands without floats', () => {
    expect(minorToDecimalString(0n, 2)).toBe('0.00');
    expect(minorToDecimalString(5n, 2)).toBe('0.05');
    expect(minorToDecimalString(99n, 2)).toBe('0.99');
    expect(minorToDecimalString(123456n, 2)).toBe('1234.56');
    expect(minorToDecimalString(-125n, 2)).toBe('-1.25');
    expect(minorToDecimalString(9999999999999n, 2)).toBe('99999999999.99');

    expect(minorToIndianDecimalString(10000050n)).toBe('1,00,000.50');
    expect(minorToInternationalDecimalString(10000050n)).toBe('100,000.50');
    expect(decimalStringToMinor('1,00,000.50', 2)).toBe(10000050n);

    // Round half up: 10050 * 200 / 10000 = 201.00; 25 * 2000 / 10000 = 5.00; 5 * 1000 / 10000 = 0.5 -> 1
    expect(roundHalfUpBps(5n, 1000n)).toBe(1n);
    expect(roundHalfUpBps(4n, 1000n)).toBe(0n);

    const { feeMinor, taxMinor, netMinor } = computeFeeAndTax(100000n, 200n);
    expect(feeMinor + taxMinor + netMinor).toBe(100000n);
  });

  it('RFC 4180 CSV writer round-trips quotes, commas, newlines, embedded quotes, and non-ASCII', () => {
    const rows = [
      ['col1', 'col2', 'col3'],
      ['plain', 'with,comma', 'with "quotes"'],
      ['line1\nline2', 'Café & ₹500', '=HYPERLINK("http://x","y")'],
    ];
    const csv = rows.map(formatCsvRow).join('');
    const parsed = parse(csv, { bom: false }) as string[][];
    expect(parsed).toEqual(rows);
  });

  it('verifies each scenario generator satisfies its own invariants', () => {
    const ctx = makeTestContext(101);

    const s1 = generateCleanExactMatch(ctx, 1);
    expect(s1.groundTruth[0]!.expectedOutcome).toBe('MATCHED');
    expect(s1.groundTruth[0]!.expectedStage).toBe(1);
    expect(s1.gatewayRows[0]!.reference).toBe(s1.bankRows[0]!.reference);

    const s2 = generateAmountDateMatch(ctx, 2);
    expect(s2.groundTruth[0]!.expectedStage).toBe(2);
    expect(s2.bankRows[0]!.reference).toBe('');

    const s3 = generateFeeTaxSingle(ctx, 3);
    expect(s3.groundTruth[0]!.expectedStage).toBe(3);
    expect(BigInt(s3.gatewayRows[0]!.netMinor)).toBe(s3.bankRows[0]!.amountMinor);

    const s4 = generateBatchSettlement(ctx, 4, 5);
    expect(s4.gatewayRows).toHaveLength(6); // 5 payments + 1 settlement
    const settlement = s4.gatewayRows[5]!;
    expect(settlement.kind).toBe('settlement');
    expect(BigInt(settlement.netMinor)).toBe(s4.bankRows[0]!.amountMinor);

    const s5 = generateFeeDifference(ctx, 5);
    expect(s5.groundTruth[0]!.expectedOutcome).toBe('FEE_OR_TAX_DIFFERENCE');

    const s6 = generateAmountMismatch(ctx, 6);
    expect(s6.groundTruth[0]!.expectedOutcome).toBe('AMOUNT_MISMATCH');

    const s7 = generateMissingInBank(ctx, 7);
    expect(s7.groundTruth[0]!.expectedOutcome).toBe('MISSING_IN_BANK');
    expect(s7.groundTruth[0]!.ageDays!).toBeGreaterThan(7);

    const s8 = generatePendingOrDelayed(ctx, 8);
    expect(s8.groundTruth[0]!.expectedOutcome).toBe('PENDING_OR_DELAYED');
    expect(s8.groundTruth[0]!.ageDays!).toBeLessThanOrEqual(7);

    const s9 = generateMissingInGateway(ctx, 9);
    expect(s9.groundTruth[0]!.expectedOutcome).toBe('MISSING_IN_GATEWAY');

    const s10 = generateDuplicateGateway(ctx, 10);
    expect(s10.groundTruth[0]!.expectedOutcome).toBe('DUPLICATE');
    expect(s10.gatewayRows[0]!.txnId).not.toBe(s10.gatewayRows[1]!.txnId);
    expect(s10.gatewayRows[0]!.reference).toBe(s10.gatewayRows[1]!.reference);

    const s11 = generateAmbiguousPair(ctx, 11);
    expect(s11.groundTruth[0]!.expectedOutcome).toBe('AMBIGUOUS');
    expect(s11.gatewayRows).toHaveLength(2);
    expect(s11.bankRows).toHaveLength(2);

    const s12 = generateRefundMatch(ctx, 12);
    expect(s12.gatewayRows[0]!.kind).toBe('refund');
    expect(s12.bankRows[0]!.direction).toBe('debit');

    const s13 = generateRefundMissing(ctx, 13);
    expect(['MISSING_IN_BANK', 'PENDING_OR_DELAYED']).toContain(
      s13.groundTruth[0]!.expectedOutcome,
    );

    const invalid = generateMalformedRows(ctx, 0);
    expect(invalid.groundTruth[0]!.expectedValidation).not.toBe('valid');
    const formulaValid = generateMalformedRows(ctx, 5);
    expect(formulaValid.groundTruth[0]!.expectedValidation).toBe('valid');
  });

  it('produces byte-identical output on repeated in-memory runs and matches golden hashes', async () => {
    const first = await generateDatasetInMemory({
      seed: 42,
      volume: 300,
      gatewayFormat: 'a',
      asOf: '2026-03-31',
    });
    const second = await generateDatasetInMemory({
      seed: 42,
      volume: 300,
      gatewayFormat: 'a',
      asOf: '2026-03-31',
    });

    expect(first.gatewayCsv).toBe(second.gatewayCsv);
    expect(first.bankCsv).toBe(second.bankCsv);
    expect(first.manifest).toEqual(second.manifest);

    // Golden sha256 hashes for seed=42, volume=300, gatewayFormat=a, asOf=2026-03-31
    expect(first.manifest.sha256).toEqual({
      gatewayCsv: '077e5067855adbd56065bac3466814f5133de3922f17bd84cccf40ad85de03ce',
      bankCsv: '20b06dca146844d4efec54762fb21a000d53535d6301ca86de785eaf889dc7ea',
      groundTruthJson: '268c85172f9ce35726e9fe73e5d427d615770a6fc06b4438fd858b4f0b94d5c6',
    });
  });

  it('format b produces identical ground truth with integer paise and DD-MM-YYYY HH:mm dates', async () => {
    const formatA = await generateDatasetInMemory({
      seed: 42,
      volume: 300,
      gatewayFormat: 'a',
      asOf: '2026-03-31',
    });
    const formatB = await generateDatasetInMemory({
      seed: 42,
      volume: 300,
      gatewayFormat: 'b',
      asOf: '2026-03-31',
    });

    expect(formatB.groundTruth).toEqual(formatA.groundTruth);
    expect(formatB.manifest.sha256.groundTruthJson).toBe(formatA.manifest.sha256.groundTruthJson);
    expect(formatB.gatewayCsv.startsWith('Transaction Id,Type,Payment Ref,Settlement Batch,Amount,Fee,GST,Net,Currency Code,Created,Notes\n')).toBe(true);
  });

  it('verifier passes on a fresh dataset and fails on a corrupted copy', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'reconly-synth-'));
    tempDirs.push(tmpDir);

    await generateDatasetToDir({
      seed: 42,
      volume: 100,
      gatewayFormat: 'a',
      asOf: '2026-03-31',
      outDir: tmpDir,
    });

    const okResult = await verifyDatasetDir(tmpDir);
    expect(okResult.ok).toBe(true);
    expect(okResult.errors).toEqual([]);

    const corruptedDir = await mkdtemp(path.join(os.tmpdir(), 'reconly-synth-corrupt-'));
    tempDirs.push(corruptedDir);
    await cp(tmpDir, corruptedDir, { recursive: true });

    const bankPath = path.join(corruptedDir, 'bank-statement.csv');
    const bankContent = await readFile(bankPath, 'utf8');
    const lines = bankContent.trimEnd().split('\n');
    lines.pop(); // Delete last bank row
    await writeFile(bankPath, `${lines.join('\n')}\n`, 'utf8');

    const failResult = await verifyDatasetDir(corruptedDir);
    expect(failResult.ok).toBe(false);
    expect(failResult.errors.length).toBeGreaterThan(0);
  });

  it('supports overriding scenario rates', async () => {
    const res = await generateDatasetInMemory({
      seed: 7,
      volume: 50,
      gatewayFormat: 'a',
      asOf: '2026-03-31',
      ratesOverride: {
        clean_exact_match: 10000,
        amount_date_match: 0,
        fee_tax_single: 0,
        batch_settlement: 0,
        fee_difference: 0,
        amount_mismatch: 0,
        missing_in_bank: 0,
        pending_or_delayed: 0,
        missing_in_gateway: 0,
        duplicate_gateway: 0,
        ambiguous_pair: 0,
        refund_match: 0,
        refund_missing: 0,
        malformed_rows: 0,
      },
    });

    expect(res.manifest.realisedCounts.clean_exact_match).toBe(50);
    expect(res.manifest.rowCounts.gateway).toBe(50);
  });

  it('rejects invalid CLI flags and paths outside repo root', async () => {
    await expect(
      execFileAsync(
        'npx',
        ['tsx', 'packages/synth/src/cli-generate.ts', '--as-of', '2026-99-99'],
        { cwd: REPO_ROOT },
      ),
    ).rejects.toThrow();

    await expect(
      execFileAsync(
        'npx',
        ['tsx', 'packages/synth/src/cli-generate.ts', '--out', '../outside'],
        { cwd: REPO_ROOT },
      ),
    ).rejects.toThrow();
  }, 15_000);
});
