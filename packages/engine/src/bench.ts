import { DEFAULT_RULE_SET } from '@reconly/shared';
import { runEngine, type EngineTransaction } from './index.js';

function createMulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PER_SIDE = 200_000;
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
    // Stage 4 candidate suggestion (approx 5%, ~1% amount diff, 5 days apart)
    const gross = BigInt(30_000_000 + i * 100);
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
    // Stage 5 unmatched (missing in bank + missing in gateway)
    transactions.push({
      id: `gw-${i}`,
      sourceKind: 'gateway',
      kind: 'payment',
      direction: 'credit',
      reference: `MISS-GW-${i}`,
      referenceAlt: null,
      settlementId: null,
      currency: 'INR',
      amountMinor: BigInt(40_000_000 + i * 1000),
      grossMinor: BigInt(40_000_000 + i * 1000),
      feeMinor: 0n,
      taxMinor: 0n,
      netMinor: BigInt(40_000_000 + i * 1000),
      occurredAt: '2026-03-05T10:00:00.000Z',
      valueDate: '2026-03-05',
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
      amountMinor: BigInt(50_000_000 + i * 1000),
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

const startNs = process.hrtime.bigint();
const result = runEngine(transactions, DEFAULT_RULE_SET, '2026-03-31');
const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
const mem = process.memoryUsage();

console.log(
  JSON.stringify(
    {
      perSide: PER_SIDE,
      totalRecords: transactions.length,
      groups: result.groups.length,
      claimed: result.claimedIds.size,
      ambiguous: result.ambiguousIds.size,
      duplicates: result.duplicateIds.size,
      requiresReview: result.reviewIds.size,
      unclaimed: result.unclaimed.length,
      summary: result.summary,
      elapsedMs: Number(elapsedMs.toFixed(2)),
      rssMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
      heapUsedMb: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
    },
    null,
    2,
  ),
);

