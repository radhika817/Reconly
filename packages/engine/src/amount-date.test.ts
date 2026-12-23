import { DEFAULT_RULE_SET, type RuleSet } from '@reconly/shared';
import { describe, expect, it } from 'vitest';
import { civilDateToDays, runAmountDateStage, runEngine, type EngineTransaction } from './index.js';

function makeGw(overrides: Partial<EngineTransaction> & { id: string }): EngineTransaction {
  return {
    sourceKind: 'gateway',
    kind: 'payment',
    direction: 'credit',
    reference: null,
    referenceAlt: null,
    settlementId: null,
    currency: 'INR',
    amountMinor: 250_00n,
    grossMinor: 250_00n,
    feeMinor: 0n,
    taxMinor: 0n,
    netMinor: 250_00n,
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

/**
 * Naive O(n^2) all-pairs BFS reference implementation for verifying Stage 2.
 */
function bruteForceStage2(
  txs: readonly EngineTransaction[],
  windowDays: number,
  sameDirection: boolean,
): { matchedPairs: string[]; ambiguousSets: string[] } {
  const gw = txs.filter(
    (t) =>
      t.sourceKind === 'gateway' &&
      (t.kind === 'payment' || t.kind === 'refund' || t.kind === 'chargeback'),
  );
  const bk = txs.filter((t) => t.sourceKind === 'bank');

  const nG = gw.length;
  const nB = bk.length;
  const adj: number[][] = Array.from({ length: nG + nB }, () => []);

  for (let i = 0; i < nG; i++) {
    for (let j = 0; j < nB; j++) {
      const g = gw[i]!;
      const b = bk[j]!;
      if (g.currency !== b.currency) continue;
      if (g.amountMinor !== b.amountMinor) continue;
      if (sameDirection && g.direction !== b.direction) continue;
      const diff = Math.abs(civilDateToDays(g.valueDate) - civilDateToDays(b.valueDate));
      if (diff <= windowDays) {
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
    const compGw: string[] = [];
    const compBk: string[] = [];

    while (queue.length > 0) {
      const u = queue.shift()!;
      if (u < nG) compGw.push(gw[u]!.id);
      else compBk.push(bk[u - nG]!.id);
      for (const v of adj[u]!) {
        if (!visited[v]) {
          visited[v] = 1;
          queue.push(v);
        }
      }
    }

    if (compGw.length === 1 && compBk.length === 1) {
      matchedPairs.push([compGw[0]!, compBk[0]!].sort().join(','));
    } else if (compGw.length >= 1 && compBk.length >= 1) {
      ambiguousSets.push([...compGw, ...compBk].sort().join(','));
    }
  }

  return {
    matchedPairs: matchedPairs.sort(),
    ambiguousSets: ambiguousSets.sort(),
  };
}

describe('Stage 2: amount_date_window', () => {
  it('handles exact window boundaries, leap day, year boundary, and symmetric bank-before-gateway dates', () => {
    const cases: Array<{
      name: string;
      gwDate: string;
      bkDate: string;
      windowDays: number;
      shouldMatch: boolean;
      expectedDiff: number;
    }> = [
      {
        name: 'exact windowDays boundary (+3)',
        gwDate: '2026-03-10',
        bkDate: '2026-03-13',
        windowDays: 3,
        shouldMatch: true,
        expectedDiff: 3,
      },
      {
        name: 'windowDays + 1 does not match (+4)',
        gwDate: '2026-03-10',
        bkDate: '2026-03-14',
        windowDays: 3,
        shouldMatch: false,
        expectedDiff: 4,
      },
      {
        name: 'bank date before gateway date (-2)',
        gwDate: '2026-03-10',
        bkDate: '2026-03-08',
        windowDays: 3,
        shouldMatch: true,
        expectedDiff: 2,
      },
      {
        name: 'year boundary (2025-12-31 to 2026-01-02)',
        gwDate: '2025-12-31',
        bkDate: '2026-01-02',
        windowDays: 3,
        shouldMatch: true,
        expectedDiff: 2,
      },
      {
        name: 'leap day boundary (2028-02-28 to 2028-03-01)',
        gwDate: '2028-02-28',
        bkDate: '2028-03-01',
        windowDays: 2,
        shouldMatch: true,
        expectedDiff: 2,
      },
      {
        name: 'non-leap year (2026-02-28 to 2026-03-01 is 1 day)',
        gwDate: '2026-02-28',
        bkDate: '2026-03-01',
        windowDays: 1,
        shouldMatch: true,
        expectedDiff: 1,
      },
    ];

    for (const tc of cases) {
      const rules: RuleSet = {
        ...DEFAULT_RULE_SET,
        amountDate: { ...DEFAULT_RULE_SET.amountDate, windowDays: tc.windowDays },
      };
      const res = runAmountDateStage(
        [makeGw({ id: 'gw-1', valueDate: tc.gwDate }), makeBk({ id: 'bk-1', valueDate: tc.bkDate })],
        rules,
        new Set(),
        new Set(),
      );
      if (tc.shouldMatch) {
        expect(res.groups, tc.name).toHaveLength(1);
        expect(res.groups[0]!.stage, tc.name).toBe(2);
        expect(res.groups[0]!.ruleId, tc.name).toBe('stage2.amount_date_window');
        expect(res.groups[0]!.outcome, tc.name).toBe('MATCHED');
        expect(res.groups[0]!.evidence.dayDifference, tc.name).toBe(tc.expectedDiff);
      } else {
        expect(res.groups, tc.name).toHaveLength(0);
        expect(res.claimedIds.size, tc.name).toBe(0);
      }
    }
  });

  it('handles 2-to-1 ambiguity and chain case g1-b1, g2-b1 with g3 outside window', () => {
    const txs: EngineTransaction[] = [
      makeGw({ id: 'g1', valueDate: '2026-03-10' }),
      makeGw({ id: 'g2', valueDate: '2026-03-12' }),
      makeBk({ id: 'b1', valueDate: '2026-03-11' }),
      // g3 is 5 days from b1 (> windowDays 3), so not connected to b1
      makeGw({ id: 'g3', valueDate: '2026-03-16' }),
    ];

    const res = runAmountDateStage(txs, DEFAULT_RULE_SET, new Set(), new Set());
    expect(res.groups).toHaveLength(1);
    const grp = res.groups[0]!;
    expect(grp.outcome).toBe('AMBIGUOUS');
    expect(grp.members.map((m) => m.transactionId)).toEqual(['b1', 'g1', 'g2']);
    expect(res.claimedIds.size).toBe(0);
    expect(Array.from(res.ambiguousIds).sort()).toEqual(['b1', 'g1', 'g2']);
  });

  it('respects currency, direction, sameDirection=false, stage 1 exclusions, settlement rows, and one-sided buckets', () => {
    const txs: EngineTransaction[] = [
      // Stage 1 matched pair (even though amount/date also match)
      makeGw({ id: 's1-gw', reference: 'S1-REF', amountMinor: 11100n, grossMinor: 11100n }),
      makeBk({ id: 's1-bk', reference: 'S1-REF', amountMinor: 11100n }),
      // Different currency
      makeGw({ id: 'cur-gw', currency: 'INR', amountMinor: 22200n }),
      makeBk({ id: 'cur-bk', currency: 'USD', amountMinor: 22200n }),
      // Different direction
      makeGw({ id: 'dir-gw', direction: 'credit', amountMinor: 33300n }),
      makeBk({ id: 'dir-bk', direction: 'debit', kind: 'bank_debit', amountMinor: 33300n }),
      // Settlement row excluded
      makeGw({ id: 'set-gw', kind: 'settlement', amountMinor: 44400n }),
      makeBk({ id: 'set-bk', amountMinor: 44400n }),
      // One-sided bucket
      makeGw({ id: 'solo-gw', amountMinor: 55500n }),
    ];

    const resStrict = runEngine(txs, DEFAULT_RULE_SET, '2026-03-31');
    expect(resStrict.groups.filter((g) => g.stage <= 2)).toHaveLength(1);
    expect(resStrict.groups.find((g) => g.stage <= 2)!.stage).toBe(1);

    const rulesLooseDir: RuleSet = {
      ...DEFAULT_RULE_SET,
      amountDate: { ...DEFAULT_RULE_SET.amountDate, sameDirection: false },
    };
    const resLoose = runEngine(txs, rulesLooseDir, '2026-03-31');
    const stage12 = resLoose.groups.filter((g) => g.stage <= 2);
    expect(stage12).toHaveLength(2);
    expect(stage12[1]!.stage).toBe(2);
    expect(stage12[1]!.members.map((m) => m.transactionId).sort()).toEqual([
      'dir-bk',
      'dir-gw',
    ]);
  });

  it('matches naive all-pairs brute-force reference over 250 random cases and preserves invariants', () => {
    const rng = createMulberry32(777);
    for (let trial = 0; trial < 250; trial++) {
      const txs: EngineTransaction[] = [];
      const count = 24;
      for (let i = 0; i < count; i++) {
        const isGw = rng() < 0.5;
        const day = 1 + Math.floor(rng() * 14);
        const amount = BigInt(1000 + Math.floor(rng() * 4) * 1000);
        const direction = rng() < 0.7 ? 'credit' : 'debit';
        const dateStr = `2026-03-${String(day).padStart(2, '0')}`;
        txs.push({
          id: `${isGw ? 'gw' : 'bk'}-${trial}-${i}`,
          sourceKind: isGw ? 'gateway' : 'bank',
          kind: isGw
            ? direction === 'credit'
              ? 'payment'
              : 'refund'
            : direction === 'credit'
              ? 'bank_credit'
              : 'bank_debit',
          direction,
          reference: null,
          referenceAlt: null,
          settlementId: null,
          currency: 'INR',
          amountMinor: amount,
          grossMinor: isGw ? amount : null,
          feeMinor: null,
          taxMinor: null,
          netMinor: null,
          occurredAt: `${dateStr}T10:00:00.000Z`,
          valueDate: dateStr,
        });
      }

      const sameDirection = trial % 2 === 0;
      const rules: RuleSet = {
        ...DEFAULT_RULE_SET,
        amountDate: { windowDays: 3, sameDirection },
      };

      const res = runEngine(txs, rules, '2026-03-31');
      const ref = bruteForceStage2(txs, 3, sameDirection);

      const gotMatched = res.groups
        .filter((g) => g.stage === 2 && g.outcome === 'MATCHED')
        .map((g) => g.members.map((m) => m.transactionId).sort().join(','))
        .sort();
      const gotAmbiguous = res.groups
        .filter((g) => g.stage === 2 && g.outcome === 'AMBIGUOUS')
        .map((g) => g.members.map((m) => m.transactionId).sort().join(','))
        .sort();

      expect(gotMatched).toEqual(ref.matchedPairs);
      expect(gotAmbiguous).toEqual(ref.ambiguousSets);

      // Partition & shuffle-invariance
      expect(res.ownedBy.size).toBe(txs.length);
      expect(res.unclaimed).toHaveLength(0);
      const shuffled = [...txs].reverse();
      expect(serializeResult(runEngine(shuffled, rules, '2026-03-31'))).toBe(serializeResult(res));
    }
  });

  it('handles dense bucket of 5000 gateway and 5000 bank records without quadratic blowup', () => {
    const txs: EngineTransaction[] = [];
    for (let i = 0; i < 5000; i++) {
      const day = String(10 + (i % 3)).padStart(2, '0');
      txs.push(makeGw({ id: `dgw-${i}`, amountMinor: 999_00n, grossMinor: 999_00n, valueDate: `2026-03-${day}` }));
      txs.push(makeBk({ id: `dbk-${i}`, amountMinor: 999_00n, valueDate: `2026-03-${day}` }));
    }

    const res = runAmountDateStage(txs, DEFAULT_RULE_SET, new Set(), new Set());
    expect(res.groups).toHaveLength(1);
    expect(res.groups[0]!.outcome).toBe('AMBIGUOUS');
    expect(res.groups[0]!.members).toHaveLength(10_000);
    expect(res.ambiguousIds.size).toBe(10_000);
    expect(res.claimedIds.size).toBe(0);
  });
});

