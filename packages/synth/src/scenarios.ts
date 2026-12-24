import { computeFeeAndTax, pickSkewedAmountMinor } from './money.js';
import type { Prng } from './prng.js';
import type {
  CanonicalBankRow,
  CanonicalGatewayRow,
  GroundTruthEntry,
  ScenarioName,
} from './types.js';

export interface ScenarioContext {
  rng: Prng;
  asOfEpochDay: number;
  usedUniqueAmounts: Set<bigint>;
  nextTxnId: () => string;
  nextUtr: () => string;
}

export interface ScenarioOutput {
  gatewayRows: CanonicalGatewayRow[];
  bankRows: CanonicalBankRow[];
  groundTruth: GroundTruthEntry[];
  /** Number of gateway payment rows produced by this scenario call. */
  paymentCount: number;
}

const DESCRIPTIONS = [
  'Invoice settlement',
  'Subscription renewal, monthly',
  'Merchant order "Express"',
  'Wallet top-up — Café & Co',
  'Order payment (₹ INR)',
  'Marketplace payout, batch',
] as const;

const FORMULA_PAYLOADS = [
  '=HYPERLINK("http://example.test","receipt")',
  '+1+1',
  '-2+3',
  '@SUM(1)',
] as const;

function pickDescription(rng: Prng): string {
  return rng.pick(DESCRIPTIONS);
}

function pickBankNumberStyle(
  rng: Prng,
  amountMinor: bigint,
): CanonicalBankRow['numberStyle'] {
  if (amountMinor < 100_000n) {
    return 'plain';
  }
  const r = rng.nextInt(1, 10);
  if (r <= 2) return 'indian';
  if (r <= 4) return 'international';
  return 'plain';
}

interface AmountBand {
  min: bigint;
  max: bigint;
}

const STAGE5_BANDS: AmountBand[] = (() => {
  const bands: AmountBand[] = [];
  let min = 5_000n; // ₹50.00
  for (let i = 0; i < 22; i++) {
    const max = (min * 120n) / 100n;
    bands.push({ min, max });
    min = (max * 126n) / 100n + 10n;
  }
  return bands;
})();

const STAGE5_GATEWAY_BANDS = STAGE5_BANDS.filter((_, idx) => idx % 2 === 0);
const STAGE5_BANK_BANDS = STAGE5_BANDS.filter((_, idx) => idx % 2 === 1);
const STAGE4_BANDS: AmountBand[] = (() => {
  const bands: AmountBand[] = [];
  let min = (STAGE5_BANDS[STAGE5_BANDS.length - 1]!.max * 135n) / 100n + 100n;
  for (let i = 0; i < 40; i++) {
    const max = min + min / 50n; // 2% width
    bands.push({ min, max });
    min = (min * 135n) / 100n;
  }
  return bands;
})();

function pickBandAmount(rng: Prng, band: AmountBand): bigint {
  const span = band.max - band.min;
  if (span <= 1_000_000_000n) {
    return band.min + BigInt(rng.nextInt(0, Number(span)));
  }
  const scaled = (span * BigInt(rng.nextInt(0, 1_000_000))) / 1_000_000n;
  return band.min + scaled;
}

function pickStage5GatewayAmount(rng: Prng): bigint {
  const band = STAGE5_GATEWAY_BANDS[rng.nextInt(0, STAGE5_GATEWAY_BANDS.length - 1)]!;
  return pickBandAmount(rng, band);
}

function pickStage5BankAmount(rng: Prng): bigint {
  const band = STAGE5_BANK_BANDS[rng.nextInt(0, STAGE5_BANK_BANDS.length - 1)]!;
  return pickBandAmount(rng, band);
}

function pickUniqueAmountMinor(ctx: ScenarioContext): bigint {
  // Use paise 11..49 or 51..99 so amount_date_match never collides with
  // 00/50-paise amounts used by other scenarios.
  for (let attempt = 0; attempt < 500; attempt++) {
    const rupees = ctx.rng.nextInt(50, 50000);
    const paise = ctx.rng.nextInt(11, 99);
    if (paise === 50) continue;
    const candidate = BigInt(rupees) * 100n + BigInt(paise);
    if (!ctx.usedUniqueAmounts.has(candidate)) {
      ctx.usedUniqueAmounts.add(candidate);
      return candidate;
    }
  }
  // Deterministic fallback above ₹50,000 if dense
  let fallback = 5_000_011n + BigInt(ctx.usedUniqueAmounts.size) * 100n;
  while (ctx.usedUniqueAmounts.has(fallback)) {
    fallback += 100n;
  }
  ctx.usedUniqueAmounts.add(fallback);
  return fallback;
}

function makeCaseId(scenario: ScenarioName, caseCounter: number): string {
  return `${scenario}-${String(caseCounter).padStart(6, '0')}`;
}

export function generateCleanExactMatch(
  ctx: ScenarioContext,
  caseCounter: number,
): ScenarioOutput {
  const gross = pickSkewedAmountMinor(ctx.rng);
  const txnId = ctx.nextTxnId();
  const utr = ctx.nextUtr();
  const reference = `PAY-${String(caseCounter).padStart(6, '0')}-${ctx.rng.nextAlphaNum(4)}`;
  const orderRef = `REF-${ctx.rng.nextAlphaNum(6)}`;
  const dayOffset = ctx.rng.nextInt(2, 25);
  const settleDelay = ctx.rng.nextInt(0, 2);
  const minute = ctx.rng.nextInt(480, 1200);

  return {
    paymentCount: 1,
    gatewayRows: [
      {
        txnId,
        kind: 'payment',
        status: 'captured',
        reference,
        orderRef,
        settlementId: '',
        currency: 'INR',
        grossMinor: gross.toString(),
        feeMinor: '0',
        taxMinor: '0',
        netMinor: gross.toString(),
        createdAtEpochDay: ctx.asOfEpochDay - dayOffset,
        createdAtMinuteOfDay: minute,
        description: pickDescription(ctx.rng),
      },
    ],
    bankRows: [
      {
        valueDateEpochDay: ctx.asOfEpochDay - dayOffset + settleDelay,
        utr,
        reference,
        narration: `NEFT/${reference}/${orderRef}`,
        direction: 'credit',
        amountMinor: gross,
        numberStyle: pickBankNumberStyle(ctx.rng, gross),
      },
    ],
    groundTruth: [
      {
        caseId: makeCaseId('clean_exact_match', caseCounter),
        scenario: 'clean_exact_match',
        expectedOutcome: 'MATCHED',
        expectedStage: 1,
        gatewayRowIds: [txnId],
        bankRowIds: [utr],
        expectedMinor: {
          expected: gross.toString(),
          observed: gross.toString(),
          diff: '0',
        },
        ageDays: null,
        expectedValidation: 'valid',
        notes: 'Exact reference and amount match within settlement window',
      },
    ],
  };
}

export function generateAmountDateMatch(
  ctx: ScenarioContext,
  caseCounter: number,
): ScenarioOutput {
  const gross = pickUniqueAmountMinor(ctx);
  const txnId = ctx.nextTxnId();
  const utr = ctx.nextUtr();
  const reference = `PAY-${String(caseCounter).padStart(6, '0')}-${ctx.rng.nextAlphaNum(4)}`;
  const orderRef = `REF-${ctx.rng.nextAlphaNum(6)}`;
  const dayOffset = ctx.rng.nextInt(3, 25);
  const settleDelay = ctx.rng.nextInt(0, 3);
  const minute = ctx.rng.nextInt(480, 1200);

  return {
    paymentCount: 1,
    gatewayRows: [
      {
        txnId,
        kind: 'payment',
        status: 'captured',
        reference,
        orderRef,
        settlementId: '',
        currency: 'INR',
        grossMinor: gross.toString(),
        feeMinor: '0',
        taxMinor: '0',
        netMinor: gross.toString(),
        createdAtEpochDay: ctx.asOfEpochDay - dayOffset,
        createdAtMinuteOfDay: minute,
        description: pickDescription(ctx.rng),
      },
    ],
    bankRows: [
      {
        valueDateEpochDay: ctx.asOfEpochDay - dayOffset + settleDelay,
        utr,
        reference: '',
        narration: `IMPS CREDIT ${orderRef}`,
        direction: 'credit',
        amountMinor: gross,
        numberStyle: pickBankNumberStyle(ctx.rng, gross),
      },
    ],
    groundTruth: [
      {
        caseId: makeCaseId('amount_date_match', caseCounter),
        scenario: 'amount_date_match',
        expectedOutcome: 'MATCHED',
        expectedStage: 2,
        gatewayRowIds: [txnId],
        bankRowIds: [utr],
        expectedMinor: {
          expected: gross.toString(),
          observed: gross.toString(),
          diff: '0',
        },
        ageDays: null,
        expectedValidation: 'valid',
        notes: 'Unique amount and date window match with blank bank reference',
      },
    ],
  };
}

export function generateFeeTaxSingle(
  ctx: ScenarioContext,
  caseCounter: number,
): ScenarioOutput {
  const gross = pickSkewedAmountMinor(ctx.rng);
  const feeBps = BigInt(ctx.rng.nextInt(180, 220));
  const { feeMinor, taxMinor, netMinor } = computeFeeAndTax(gross, feeBps);
  const txnId = ctx.nextTxnId();
  const utr = ctx.nextUtr();
  const settlementId = `SET-${String(caseCounter).padStart(6, '0')}-${ctx.rng.nextAlphaNum(4)}`;
  const reference = `PAY-${String(caseCounter).padStart(6, '0')}-${ctx.rng.nextAlphaNum(4)}`;
  const orderRef = `REF-${ctx.rng.nextAlphaNum(6)}`;
  const dayOffset = ctx.rng.nextInt(2, 25);
  const settleDelay = ctx.rng.nextInt(1, 2);
  const minute = ctx.rng.nextInt(480, 1200);

  return {
    paymentCount: 1,
    gatewayRows: [
      {
        txnId,
        kind: 'payment',
        status: 'captured',
        reference,
        orderRef,
        settlementId,
        currency: 'INR',
        grossMinor: gross.toString(),
        feeMinor: feeMinor.toString(),
        taxMinor: taxMinor.toString(),
        netMinor: netMinor.toString(),
        createdAtEpochDay: ctx.asOfEpochDay - dayOffset,
        createdAtMinuteOfDay: minute,
        description: pickDescription(ctx.rng),
      },
    ],
    bankRows: [
      {
        valueDateEpochDay: ctx.asOfEpochDay - dayOffset + settleDelay,
        utr,
        reference: '',
        narration: `PG SETTLEMENT ${settlementId}`,
        direction: 'credit',
        amountMinor: netMinor,
        numberStyle: pickBankNumberStyle(ctx.rng, netMinor),
      },
    ],
    groundTruth: [
      {
        caseId: makeCaseId('fee_tax_single', caseCounter),
        scenario: 'fee_tax_single',
        expectedOutcome: 'MATCHED',
        expectedStage: 3,
        gatewayRowIds: [txnId],
        bankRowIds: [utr],
        expectedMinor: {
          expected: netMinor.toString(),
          observed: netMinor.toString(),
          diff: '0',
        },
        ageDays: null,
        expectedValidation: 'valid',
        notes: 'Single payment net = gross - fee - tax matches bank credit',
      },
    ],
  };
}

export function generateBatchSettlement(
  ctx: ScenarioContext,
  caseCounter: number,
  memberCount: number,
): ScenarioOutput {
  const settlementId = `SET-${String(caseCounter).padStart(6, '0')}-${ctx.rng.nextAlphaNum(4)}`;
  const dayOffset = ctx.rng.nextInt(3, 25);
  const settleDay = ctx.asOfEpochDay - dayOffset + 1;
  const gatewayRows: CanonicalGatewayRow[] = [];
  const gatewayRowIds: string[] = [];

  let sumNet = 0n;
  let sumFee = 0n;
  let sumTax = 0n;
  let sumGross = 0n;

  for (let i = 0; i < memberCount; i++) {
    const gross = pickSkewedAmountMinor(ctx.rng);
    const feeBps = BigInt(ctx.rng.nextInt(180, 220));
    const { feeMinor, taxMinor, netMinor } = computeFeeAndTax(gross, feeBps);
    const txnId = ctx.nextTxnId();
    const reference = `PAY-${String(caseCounter).padStart(6, '0')}-${String(i + 1).padStart(2, '0')}-${ctx.rng.nextAlphaNum(3)}`;
    const orderRef = `REF-${ctx.rng.nextAlphaNum(6)}`;
    const minute = ctx.rng.nextInt(480, 1200);

    sumGross += gross;
    sumFee += feeMinor;
    sumTax += taxMinor;
    sumNet += netMinor;

    gatewayRowIds.push(txnId);
    gatewayRows.push({
      txnId,
      kind: 'payment',
      status: 'captured',
      reference,
      orderRef,
      settlementId,
      currency: 'INR',
      grossMinor: gross.toString(),
      feeMinor: feeMinor.toString(),
      taxMinor: taxMinor.toString(),
      netMinor: netMinor.toString(),
      createdAtEpochDay: ctx.asOfEpochDay - dayOffset,
      createdAtMinuteOfDay: minute,
      description: pickDescription(ctx.rng),
    });
  }

  const settlementTxnId = ctx.nextTxnId();
  gatewayRowIds.push(settlementTxnId);
  gatewayRows.push({
    txnId: settlementTxnId,
    kind: 'settlement',
    status: 'settled',
    reference: settlementId,
    orderRef: '',
    settlementId,
    currency: 'INR',
    grossMinor: sumGross.toString(),
    feeMinor: sumFee.toString(),
    taxMinor: sumTax.toString(),
    netMinor: sumNet.toString(),
    createdAtEpochDay: settleDay,
    createdAtMinuteOfDay: 1080,
    description: `Batch settlement ${settlementId}`,
  });

  const utr = ctx.nextUtr();
  return {
    paymentCount: memberCount,
    gatewayRows,
    bankRows: [
      {
        valueDateEpochDay: settleDay,
        utr,
        reference: settlementId,
        narration: `NEFT BATCH ${settlementId}`,
        direction: 'credit',
        amountMinor: sumNet,
        numberStyle: pickBankNumberStyle(ctx.rng, sumNet),
      },
    ],
    groundTruth: [
      {
        caseId: makeCaseId('batch_settlement', caseCounter),
        scenario: 'batch_settlement',
        expectedOutcome: 'MATCHED',
        expectedStage: 3,
        gatewayRowIds,
        bankRowIds: [utr],
        expectedMinor: {
          expected: sumNet.toString(),
          observed: sumNet.toString(),
          diff: '0',
        },
        ageDays: null,
        expectedValidation: 'valid',
        notes: `${memberCount} payments grouped under ${settlementId} settled in one bank credit`,
      },
    ],
  };
}

export function generateFeeDifference(
  ctx: ScenarioContext,
  caseCounter: number,
): ScenarioOutput {
  const gross = pickSkewedAmountMinor(ctx.rng);
  const { feeMinor, taxMinor, netMinor } = computeFeeAndTax(gross, 200n);
  const txnId = ctx.nextTxnId();
  const utr = ctx.nextUtr();
  const reference = `PAY-${String(caseCounter).padStart(6, '0')}-${ctx.rng.nextAlphaNum(4)}`;
  const orderRef = `REF-${ctx.rng.nextAlphaNum(6)}`;
  const dayOffset = ctx.rng.nextInt(2, 25);
  const diff = gross - netMinor;

  return {
    paymentCount: 1,
    gatewayRows: [
      {
        txnId,
        kind: 'payment',
        status: 'captured',
        reference,
        orderRef,
        settlementId: '',
        currency: 'INR',
        grossMinor: gross.toString(),
        feeMinor: feeMinor.toString(),
        taxMinor: taxMinor.toString(),
        netMinor: netMinor.toString(),
        createdAtEpochDay: ctx.asOfEpochDay - dayOffset,
        createdAtMinuteOfDay: ctx.rng.nextInt(480, 1200),
        description: pickDescription(ctx.rng),
      },
    ],
    bankRows: [
      {
        valueDateEpochDay: ctx.asOfEpochDay - dayOffset + 1,
        utr,
        reference,
        narration: `NET CREDIT ${reference}`,
        direction: 'credit',
        amountMinor: netMinor,
        numberStyle: pickBankNumberStyle(ctx.rng, netMinor),
      },
    ],
    groundTruth: [
      {
        caseId: makeCaseId('fee_difference', caseCounter),
        scenario: 'fee_difference',
        expectedOutcome: 'FEE_OR_TAX_DIFFERENCE',
        expectedStage: 1,
        gatewayRowIds: [txnId],
        bankRowIds: [utr],
        expectedMinor: {
          expected: gross.toString(),
          observed: netMinor.toString(),
          diff: diff.toString(),
        },
        ageDays: null,
        expectedValidation: 'valid',
        notes: 'Reference matches; bank credit equals net after fee and GST deduction',
      },
    ],
  };
}

export function generateAmountMismatch(
  ctx: ScenarioContext,
  caseCounter: number,
): ScenarioOutput {
  const gross = pickSkewedAmountMinor(ctx.rng);
  const shortfall = BigInt(ctx.rng.nextInt(15, 500)) * 100n;
  const observed = gross > shortfall + 1000n ? gross - shortfall : gross + shortfall;
  const diff = gross - observed;
  const txnId = ctx.nextTxnId();
  const utr = ctx.nextUtr();
  const reference = `PAY-${String(caseCounter).padStart(6, '0')}-${ctx.rng.nextAlphaNum(4)}`;
  const orderRef = `REF-${ctx.rng.nextAlphaNum(6)}`;
  const dayOffset = ctx.rng.nextInt(2, 25);

  return {
    paymentCount: 1,
    gatewayRows: [
      {
        txnId,
        kind: 'payment',
        status: 'captured',
        reference,
        orderRef,
        settlementId: '',
        currency: 'INR',
        grossMinor: gross.toString(),
        feeMinor: '0',
        taxMinor: '0',
        netMinor: gross.toString(),
        createdAtEpochDay: ctx.asOfEpochDay - dayOffset,
        createdAtMinuteOfDay: ctx.rng.nextInt(480, 1200),
        description: pickDescription(ctx.rng),
      },
    ],
    bankRows: [
      {
        valueDateEpochDay: ctx.asOfEpochDay - dayOffset + 1,
        utr,
        reference,
        narration: `PARTIAL/VARIANCE ${reference}`,
        direction: 'credit',
        amountMinor: observed,
        numberStyle: pickBankNumberStyle(ctx.rng, observed),
      },
    ],
    groundTruth: [
      {
        caseId: makeCaseId('amount_mismatch', caseCounter),
        scenario: 'amount_mismatch',
        expectedOutcome: 'AMOUNT_MISMATCH',
        expectedStage: 1,
        gatewayRowIds: [txnId],
        bankRowIds: [utr],
        expectedMinor: {
          expected: gross.toString(),
          observed: observed.toString(),
          diff: diff.toString(),
        },
        ageDays: null,
        expectedValidation: 'valid',
        notes: 'Reference matches; amount variance is not explained by fee or tax',
      },
    ],
  };
}

export function generateMissingInBank(
  ctx: ScenarioContext,
  caseCounter: number,
): ScenarioOutput {
  const gross = pickStage5GatewayAmount(ctx.rng);
  const ageDays = ctx.rng.nextInt(8, 25);
  const txnId = ctx.nextTxnId();
  const reference = `PAY-${String(caseCounter).padStart(6, '0')}-${ctx.rng.nextAlphaNum(4)}`;
  const orderRef = `REF-${ctx.rng.nextAlphaNum(6)}`;

  return {
    paymentCount: 1,
    gatewayRows: [
      {
        txnId,
        kind: 'payment',
        status: 'captured',
        reference,
        orderRef,
        settlementId: '',
        currency: 'INR',
        grossMinor: gross.toString(),
        feeMinor: '0',
        taxMinor: '0',
        netMinor: gross.toString(),
        createdAtEpochDay: ctx.asOfEpochDay - ageDays,
        createdAtMinuteOfDay: ctx.rng.nextInt(480, 1200),
        description: pickDescription(ctx.rng),
      },
    ],
    bankRows: [],
    groundTruth: [
      {
        caseId: makeCaseId('missing_in_bank', caseCounter),
        scenario: 'missing_in_bank',
        expectedOutcome: 'MISSING_IN_BANK',
        expectedStage: 5,
        gatewayRowIds: [txnId],
        bankRowIds: [],
        expectedMinor: {
          expected: gross.toString(),
          observed: '0',
          diff: gross.toString(),
        },
        ageDays,
        expectedValidation: 'valid',
        notes: `Gateway payment aged ${ageDays} days (> maxDays 7) with no bank partner`,
      },
    ],
  };
}

export function generatePendingOrDelayed(
  ctx: ScenarioContext,
  caseCounter: number,
): ScenarioOutput {
  const gross = pickStage5GatewayAmount(ctx.rng);
  const ageDays = ctx.rng.nextInt(1, 7);
  const txnId = ctx.nextTxnId();
  const reference = `PAY-${String(caseCounter).padStart(6, '0')}-${ctx.rng.nextAlphaNum(4)}`;
  const orderRef = `REF-${ctx.rng.nextAlphaNum(6)}`;

  return {
    paymentCount: 1,
    gatewayRows: [
      {
        txnId,
        kind: 'payment',
        status: 'captured',
        reference,
        orderRef,
        settlementId: '',
        currency: 'INR',
        grossMinor: gross.toString(),
        feeMinor: '0',
        taxMinor: '0',
        netMinor: gross.toString(),
        createdAtEpochDay: ctx.asOfEpochDay - ageDays,
        createdAtMinuteOfDay: ctx.rng.nextInt(480, 1200),
        description: pickDescription(ctx.rng),
      },
    ],
    bankRows: [],
    groundTruth: [
      {
        caseId: makeCaseId('pending_or_delayed', caseCounter),
        scenario: 'pending_or_delayed',
        expectedOutcome: 'PENDING_OR_DELAYED',
        expectedStage: 5,
        gatewayRowIds: [txnId],
        bankRowIds: [],
        expectedMinor: {
          expected: gross.toString(),
          observed: '0',
          diff: gross.toString(),
        },
        ageDays,
        expectedValidation: 'valid',
        notes: `Gateway payment aged ${ageDays} days (<= maxDays 7) awaiting bank credit`,
      },
    ],
  };
}

export function generateMissingInGateway(
  ctx: ScenarioContext,
  caseCounter: number,
): ScenarioOutput {
  const amount = pickStage5BankAmount(ctx.rng);
  const utr = ctx.nextUtr();
  const direction = ctx.rng.nextInt(0, 4) === 0 ? 'debit' : 'credit';
  const dayOffset = ctx.rng.nextInt(1, 25);
  const ref = `BNK-${ctx.rng.nextAlphaNum(6)}`;

  return {
    paymentCount: 0,
    gatewayRows: [],
    bankRows: [
      {
        valueDateEpochDay: ctx.asOfEpochDay - dayOffset,
        utr,
        reference: ref,
        narration: `UNMATCHED BANK ${direction.toUpperCase()} ${ref}`,
        direction,
        amountMinor: amount,
        numberStyle: pickBankNumberStyle(ctx.rng, amount),
      },
    ],
    groundTruth: [
      {
        caseId: makeCaseId('missing_in_gateway', caseCounter),
        scenario: 'missing_in_gateway',
        expectedOutcome: 'MISSING_IN_GATEWAY',
        expectedStage: 5,
        gatewayRowIds: [],
        bankRowIds: [utr],
        expectedMinor: {
          expected: '0',
          observed: amount.toString(),
          diff: (-amount).toString(),
        },
        ageDays: null,
        expectedValidation: 'valid',
        notes: `Bank ${direction} with no matching gateway record`,
      },
    ],
  };
}

export function generateDuplicateGateway(
  ctx: ScenarioContext,
  caseCounter: number,
): ScenarioOutput {
  const gross = pickSkewedAmountMinor(ctx.rng);
  const txnId1 = ctx.nextTxnId();
  const txnId2 = ctx.nextTxnId();
  const utr = ctx.nextUtr();
  const reference = `PAY-${String(caseCounter).padStart(6, '0')}-${ctx.rng.nextAlphaNum(4)}`;
  const orderRef = `REF-${ctx.rng.nextAlphaNum(6)}`;
  const dayOffset = ctx.rng.nextInt(2, 25);
  const minute = ctx.rng.nextInt(480, 1200);

  return {
    paymentCount: 2,
    gatewayRows: [
      {
        txnId: txnId1,
        kind: 'payment',
        status: 'captured',
        reference,
        orderRef,
        settlementId: '',
        currency: 'INR',
        grossMinor: gross.toString(),
        feeMinor: '0',
        taxMinor: '0',
        netMinor: gross.toString(),
        createdAtEpochDay: ctx.asOfEpochDay - dayOffset,
        createdAtMinuteOfDay: minute,
        description: pickDescription(ctx.rng),
      },
      {
        txnId: txnId2,
        kind: 'payment',
        status: 'captured',
        reference,
        orderRef,
        settlementId: '',
        currency: 'INR',
        grossMinor: gross.toString(),
        feeMinor: '0',
        taxMinor: '0',
        netMinor: gross.toString(),
        createdAtEpochDay: ctx.asOfEpochDay - dayOffset,
        createdAtMinuteOfDay: minute + 1,
        description: pickDescription(ctx.rng),
      },
    ],
    bankRows: [
      {
        valueDateEpochDay: ctx.asOfEpochDay - dayOffset + 1,
        utr,
        reference,
        narration: `NEFT/${reference}`,
        direction: 'credit',
        amountMinor: gross,
        numberStyle: pickBankNumberStyle(ctx.rng, gross),
      },
    ],
    groundTruth: [
      {
        caseId: makeCaseId('duplicate_gateway', caseCounter),
        scenario: 'duplicate_gateway',
        expectedOutcome: 'DUPLICATE',
        expectedStage: 5,
        gatewayRowIds: [txnId1, txnId2],
        bankRowIds: [utr],
        expectedMinor: {
          expected: gross.toString(),
          observed: gross.toString(),
          diff: '0',
        },
        ageDays: null,
        expectedValidation: 'valid',
        notes: 'Two gateway payments with identical reference, amount, and direction',
      },
    ],
  };
}

export function generateAmbiguousPair(
  ctx: ScenarioContext,
  caseCounter: number,
): ScenarioOutput {
  const gross = pickSkewedAmountMinor(ctx.rng);
  const txnId1 = ctx.nextTxnId();
  const txnId2 = ctx.nextTxnId();
  const utr1 = ctx.nextUtr();
  const utr2 = ctx.nextUtr();
  const dayOffset = ctx.rng.nextInt(4, 24);
  const minute = ctx.rng.nextInt(480, 1100);

  return {
    paymentCount: 2,
    gatewayRows: [
      {
        txnId: txnId1,
        kind: 'payment',
        status: 'captured',
        reference: `PAY-${String(caseCounter).padStart(6, '0')}-A-${ctx.rng.nextAlphaNum(3)}`,
        orderRef: `REF-${ctx.rng.nextAlphaNum(6)}`,
        settlementId: '',
        currency: 'INR',
        grossMinor: gross.toString(),
        feeMinor: '0',
        taxMinor: '0',
        netMinor: gross.toString(),
        createdAtEpochDay: ctx.asOfEpochDay - dayOffset,
        createdAtMinuteOfDay: minute,
        description: pickDescription(ctx.rng),
      },
      {
        txnId: txnId2,
        kind: 'payment',
        status: 'captured',
        reference: `PAY-${String(caseCounter).padStart(6, '0')}-B-${ctx.rng.nextAlphaNum(3)}`,
        orderRef: `REF-${ctx.rng.nextAlphaNum(6)}`,
        settlementId: '',
        currency: 'INR',
        grossMinor: gross.toString(),
        feeMinor: '0',
        taxMinor: '0',
        netMinor: gross.toString(),
        createdAtEpochDay: ctx.asOfEpochDay - dayOffset + 1,
        createdAtMinuteOfDay: minute + 30,
        description: pickDescription(ctx.rng),
      },
    ],
    bankRows: [
      {
        valueDateEpochDay: ctx.asOfEpochDay - dayOffset + 1,
        utr: utr1,
        reference: '',
        narration: 'UPI CREDIT',
        direction: 'credit',
        amountMinor: gross,
        numberStyle: pickBankNumberStyle(ctx.rng, gross),
      },
      {
        valueDateEpochDay: ctx.asOfEpochDay - dayOffset + 2,
        utr: utr2,
        reference: '',
        narration: 'UPI CREDIT',
        direction: 'credit',
        amountMinor: gross,
        numberStyle: pickBankNumberStyle(ctx.rng, gross),
      },
    ],
    groundTruth: [
      {
        caseId: makeCaseId('ambiguous_pair', caseCounter),
        scenario: 'ambiguous_pair',
        expectedOutcome: 'AMBIGUOUS',
        expectedStage: 2,
        gatewayRowIds: [txnId1, txnId2],
        bankRowIds: [utr1, utr2],
        expectedMinor: {
          expected: (gross * 2n).toString(),
          observed: (gross * 2n).toString(),
          diff: '0',
        },
        ageDays: null,
        expectedValidation: 'valid',
        notes: 'Two gateway payments and two bank credits with identical amount and nearby dates',
      },
    ],
  };
}

export function generateRefundMatch(
  ctx: ScenarioContext,
  caseCounter: number,
): ScenarioOutput {
  const gross = pickSkewedAmountMinor(ctx.rng);
  const txnId = ctx.nextTxnId();
  const utr = ctx.nextUtr();
  const reference = `RFD-${String(caseCounter).padStart(6, '0')}-${ctx.rng.nextAlphaNum(4)}`;
  const orderRef = `REF-${ctx.rng.nextAlphaNum(6)}`;
  const dayOffset = ctx.rng.nextInt(2, 25);

  return {
    paymentCount: 0,
    gatewayRows: [
      {
        txnId,
        kind: 'refund',
        status: 'processed',
        reference,
        orderRef,
        settlementId: '',
        currency: 'INR',
        grossMinor: gross.toString(),
        feeMinor: '0',
        taxMinor: '0',
        netMinor: gross.toString(),
        createdAtEpochDay: ctx.asOfEpochDay - dayOffset,
        createdAtMinuteOfDay: ctx.rng.nextInt(480, 1200),
        description: `Refund for ${orderRef}`,
      },
    ],
    bankRows: [
      {
        valueDateEpochDay: ctx.asOfEpochDay - dayOffset + 1,
        utr,
        reference,
        narration: `REFUND DEBIT ${reference}`,
        direction: 'debit',
        amountMinor: gross,
        numberStyle: pickBankNumberStyle(ctx.rng, gross),
      },
    ],
    groundTruth: [
      {
        caseId: makeCaseId('refund_match', caseCounter),
        scenario: 'refund_match',
        expectedOutcome: 'MATCHED',
        expectedStage: 1,
        gatewayRowIds: [txnId],
        bankRowIds: [utr],
        expectedMinor: {
          expected: gross.toString(),
          observed: gross.toString(),
          diff: '0',
        },
        ageDays: null,
        expectedValidation: 'valid',
        notes: 'Gateway refund matched with bank debit on shared reference and amount',
      },
    ],
  };
}

export function generateRefundMissing(
  ctx: ScenarioContext,
  caseCounter: number,
): ScenarioOutput {
  const gross = pickStage5GatewayAmount(ctx.rng);
  const ageDays = ctx.rng.nextInt(2, 18);
  const expectedOutcome = ageDays > 7 ? 'MISSING_IN_BANK' : 'PENDING_OR_DELAYED';
  const txnId = ctx.nextTxnId();
  const reference = `RFD-${String(caseCounter).padStart(6, '0')}-${ctx.rng.nextAlphaNum(4)}`;
  const orderRef = `REF-${ctx.rng.nextAlphaNum(6)}`;

  return {
    paymentCount: 0,
    gatewayRows: [
      {
        txnId,
        kind: 'refund',
        status: 'processed',
        reference,
        orderRef,
        settlementId: '',
        currency: 'INR',
        grossMinor: gross.toString(),
        feeMinor: '0',
        taxMinor: '0',
        netMinor: gross.toString(),
        createdAtEpochDay: ctx.asOfEpochDay - ageDays,
        createdAtMinuteOfDay: ctx.rng.nextInt(480, 1200),
        description: `Unsettled refund for ${orderRef}`,
      },
    ],
    bankRows: [],
    groundTruth: [
      {
        caseId: makeCaseId('refund_missing', caseCounter),
        scenario: 'refund_missing',
        expectedOutcome,
        expectedStage: 5,
        gatewayRowIds: [txnId],
        bankRowIds: [],
        expectedMinor: {
          expected: gross.toString(),
          observed: '0',
          diff: gross.toString(),
        },
        ageDays,
        expectedValidation: 'valid',
        notes: `Refund aged ${ageDays} days with no bank debit`,
      },
    ],
  };
}

export function generateMalformedRows(
  ctx: ScenarioContext,
  caseCounter: number,
  malformedIndex = caseCounter,
): ScenarioOutput {
  const variant = malformedIndex % 9;
  const txnId = ctx.nextTxnId();
  const reference = `PAY-${String(caseCounter).padStart(6, '0')}-${ctx.rng.nextAlphaNum(4)}`;
  const orderRef = `REF-${ctx.rng.nextAlphaNum(6)}`;
  const gross = pickSkewedAmountMinor(ctx.rng);
  const dayOffset = ctx.rng.nextInt(2, 20);
  const minute = ctx.rng.nextInt(480, 1200);

  if (variant >= 5) {
    // Valid row carrying formula-injection string to verify CSV safety (must be imported as text)
    const formula = FORMULA_PAYLOADS[variant - 5]!;
    const utr = ctx.nextUtr();
    return {
      paymentCount: 1,
      gatewayRows: [
        {
          txnId,
          kind: 'payment',
          status: 'captured',
          reference,
          orderRef,
          settlementId: '',
          currency: 'INR',
          grossMinor: gross.toString(),
          feeMinor: '0',
          taxMinor: '0',
          netMinor: gross.toString(),
          createdAtEpochDay: ctx.asOfEpochDay - dayOffset,
          createdAtMinuteOfDay: minute,
          description: formula,
        },
      ],
      bankRows: [
        {
          valueDateEpochDay: ctx.asOfEpochDay - dayOffset + 1,
          utr,
          reference,
          narration: formula,
          direction: 'credit',
          amountMinor: gross,
          numberStyle: 'plain',
        },
      ],
      groundTruth: [
        {
          caseId: makeCaseId('malformed_rows', caseCounter),
          scenario: 'malformed_rows',
          expectedOutcome: 'MATCHED',
          expectedStage: 1,
          gatewayRowIds: [txnId],
          bankRowIds: [utr],
          expectedMinor: {
            expected: gross.toString(),
            observed: gross.toString(),
            diff: '0',
          },
          ageDays: null,
          expectedValidation: 'valid',
          notes: 'Valid row with formula-like text in description and narration',
        },
      ],
    };
  }

  const baseRow: CanonicalGatewayRow = {
    txnId,
    kind: 'payment',
    status: 'captured',
    reference,
    orderRef,
    settlementId: '',
    currency: 'INR',
    grossMinor: gross.toString(),
    feeMinor: '0',
    taxMinor: '0',
    netMinor: gross.toString(),
    createdAtEpochDay: ctx.asOfEpochDay - dayOffset,
    createdAtMinuteOfDay: minute,
    description: 'Malformed import test row',
  };

  let validationCode: string;
  if (variant === 0) {
    baseRow.rawAmountOverride = 'not-a-number';
    validationCode = 'invalid_amount';
  } else if (variant === 1) {
    baseRow.rawAmountOverride = '10.005';
    validationCode = 'excess_decimal_precision';
  } else if (variant === 2) {
    baseRow.currency = 'XXY';
    validationCode = 'unsupported_currency';
  } else if (variant === 3) {
    baseRow.rawDateOverride = '31-02-2026';
    validationCode = 'invalid_date';
  } else {
    baseRow.reference = '';
    validationCode = 'missing_required_reference';
  }

  return {
    paymentCount: 0,
    gatewayRows: [baseRow],
    bankRows: [],
    groundTruth: [
      {
        caseId: makeCaseId('malformed_rows', caseCounter),
        scenario: 'malformed_rows',
        expectedOutcome: null,
        expectedStage: null,
        gatewayRowIds: [txnId],
        bankRowIds: [],
        expectedMinor: null,
        ageDays: null,
        expectedValidation: validationCode,
        notes: `Rejected by import validation (${validationCode})`,
      },
    ],
  };
}

function mutateReferenceEdit(ref: string, edits: 1 | 2): string {
  const chars = ref.split('');
  const flip = (ch: string) => (ch === 'X' ? 'Y' : 'X');
  chars[chars.length - 1] = flip(chars[chars.length - 1]!);
  if (edits === 2 && chars.length >= 2) {
    chars[chars.length - 2] = flip(chars[chars.length - 2]!);
  }
  return chars.join('');
}

export function generateCandidateSuggestion(
  ctx: ScenarioContext,
  caseCounter: number,
  candidateIndex: number,
): ScenarioOutput {
  const band = STAGE4_BANDS[candidateIndex % STAGE4_BANDS.length]!;
  const gross = pickBandAmount(ctx.rng, band);
  const diffBps = BigInt(ctx.rng.nextInt(40, 180)); // 0.4%..1.8%
  const bankAmount = gross - (gross * diffBps) / 10000n;
  const diff = bankAmount - gross;

  const txnId = ctx.nextTxnId();
  const utr = ctx.nextUtr();
  const reference = `PAY-${String(caseCounter).padStart(6, '0')}-${ctx.rng.nextAlphaNum(4)}`;
  const edits = (candidateIndex % 2 === 0 ? 1 : 2) as 1 | 2;
  const bankReference = mutateReferenceEdit(reference, edits);
  const orderRef = `REF-${ctx.rng.nextAlphaNum(6)}`;
  const dayOffset = ctx.rng.nextInt(4, 25);
  const settleDelay = ctx.rng.nextInt(1, 3);

  return {
    paymentCount: 1,
    gatewayRows: [
      {
        txnId,
        kind: 'payment',
        status: 'captured',
        reference,
        orderRef,
        settlementId: '',
        currency: 'INR',
        grossMinor: gross.toString(),
        feeMinor: '0',
        taxMinor: '0',
        netMinor: gross.toString(),
        createdAtEpochDay: ctx.asOfEpochDay - dayOffset,
        createdAtMinuteOfDay: ctx.rng.nextInt(480, 1200),
        description: pickDescription(ctx.rng),
      },
    ],
    bankRows: [
      {
        valueDateEpochDay: ctx.asOfEpochDay - dayOffset + settleDelay,
        utr,
        reference: bankReference,
        narration: `CANDIDATE ${bankReference}`,
        direction: 'credit',
        amountMinor: bankAmount,
        numberStyle: pickBankNumberStyle(ctx.rng, bankAmount),
      },
    ],
    groundTruth: [
      {
        caseId: makeCaseId('candidate_suggestion', caseCounter),
        scenario: 'candidate_suggestion',
        expectedOutcome: 'REQUIRES_REVIEW',
        expectedStage: 4,
        gatewayRowIds: [txnId],
        bankRowIds: [utr],
        expectedMinor: {
          expected: gross.toString(),
          observed: bankAmount.toString(),
          diff: diff.toString(),
        },
        ageDays: null,
        expectedValidation: 'valid',
        notes: `Stage 4 candidate suggestion (${diffBps.toString()} bps diff, ${settleDelay}d apart, edit distance ${edits})`,
      },
    ],
  };
}
