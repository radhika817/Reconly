import { DEFAULT_RULE_SET } from '@reconly/shared';
import {
  convertAmbiguousDuplicates,
  detectUnclaimedDuplicates,
  runAmountDateStage,
  runCandidateSuggestionsStage,
  runClassifyRemainderStage,
  runExactReferenceStage,
  runFeeAwareStage,
  sortTransactionsDeterministic,
  type EngineTransaction,
  type MatchGroupOutcome,
} from './index.js';

function createMulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PER_SIDE = Number(process.argv[2] ?? 200_000);
const rng = createMulberry32(2026);
const transactions: EngineTransaction[] = [];

let i = 0;
let batchIdx = 0;
while (i < PER_SIDE) {
  const mod = i % 20;
  if (mod === 0) {
    // Stage 2 (5%)
    const amount = BigInt(10_000_000 + i);
    const dayNum = 1 + (i % 25);
    const day = String(dayNum).padStart(2, '0');
    const bkDay = String(dayNum + 1).padStart(2, '0');
    transactions.push({
      id: `gw-${i}`,
      sourceKind: 'gateway',
      kind: 'payment',
      direction: 'credit',
      reference: null,
      referenceAlt: null,
      settlementId: null,
      currency: 'INR',
      amountMinor: amount,
      grossMinor: amount,
      feeMinor: 0n,
      taxMinor: 0n,
      netMinor: amount,
      occurredAt: `2026-03-${day}T10:00:00.000Z`,
      valueDate: `2026-03-${day}`,
    });
    transactions.push({
      id: `bk-${i}`,
      sourceKind: 'bank',
      kind: 'bank_credit',
      direction: 'credit',
      reference: null,
      referenceAlt: null,
      settlementId: null,
      currency: 'INR',
      amountMinor: amount,
      grossMinor: null,
      feeMinor: null,
      taxMinor: null,
      netMinor: null,
      occurredAt: `2026-03-${bkDay}T10:00:00.000Z`,
      valueDate: `2026-03-${bkDay}`,
    });
    i++;
  } else if (mod === 1) {
    // Stage 3 single (5%)
    const net = BigInt(20_000_000 + i);
    const fee = 200n;
    const tax = 36n;
    const gross = net + fee + tax;
    const dayNum = 1 + (i % 20);
    const day = String(dayNum).padStart(2, '0');
    const bkDay = String(dayNum + 2).padStart(2, '0');
    transactions.push({
      id: `gw-${i}`,
      sourceKind: 'gateway',
      kind: 'payment',
      direction: 'credit',
      reference: `S3-PAY-${i}`,
      referenceAlt: null,
      settlementId: null,
      currency: 'INR',
      amountMinor: gross,
      grossMinor: gross,
      feeMinor: fee,
      taxMinor: tax,
      netMinor: net,
      occurredAt: `2026-03-${day}T10:00:00.000Z`,
      valueDate: `2026-03-${day}`,
    });
    transactions.push({
      id: `bk-${i}`,
      sourceKind: 'bank',
      kind: 'bank_credit',
      direction: 'credit',
      reference: null,
      referenceAlt: null,
      settlementId: null,
      currency: 'INR',
      amountMinor: net,
      grossMinor: null,
      feeMinor: null,
      taxMinor: null,
      netMinor: null,
      occurredAt: `2026-03-${bkDay}T10:00:00.000Z`,
      valueDate: `2026-03-${bkDay}`,
    });
    i++;
  } else if (mod === 2 && i + 5 <= PER_SIDE) {
    // Stage 3 batch (5 payments -> 1 bank credit)
    const setId = `SET-${batchIdx++}`;
    let sumNet = 0n;
    const day = String(1 + (i % 25)).padStart(2, '0');
    for (let k = 0; k < 5; k++) {
      const gross = BigInt(50_000 + k * 1000);
      const fee = 100n;
      const tax = 18n;
      const net = gross - fee - tax;
      sumNet += net;
      transactions.push({
        id: `gw-${i + k}`,
        sourceKind: 'gateway',
        kind: 'payment',
        direction: 'credit',
        reference: `B-PAY-${i + k}`,
        referenceAlt: null,
        settlementId: setId,
        currency: 'INR',
        amountMinor: gross,
        grossMinor: gross,
        feeMinor: fee,
        taxMinor: tax,
        netMinor: net,
        occurredAt: `2026-03-${day}T10:00:00.000Z`,
        valueDate: `2026-03-${day}`,
      });
    }
    transactions.push({
      id: `bk-${i}`,
      sourceKind: 'bank',
      kind: 'bank_credit',
      direction: 'credit',
      reference: setId,
      referenceAlt: null,
      settlementId: null,
      currency: 'INR',
      amountMinor: sumNet,
      grossMinor: null,
      feeMinor: null,
      taxMinor: null,
      netMinor: null,
      occurredAt: `2026-03-${day}T12:00:00.000Z`,
      valueDate: `2026-03-${day}`,
    });
    i += 5;
  } else if (mod === 7) {
    // Stage 4 candidate suggestion (5%, ~1% amount diff, 5 days apart)
    const gross = BigInt(300_000_000 + i * 100);
    const dayNum = 1 + (i % 15);
    const day = String(dayNum).padStart(2, '0');
    const bkDay = String(dayNum + 5).padStart(2, '0');
    transactions.push({
      id: `gw-${i}`,
      sourceKind: 'gateway',
      kind: 'payment',
      direction: 'credit',
      reference: `CAND-${i}`,
      referenceAlt: null,
      settlementId: null,
      currency: 'INR',
      amountMinor: gross,
      grossMinor: gross,
      feeMinor: 0n,
      taxMinor: 0n,
      netMinor: gross,
      occurredAt: `2026-03-${day}T10:00:00.000Z`,
      valueDate: `2026-03-${day}`,
    });
    transactions.push({
      id: `bk-${i}`,
      sourceKind: 'bank',
      kind: 'bank_credit',
      direction: 'credit',
      reference: `CAND-${i}X`,
      referenceAlt: null,
      settlementId: null,
      currency: 'INR',
      amountMinor: (gross * 99n) / 100n,
      grossMinor: null,
      feeMinor: null,
      taxMinor: null,
      netMinor: null,
      occurredAt: `2026-03-${bkDay}T10:00:00.000Z`,
      valueDate: `2026-03-${bkDay}`,
    });
    i++;
  } else if (mod === 8) {
    // Stage 5: alternating missing_in_bank (old) + pending_or_delayed (recent) + missing_in_gateway (separated >20%)
    const isPending = i % 2 === 0;
    const gwDay = isPending ? '2026-03-28' : '2026-03-10';
    transactions.push({
      id: `gw-${i}`,
      sourceKind: 'gateway',
      kind: 'payment',
      direction: 'credit',
      reference: `MISS-GW-${i}`,
      referenceAlt: null,
      settlementId: null,
      currency: 'INR',
      amountMinor: 5_000n,
      grossMinor: 5_000n,
      feeMinor: 0n,
      taxMinor: 0n,
      netMinor: 5_000n,
      occurredAt: `${gwDay}T10:00:00.000Z`,
      valueDate: gwDay,
    });
    transactions.push({
      id: `bk-${i}`,
      sourceKind: 'bank',
      kind: 'bank_credit',
      direction: 'credit',
      reference: `MISS-BK-${i}`,
      referenceAlt: null,
      settlementId: null,
      currency: 'INR',
      amountMinor: 9_000n,
      grossMinor: null,
      feeMinor: null,
      taxMinor: null,
      netMinor: null,
      occurredAt: '2026-03-05T10:00:00.000Z',
      valueDate: '2026-03-05',
    });
    i++;
  } else {
    // Stage 1 exact reference
    const ref = `REF-${String(i).padStart(7, '0')}`;
    const amount = BigInt(10_000 + Math.floor(rng() * 500_000));
    const day = String(1 + (i % 28)).padStart(2, '0');
    transactions.push({
      id: `gw-${i}`,
      sourceKind: 'gateway',
      kind: 'payment',
      direction: 'credit',
      reference: ref,
      referenceAlt: null,
      settlementId: null,
      currency: 'INR',
      amountMinor: amount,
      grossMinor: amount,
      feeMinor: 200n,
      taxMinor: 36n,
      netMinor: amount - 236n,
      occurredAt: `2026-03-${day}T10:00:00.000Z`,
      valueDate: `2026-03-${day}`,
    });
    transactions.push({
      id: `bk-${i}`,
      sourceKind: 'bank',
      kind: 'bank_credit',
      direction: 'credit',
      reference: ref,
      referenceAlt: null,
      settlementId: null,
      currency: 'INR',
      amountMinor: amount,
      grossMinor: null,
      feeMinor: null,
      taxMinor: null,
      netMinor: null,
      occurredAt: `2026-03-${day}T10:00:00.000Z`,
      valueDate: `2026-03-${day}`,
    });
    i++;
  }
}

const msSince = (t0: bigint) => Number((process.hrtime.bigint() - t0) / 10_000n) / 100;

const totalStart = process.hrtime.bigint();

const tSort = process.hrtime.bigint();
const sorted = sortTransactionsDeterministic(transactions);
const txById = new Map<string, EngineTransaction>();
for (const tx of sorted) txById.set(tx.id, tx);
const sortMs = msSince(tSort);

const tS1 = process.hrtime.bigint();
const stage1Raw = runExactReferenceStage(sorted, DEFAULT_RULE_SET);
const stage1Ms = msSince(tS1);

const tDup1 = process.hrtime.bigint();
const dupPass1 = convertAmbiguousDuplicates(stage1Raw.groups, txById);
const dupPass1Ms = msSince(tDup1);

const tS2 = process.hrtime.bigint();
const stage2 = runAmountDateStage(
  sorted,
  DEFAULT_RULE_SET,
  stage1Raw.claimedIds,
  new Set([...dupPass1.ambiguousIds, ...dupPass1.duplicateIds]),
);
const stage2Ms = msSince(tS2);

const tS3 = process.hrtime.bigint();
const priorClaimed2 = new Set([...stage1Raw.claimedIds, ...stage2.claimedIds]);
const priorAmbiguous2 = new Set([
  ...dupPass1.ambiguousIds,
  ...dupPass1.duplicateIds,
  ...stage2.ambiguousIds,
]);
const stage3 = runFeeAwareStage(sorted, DEFAULT_RULE_SET, priorClaimed2, priorAmbiguous2);
const stage3Ms = msSince(tS3);

const tDup2 = process.hrtime.bigint();
const claimedIds = new Set([...priorClaimed2, ...stage3.claimedIds]);
const ambiguousIds = new Set([
  ...dupPass1.ambiguousIds,
  ...stage2.ambiguousIds,
  ...stage3.ambiguousIds,
]);
const dupPass2 = detectUnclaimedDuplicates(
  sorted,
  new Set([...claimedIds, ...ambiguousIds, ...dupPass1.duplicateIds]),
);
const duplicateIds = new Set([...dupPass1.duplicateIds, ...dupPass2.duplicateIds]);
const dupPass2Ms = msSince(tDup2);

const tS4 = process.hrtime.bigint();
const stage4 = runCandidateSuggestionsStage(
  sorted,
  DEFAULT_RULE_SET,
  new Set([...claimedIds, ...ambiguousIds, ...duplicateIds]),
);
const stage4Ms = msSince(tS4);

const tS5 = process.hrtime.bigint();
const stage5 = runClassifyRemainderStage(
  sorted,
  DEFAULT_RULE_SET,
  '2026-03-31',
  new Set([...claimedIds, ...ambiguousIds, ...duplicateIds, ...stage4.reviewIds]),
);
const stage5Ms = msSince(tS5);

const totalMs = msSince(totalStart);

const summary: Record<MatchGroupOutcome, number> = {
  MATCHED: 0,
  FEE_OR_TAX_DIFFERENCE: 0,
  AMOUNT_MISMATCH: 0,
  AMBIGUOUS: 0,
  REQUIRES_REVIEW: 0,
  MISSING_IN_BANK: 0,
  MISSING_IN_GATEWAY: 0,
  PENDING_OR_DELAYED: 0,
  DUPLICATE: 0,
};

const allGroups = [
  ...dupPass1.groups.filter((g) => g.stage === 1),
  ...stage2.groups,
  ...stage3.groups,
  ...stage4.groups,
  ...dupPass1.groups.filter((g) => g.stage === 5),
  ...dupPass2.groups,
  ...stage5,
];
for (const g of allGroups) summary[g.outcome] += 1;

const mem = process.memoryUsage();
console.log(
  JSON.stringify(
    {
      perSide: PER_SIDE,
      totalRecords: transactions.length,
      groups: allGroups.length,
      timingsMs: {
        sortMs,
        stage1Ms,
        dupPass1Ms,
        stage2Ms,
        stage3Ms,
        dupPass2Ms,
        stage4Ms,
        stage5Ms,
        totalMs,
      },
      summary,
      rssMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
      heapUsedMb: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
    },
    null,
    2,
  ),
);
