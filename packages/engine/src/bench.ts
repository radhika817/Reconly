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

for (let i = 0; i < PER_SIDE; i++) {
  const ref = `REF-${String(i).padStart(7, '0')}`;
  const amount = BigInt(10_000 + Math.floor(rng() * 500_000));
  const fee = 200n;
  const tax = 36n;
  const day = String(1 + (i % 28)).padStart(2, '0');
  const occurredAt = `2026-03-${day}T10:00:00.000Z`;
  const valueDate = `2026-03-${day}`;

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
    feeMinor: fee,
    taxMinor: tax,
    netMinor: amount - fee - tax,
    occurredAt,
    valueDate,
  });

  const bankAmount = i % 20 === 0 ? amount - fee - tax : amount;
  transactions.push({
    id: `bk-${i}`,
    sourceKind: 'bank',
    kind: 'bank_credit',
    direction: 'credit',
    reference: ref,
    referenceAlt: null,
    settlementId: null,
    currency: 'INR',
    amountMinor: bankAmount,
    grossMinor: null,
    feeMinor: null,
    taxMinor: null,
    netMinor: null,
    occurredAt,
    valueDate,
  });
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
      unclaimed: result.unclaimed.length,
      elapsedMs: Number(elapsedMs.toFixed(2)),
      rssMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
      heapUsedMb: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
    },
    null,
    2,
  ),
);

