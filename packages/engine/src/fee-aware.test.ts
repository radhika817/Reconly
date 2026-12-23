import { DEFAULT_RULE_SET, type RuleSet } from '@reconly/shared';
import { describe, expect, it } from 'vitest';
import {
  civilDateToDays,
  computeExpectedNet,
  runEngine,
  runFeeAwareStage,
  type EngineTransaction,
} from './index.js';

function makeGw(overrides: Partial<EngineTransaction> & { id: string }): EngineTransaction {
  return {
    sourceKind: 'gateway',
    kind: 'payment',
    direction: 'credit',
    reference: null,
    referenceAlt: null,
    settlementId: null,
    currency: 'INR',
    amountMinor: 100_000n,
    grossMinor: 100_000n,
    feeMinor: 2_500n,
    taxMinor: 500n,
    netMinor: 97_000n,
    occurredAt: '2026-03-10T10:00:00.000Z',
    valueDate: '2026-03-10',
    ...overrides,
  };
}

function makeBk(overrides: Partial<EngineTransaction> & { id: string }): EngineTransaction {
  return makeGw({
    sourceKind: 'bank',
    kind: 'bank_credit',
    grossMinor: null,
    feeMinor: null,
    taxMinor: null,
    netMinor: null,
    ...overrides,
  });
}

function createMulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function serializeResult(res: ReturnType<typeof runEngine>): string {
  return JSON.stringify(
    {
      groups: res.groups,
      claimedIds: Array.from(res.claimedIds).sort(),
      ambiguousIds: Array.from(res.ambiguousIds).sort(),
      unclaimedIds: res.unclaimed.map((u) => u.id),
    },
    (_k, v) => (typeof v === 'bigint' ? v.toString() : v),
  );
}

function bruteForceStepB(
  txs: readonly EngineTransaction[],
  maxDays: number,
  toleranceMinor: bigint,
): { matchedPairs: string[]; ambiguousSets: string[] } {
  const gw = txs.filter((t) => {
    if (t.sourceKind !== 'gateway' || t.kind !== 'payment' || t.direction !== 'credit') {
      return false;
    }
    const calc = computeExpectedNet(t);
    return calc.expectedNet !== calc.gross;
  });
  const bk = txs.filter((t) => t.sourceKind === 'bank' && t.direction === 'credit');
  const nG = gw.length;
  const nB = bk.length;
  const adj: number[][] = Array.from({ length: nG + nB }, () => []);

  for (let i = 0; i < nG; i++) {
    const g = gw[i]!;
    const gNet = computeExpectedNet(g).expectedNet;
    for (let j = 0; j < nB; j++) {
      const b = bk[j]!;
      if (g.currency !== b.currency) continue;
      const diffAmt = b.amountMinor - gNet;
      if ((diffAmt < 0n ? -diffAmt : diffAmt) > toleranceMinor) continue;
      if (Math.abs(civilDateToDays(b.valueDate) - civilDateToDays(g.valueDate)) <= maxDays) {
        adj[i]!.push(nG + j);
        adj[nG + j]!.push(i);
      }
    }
  }

  const visited = new Uint8Array(nG + nB);
  const matchedPairs: string[] = [];
  const ambiguousSets: string[] = [];

  for (let start = 0; start < nG + nB; start++) {
    if (visited[start]) continue;
    const queue = [start];
    visited[start] = 1;
    const cG: string[] = [];
    const cB: string[] = [];
    while (queue.length > 0) {
      const u = queue.shift()!;
      if (u < nG) cG.push(gw[u]!.id);
      else cB.push(bk[u - nG]!.id);
      for (const v of adj[u]!) {
        if (!visited[v]) {
          visited[v] = 1;
          queue.push(v);
        }
      }
    }
    if (cG.length === 1 && cB.length === 1) {
      matchedPairs.push([cG[0]!, cB[0]!].sort().join(','));
    } else if (cG.length >= 1 && cB.length >= 1) {
      ambiguousSets.push([...cG, ...cB].sort().join(','));
    }
  }

  return { matchedPairs: matchedPairs.sort(), ambiguousSets: ambiguousSets.sort() };
}

describe('Stage 3 Step A: settlement_batch', () => {
  it('handles batch matched, fee/tax difference, unexplained mismatch, tolerance, and missing settlement row', () => {
    const cases: Array<{
      name: string;
      bankAmount: bigint;
      includeSettlementRow: boolean;
      settlementRowNet?: bigint;
      toleranceMinor?: string;
      expectedOutcome: string;
      expectedComponents?: string[];
      expectedFlag?: string;
    }> = [
      {
        name: 'batch matched with settlement row',
        bankAmount: 194_000n,
        includeSettlementRow: true,
        expectedOutcome: 'MATCHED',
      },
      {
        name: 'batch without settlement row still matches',
        bankAmount: 194_000n,
        includeSettlementRow: false,
        expectedOutcome: 'MATCHED',
      },
      {
        name: 'batch short by fees only (bank = gross - tax)',
        bankAmount: 199_000n,
        includeSettlementRow: true,
        expectedOutcome: 'FEE_OR_TAX_DIFFERENCE',
        expectedComponents: ['tax'],
      },
      {
        name: 'batch bank equals gross - fee',
        bankAmount: 195_000n,
        includeSettlementRow: true,
        expectedOutcome: 'FEE_OR_TAX_DIFFERENCE',
        expectedComponents: ['fee'],
      },
      {
        name: 'batch bank equals gross (fee + tax not deducted)',
        bankAmount: 200_000n,
        includeSettlementRow: true,
        expectedOutcome: 'FEE_OR_TAX_DIFFERENCE',
        expectedComponents: ['fee', 'tax'],
      },
      {
        name: 'batch unexplained amount mismatch',
        bankAmount: 180_000n,
        includeSettlementRow: true,
        expectedOutcome: 'AMOUNT_MISMATCH',
      },
      {
        name: 'batch within toleranceMinor',
        bankAmount: 194_005n,
        includeSettlementRow: true,
        toleranceMinor: '5',
        expectedOutcome: 'MATCHED',
      },
      {
        name: 'settlement row net mismatch flagged without changing outcome',
        bankAmount: 194_000n,
        includeSettlementRow: true,
        settlementRowNet: 190_000n,
        expectedOutcome: 'MATCHED',
        expectedFlag: 'settlement_row_mismatch',
      },
    ];

    for (const tc of cases) {
      const txs: EngineTransaction[] = [
        makeGw({ id: 'p1', settlementId: 'SET-1', grossMinor: 100_000n, amountMinor: 100_000n, feeMinor: 2_500n, taxMinor: 500n, netMinor: 97_000n }),
        makeGw({ id: 'p2', settlementId: 'SET-1', grossMinor: 100_000n, amountMinor: 100_000n, feeMinor: 2_500n, taxMinor: 500n, netMinor: 97_000n }),
        makeBk({ id: 'b1', reference: 'SET-1', amountMinor: tc.bankAmount }),
      ];
      if (tc.includeSettlementRow) {
        txs.push(
          makeGw({
            id: 's1',
            kind: 'settlement',
            settlementId: 'SET-1',
            amountMinor: tc.settlementRowNet ?? 194_000n,
            grossMinor: tc.settlementRowNet ?? 194_000n,
            feeMinor: 0n,
            taxMinor: 0n,
            netMinor: tc.settlementRowNet ?? 194_000n,
          }),
        );
      }

      const rules: RuleSet = {
        ...DEFAULT_RULE_SET,
        feeAware: { ...DEFAULT_RULE_SET.feeAware, toleranceMinor: tc.toleranceMinor ?? '0' },
      };
      const res = runEngine(txs, rules, '2026-03-31');
      expect(res.groups, tc.name).toHaveLength(1);
      const g = res.groups[0]!;
      expect(g.stage, tc.name).toBe(3);
      expect(g.ruleId, tc.name).toBe('stage3.settlement_batch');
      expect(g.outcome, tc.name).toBe(tc.expectedOutcome);
      expect(g.diffMinor, tc.name).toBe(g.observedMinor - g.expectedMinor);
      if (tc.expectedComponents) {
        expect(g.evidence.components, tc.name).toEqual(tc.expectedComponents);
      }
      if (tc.expectedFlag) {
        expect(g.evidence.flags, tc.name).toContain(tc.expectedFlag);
      }
    }
  });

  it('marks two bank credits for one settlementId or one bank credit for two settlementIds as AMBIGUOUS', () => {
    const twoBanks: EngineTransaction[] = [
      makeGw({ id: 'p1', settlementId: 'SET-A' }),
      makeBk({ id: 'b1', reference: 'SET-A', amountMinor: 97_000n }),
      makeBk({ id: 'b2', referenceAlt: 'SET-A', amountMinor: 97_000n, valueDate: '2026-03-20' }),
    ];
    const res1 = runEngine(twoBanks, DEFAULT_RULE_SET, '2026-03-31');
    expect(res1.groups).toHaveLength(1);
    expect(res1.groups[0]!.outcome).toBe('AMBIGUOUS');
    expect(res1.ambiguousIds.size).toBe(3);
    expect(res1.claimedIds.size).toBe(0);

    const oneBankTwoSets: EngineTransaction[] = [
      makeGw({ id: 'p1', settlementId: 'SET-1' }),
      makeGw({ id: 'p2', settlementId: 'SET-2' }),
      makeBk({ id: 'b1', reference: 'SET-1', referenceAlt: 'SET-2', amountMinor: 194_000n }),
    ];
    const res2 = runEngine(oneBankTwoSets, DEFAULT_RULE_SET, '2026-03-31');
    expect(res2.groups).toHaveLength(1);
    expect(res2.groups[0]!.outcome).toBe('AMBIGUOUS');
    expect(res2.ambiguousIds.size).toBe(3);
    expect(res2.claimedIds.size).toBe(0);
  });
});

describe('Stage 3 Step B: fee_aware_single', () => {
  it('matches single net within delay.maxDays, skips zero-fee/refund/settlement/prior-claimed, and flags ambiguity', () => {
    const txs: EngineTransaction[] = [
      // Inside delay.maxDays (7 days)
      makeGw({ id: 'gw-ok', valueDate: '2026-03-10' }),
      makeBk({ id: 'bk-ok', valueDate: '2026-03-17', amountMinor: 97_000n }),
      // Outside delay.maxDays (8 days) -> stays unclaimed
      makeGw({ id: 'gw-late', valueDate: '2026-03-01', grossMinor: 50_000n, amountMinor: 50_000n, feeMinor: 1_000n, taxMinor: 0n, netMinor: 49_000n }),
      makeBk({ id: 'bk-late', valueDate: '2026-03-09', amountMinor: 49_000n }),
      // Zero-fee payment skipped in Step B (distinct dates outside Stage 2 windowDays=3, inside delay.maxDays=7)
      makeGw({ id: 'gw-zero', valueDate: '2026-03-01', grossMinor: 60_000n, amountMinor: 60_000n, feeMinor: 0n, taxMinor: 0n, netMinor: 60_000n }),
      makeBk({ id: 'bk-zero', valueDate: '2026-03-06', amountMinor: 60_000n }),
      // Refund never enters Stage 3
      makeGw({ id: 'gw-ref', kind: 'refund', direction: 'debit', valueDate: '2026-03-01', grossMinor: 70_000n, amountMinor: 70_000n, feeMinor: 1_000n, taxMinor: 0n, netMinor: 69_000n }),
      makeBk({ id: 'bk-ref', kind: 'bank_debit', direction: 'debit', valueDate: '2026-03-06', amountMinor: 69_000n }),
      // Two candidate payments for one bank credit -> AMBIGUOUS
      makeGw({ id: 'gw-amb-1', valueDate: '2026-03-10', grossMinor: 80_000n, amountMinor: 80_000n, feeMinor: 2_000n, taxMinor: 0n }),
      makeGw({ id: 'gw-amb-2', valueDate: '2026-03-11', grossMinor: 80_000n, amountMinor: 80_000n, feeMinor: 2_000n, taxMinor: 0n }),
      makeBk({ id: 'bk-amb', valueDate: '2026-03-15', amountMinor: 78_000n }),
    ];

    const res = runEngine(txs, DEFAULT_RULE_SET, '2026-03-31');
    const stage3Matched = res.groups.filter((g) => g.stage === 3 && g.outcome === 'MATCHED');
    expect(stage3Matched).toHaveLength(1);
    expect(stage3Matched[0]!.ruleId).toBe('stage3.fee_aware_single');
    expect(stage3Matched[0]!.members.map((m) => m.transactionId).sort()).toEqual(['bk-ok', 'gw-ok']);

    const stage3Ambig = res.groups.filter((g) => g.stage === 3 && g.outcome === 'AMBIGUOUS');
    expect(stage3Ambig).toHaveLength(1);
    expect(stage3Ambig[0]!.members.map((m) => m.transactionId)).toEqual(['bk-amb', 'gw-amb-1', 'gw-amb-2']);
  });

  it('excludes Stage 1 & 2 claimed records from Stage 3', () => {
    const txs: EngineTransaction[] = [
      makeGw({ id: 'gw-1', reference: 'REF-1', settlementId: 'SET-1', grossMinor: 100_000n, amountMinor: 100_000n, feeMinor: 0n, taxMinor: 0n }),
      makeBk({ id: 'bk-1', reference: 'REF-1', amountMinor: 100_000n }),
    ];
    const res = runEngine(txs, DEFAULT_RULE_SET, '2026-03-31');
    expect(res.groups).toHaveLength(1);
    expect(res.groups[0]!.stage).toBe(1);
  });
});

describe('Stage 3 property & brute-force tests', () => {
  it('matches brute-force Step B over 200 random cases and satisfies partition & shuffle invariants', () => {
    const rng = createMulberry32(999);
    for (let trial = 0; trial < 200; trial++) {
      const txs: EngineTransaction[] = [];
      for (let i = 0; i < 20; i++) {
        const isGw = rng() < 0.5;
        const day = 1 + Math.floor(rng() * 14);
        const dateStr = `2026-03-${String(day).padStart(2, '0')}`;
        const net = BigInt(10_000 + Math.floor(rng() * 3) * 1_000);
        txs.push(
          isGw
            ? makeGw({
                id: `gw-${trial}-${i}`,
                grossMinor: net + 500n,
                amountMinor: net + 500n,
                feeMinor: 400n,
                taxMinor: 100n,
                netMinor: net,
                valueDate: dateStr,
                occurredAt: `${dateStr}T10:00:00.000Z`,
              })
            : makeBk({
                id: `bk-${trial}-${i}`,
                amountMinor: net + (rng() < 0.1 ? 1n : 0n),
                valueDate: dateStr,
                occurredAt: `${dateStr}T10:00:00.000Z`,
              }),
        );
      }

      const tol = trial % 2 === 0 ? 0n : 2n;
      const rules: RuleSet = {
        ...DEFAULT_RULE_SET,
        feeAware: { ...DEFAULT_RULE_SET.feeAware, toleranceMinor: tol.toString() },
      };

      const res = runFeeAwareStage(txs, rules, new Set(), new Set());
      const ref = bruteForceStepB(txs, rules.delay.maxDays, tol);

      const gotMatched = res.groups
        .filter((g) => g.outcome === 'MATCHED')
        .map((g) => g.members.map((m) => m.transactionId).sort().join(','))
        .sort();
      const gotAmbig = res.groups
        .filter((g) => g.outcome === 'AMBIGUOUS')
        .map((g) => g.members.map((m) => m.transactionId).sort().join(','))
        .sort();

      expect(gotMatched).toEqual(ref.matchedPairs);
      expect(gotAmbig).toEqual(ref.ambiguousSets);

      const full1 = runEngine(txs, rules, '2026-03-31');
      const full2 = runEngine([...txs].reverse(), rules, '2026-03-31');
      expect(serializeResult(full1)).toBe(serializeResult(full2));
      expect(full1.claimedIds.size + full1.ambiguousIds.size + full1.unclaimed.length).toBe(txs.length);
      for (const g of full1.groups) {
        expect(g.observedMinor - g.expectedMinor).toBe(g.diffMinor);
      }
    }
  });
});

