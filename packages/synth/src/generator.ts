import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { formatCsvRow } from './csv.js';
import { parseIsoDate } from './dates.js';
import {
  BANK_HEADERS,
  formatBankCsvRow,
  formatGatewayCsvRow,
  getGatewayHeaders,
} from './formatters.js';
import { createPrng } from './prng.js';
import {
  generateAmbiguousPair,
  generateAmountDateMatch,
  generateAmountMismatch,
  generateBatchSettlement,
  generateCandidateSuggestion,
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
  type ScenarioOutput,
} from './scenarios.js';
import {
  DEFAULT_RATES_BPS,
  SCENARIO_NAMES,
  type GenerateOptions,
  type GroundTruthEntry,
  type Manifest,
  type ScenarioName,
} from './types.js';

export const GENERATOR_VERSION = '0.2.0';

function emptyCounts(): Record<ScenarioName, number> {
  return {
    clean_exact_match: 0,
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
    candidate_suggestion: 0,
    malformed_rows: 0,
  };
}

function buildScenarioCounts(
  volume: number,
  rates: Record<ScenarioName, number>,
): {
  nonCleanPlan: Array<{
    scenario: Exclude<ScenarioName, 'clean_exact_match' | 'batch_settlement'>;
    targetCases: number;
  }>;
  batchPaymentTarget: number;
} {
  const sumRates = SCENARIO_NAMES.reduce((acc, name) => acc + rates[name], 0);
  const denom = Math.max(10000, sumRates);
  const enforceMinimums = volume >= 100;

  const nonCleanPlan: Array<{
    scenario: Exclude<ScenarioName, 'clean_exact_match' | 'batch_settlement'>;
    targetCases: number;
  }> = [];

  for (const name of SCENARIO_NAMES) {
    if (name === 'clean_exact_match' || name === 'batch_settlement') {
      continue;
    }
    const rawTarget = Math.floor((volume * rates[name]) / denom);
    let targetCases =
      name === 'duplicate_gateway' || name === 'ambiguous_pair'
        ? Math.floor(rawTarget / 2)
        : rawTarget;

    if (enforceMinimums) {
      const minCases = name === 'malformed_rows' ? 9 : 1;
      if (targetCases < minCases) {
        targetCases = minCases;
      }
    }

    if (targetCases > 0) {
      nonCleanPlan.push({ scenario: name, targetCases });
    }
  }

  let batchPaymentTarget = Math.floor((volume * rates.batch_settlement) / denom);
  if (enforceMinimums && batchPaymentTarget < 3) {
    batchPaymentTarget = 3;
  }
  return { nonCleanPlan, batchPaymentTarget };
}

function runSingleScenario(
  scenario: Exclude<ScenarioName, 'clean_exact_match' | 'batch_settlement'>,
  ctx: ScenarioContext,
  caseCounter: number,
  malformedIndex: number,
): ScenarioOutput {
  switch (scenario) {
    case 'amount_date_match':
      return generateAmountDateMatch(ctx, caseCounter);
    case 'fee_tax_single':
      return generateFeeTaxSingle(ctx, caseCounter);
    case 'fee_difference':
      return generateFeeDifference(ctx, caseCounter);
    case 'amount_mismatch':
      return generateAmountMismatch(ctx, caseCounter);
    case 'missing_in_bank':
      return generateMissingInBank(ctx, caseCounter);
    case 'pending_or_delayed':
      return generatePendingOrDelayed(ctx, caseCounter);
    case 'missing_in_gateway':
      return generateMissingInGateway(ctx, caseCounter);
    case 'duplicate_gateway':
      return generateDuplicateGateway(ctx, caseCounter);
    case 'ambiguous_pair':
      return generateAmbiguousPair(ctx, caseCounter);
    case 'refund_match':
      return generateRefundMatch(ctx, caseCounter);
    case 'refund_missing':
      return generateRefundMissing(ctx, caseCounter);
    case 'candidate_suggestion':
      return generateCandidateSuggestion(ctx, caseCounter, malformedIndex);
    case 'malformed_rows':
      return generateMalformedRows(ctx, caseCounter, malformedIndex);
  }
}

async function writeChunk(
  stream: NodeJS.WritableStream,
  hash: ReturnType<typeof createHash>,
  chunk: string,
): Promise<void> {
  hash.update(chunk, 'utf8');
  if (!stream.write(chunk, 'utf8')) {
    await once(stream, 'drain');
  }
}

async function closeStream(stream: ReturnType<typeof createWriteStream>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    stream.on('error', reject);
    stream.end(() => resolve());
  });
}

async function iterateScenarioOutputs(
  options: GenerateOptions,
  onOutput: (output: ScenarioOutput, scenario: ScenarioName) => Promise<void>,
): Promise<{
  rates: Record<ScenarioName, number>;
  realisedCounts: Record<ScenarioName, number>;
  batchSettlementPayments: number;
}> {
  const rates: Record<ScenarioName, number> = {
    ...DEFAULT_RATES_BPS,
    ...(options.ratesOverride ?? {}),
  };
  const asOfDay = parseIsoDate(options.asOf);
  const rng = createPrng(options.seed);
  let txnSeq = 0;
  let utrSeq = 0;

  const ctx: ScenarioContext = {
    rng,
    asOfEpochDay: asOfDay.epochDay,
    usedUniqueAmounts: new Set<bigint>(),
    nextTxnId: () => {
      txnSeq += 1;
      return `TXN-${String(txnSeq).padStart(7, '0')}-${rng.nextAlphaNum(4)}`;
    },
    nextUtr: () => {
      utrSeq += 1;
      return `UTR${String(utrSeq).padStart(7, '0')}${rng.nextAlphaNum(4)}`;
    },
  };

  const realisedCounts = emptyCounts();
  const { nonCleanPlan, batchPaymentTarget } = buildScenarioCounts(options.volume, rates);

  let caseCounter = 0;
  let paymentCount = 0;
  let batchSettlementPayments = 0;
  let malformedIndex = 0;

  // 1. Batch settlements
  let batchPaymentsRemaining = batchPaymentTarget;
  while (batchPaymentsRemaining >= 3) {
    const maxMembers = Math.min(12, batchPaymentsRemaining);
    const memberCount = maxMembers <= 3 ? maxMembers : rng.nextInt(3, maxMembers);
    caseCounter += 1;
    const out = generateBatchSettlement(ctx, caseCounter, memberCount);
    for (const bk of out.bankRows) {
      ctx.usedUniqueAmounts.add(bk.amountMinor);
    }
    realisedCounts.batch_settlement += 1;
    batchSettlementPayments += out.paymentCount;
    paymentCount += out.paymentCount;
    batchPaymentsRemaining -= out.paymentCount;
    await onOutput(out, 'batch_settlement');
  }

  // 2. All other non-clean scenarios (run amount_date_match after fee/batch scenarios
  // so its unique-amount check sees every fee-adjusted net amount)
  const orderedNonClean = [
    ...nonCleanPlan.filter((item) => item.scenario !== 'amount_date_match'),
    ...nonCleanPlan.filter((item) => item.scenario === 'amount_date_match'),
  ];

  for (const item of orderedNonClean) {
    for (let i = 0; i < item.targetCases; i++) {
      caseCounter += 1;
      const out = runSingleScenario(
        item.scenario,
        ctx,
        caseCounter,
        item.scenario === 'malformed_rows' ? malformedIndex++ : i,
      );
      if (item.scenario !== 'amount_date_match') {
        for (const bk of out.bankRows) {
          ctx.usedUniqueAmounts.add(bk.amountMinor);
        }
      }
      realisedCounts[item.scenario] += 1;
      paymentCount += out.paymentCount;
      await onOutput(out, item.scenario);
    }
  }

  // 3. Fill remaining payment volume with clean_exact_match
  const cleanTarget = Math.max(0, options.volume - paymentCount);
  for (let i = 0; i < cleanTarget; i++) {
    caseCounter += 1;
    const out = generateCleanExactMatch(ctx, caseCounter);
    realisedCounts.clean_exact_match += 1;
    paymentCount += out.paymentCount;
    await onOutput(out, 'clean_exact_match');
  }

  return { rates, realisedCounts, batchSettlementPayments };
}

/**
 * Generates gateway-transactions.csv, bank-statement.csv, ground-truth.json,
 * and manifest.json directly to disk using bounded-memory streaming writes.
 */
export async function generateDatasetToDir(options: GenerateOptions): Promise<Manifest> {
  await mkdir(options.outDir, { recursive: true });
  const asOfDay = parseIsoDate(options.asOf);

  const gatewayPath = path.join(options.outDir, 'gateway-transactions.csv');
  const bankPath = path.join(options.outDir, 'bank-statement.csv');
  const groundTruthPath = path.join(options.outDir, 'ground-truth.json');
  const manifestPath = path.join(options.outDir, 'manifest.json');

  const gatewayStream = createWriteStream(gatewayPath, { encoding: 'utf8' });
  const bankStream = createWriteStream(bankPath, { encoding: 'utf8' });
  const gtStream = createWriteStream(groundTruthPath, { encoding: 'utf8' });

  const gatewayHash = createHash('sha256');
  const bankHash = createHash('sha256');
  const gtHash = createHash('sha256');

  let gatewayRowCount = 0;
  let bankRowCount = 0;
  let gtRowCount = 0;

  await writeChunk(
    gatewayStream,
    gatewayHash,
    formatCsvRow(getGatewayHeaders(options.gatewayFormat)),
  );
  await writeChunk(bankStream, bankHash, formatCsvRow(BANK_HEADERS));
  await writeChunk(gtStream, gtHash, '[\n');

  const { rates, realisedCounts, batchSettlementPayments } = await iterateScenarioOutputs(
    options,
    async (out) => {
      for (const gw of out.gatewayRows) {
        await writeChunk(
          gatewayStream,
          gatewayHash,
          formatGatewayCsvRow(gw, options.gatewayFormat, asOfDay.epochDay, asOfDay),
        );
        gatewayRowCount += 1;
      }

      for (const bk of out.bankRows) {
        await writeChunk(
          bankStream,
          bankHash,
          formatBankCsvRow(bk, asOfDay.epochDay, asOfDay),
        );
        bankRowCount += 1;
      }

      for (const gt of out.groundTruth) {
        const prefix = gtRowCount === 0 ? '  ' : ',\n  ';
        await writeChunk(gtStream, gtHash, `${prefix}${JSON.stringify(gt)}`);
        gtRowCount += 1;
      }
    });

  await writeChunk(gtStream, gtHash, gtRowCount > 0 ? '\n]\n' : ']\n');

  await Promise.all([
    closeStream(gatewayStream),
    closeStream(bankStream),
    closeStream(gtStream),
  ]);

  const manifest: Manifest = {
    generatorVersion: GENERATOR_VERSION,
    seed: options.seed,
    volume: options.volume,
    gatewayFormat: options.gatewayFormat,
    asOf: options.asOf,
    currency: 'INR',
    ratesBps: rates,
    realisedCounts,
    batchSettlement: {
      batches: realisedCounts.batch_settlement,
      payments: batchSettlementPayments,
    },
    rowCounts: {
      gateway: gatewayRowCount,
      bank: bankRowCount,
      groundTruth: gtRowCount,
    },
    sha256: {
      gatewayCsv: gatewayHash.digest('hex'),
      bankCsv: bankHash.digest('hex'),
      groundTruthJson: gtHash.digest('hex'),
    },
  };

  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return manifest;
}

/**
 * Generates the dataset into memory (intended for unit/golden tests).
 */
export async function generateDatasetInMemory(options: Omit<GenerateOptions, 'outDir'>): Promise<{
  gatewayCsv: string;
  bankCsv: string;
  groundTruth: GroundTruthEntry[];
  manifest: Manifest;
}> {
  const asOfDay = parseIsoDate(options.asOf);
  const gatewayChunks: string[] = [formatCsvRow(getGatewayHeaders(options.gatewayFormat))];
  const bankChunks: string[] = [formatCsvRow(BANK_HEADERS)];
  const groundTruth: GroundTruthEntry[] = [];

  const { rates, realisedCounts, batchSettlementPayments } = await iterateScenarioOutputs(
    { ...options, outDir: '.' },
    async (out) => {
      for (const gw of out.gatewayRows) {
        gatewayChunks.push(
          formatGatewayCsvRow(gw, options.gatewayFormat, asOfDay.epochDay, asOfDay),
        );
      }
      for (const bk of out.bankRows) {
        bankChunks.push(formatBankCsvRow(bk, asOfDay.epochDay, asOfDay));
      }
      for (const gt of out.groundTruth) {
        groundTruth.push(gt);
      }
    },
  );

  const gatewayCsv = gatewayChunks.join('');
  const bankCsv = bankChunks.join('');
  const groundTruthJson =
    groundTruth.length > 0
      ? `[\n${groundTruth.map((gt) => `  ${JSON.stringify(gt)}`).join(',\n')}\n]\n`
      : '[]\n';

  const manifest: Manifest = {
    generatorVersion: GENERATOR_VERSION,
    seed: options.seed,
    volume: options.volume,
    gatewayFormat: options.gatewayFormat,
    asOf: options.asOf,
    currency: 'INR',
    ratesBps: rates,
    realisedCounts,
    batchSettlement: {
      batches: realisedCounts.batch_settlement,
      payments: batchSettlementPayments,
    },
    rowCounts: {
      gateway: gatewayChunks.length - 1,
      bank: bankChunks.length - 1,
      groundTruth: groundTruth.length,
    },
    sha256: {
      gatewayCsv: createHash('sha256').update(gatewayCsv, 'utf8').digest('hex'),
      bankCsv: createHash('sha256').update(bankCsv, 'utf8').digest('hex'),
      groundTruthJson: createHash('sha256').update(groundTruthJson, 'utf8').digest('hex'),
    },
  };

  return { gatewayCsv, bankCsv, groundTruth, manifest };
}
