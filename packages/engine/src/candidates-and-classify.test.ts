import { DEFAULT_RULE_SET, type RuleSet } from '@reconly/shared';
import { describe, expect, it } from 'vitest';
import {
  ENGINE_VERSION,
  levenshteinCodePoints,
  runCandidateSuggestionsStage,
  runEngine,
  scoreCandidatePair,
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
    feeMinor: 0n,
    taxMinor: 0n,
    netMinor: 100_000n,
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
      duplicateIds: Array.from(res.duplicateIds).sort(),
      reviewIds: Array.from(res.reviewIds).sort(),
      unclaimedIds: res.unclaimed.map((u) => u.id),
      summary: res.summary,
    },
    (_k, v) => (typeof v === 'bigint' ? v.toString() : v),
  );
}

describe('Duplicates, Stage 4 Candidates, and Stage 5 Classification', () => {
  it('exports ENGINE_VERSION', () => {
    expect(ENGINE_VERSION).toBe('1.0.0');
  });

  it('converts Stage 1 AMBIGUOUS with duplicate set to DUPLICATE keeping all members, and detects unclaimed duplicates', () => {
    const txs: EngineTransaction[] = [
      // Duplicate gateway with bank partner
      makeGw({ id: 'gw-d1', reference: 'DUP-1', amountMinor: 50_000n, grossMinor: 50_000n }),
      makeGw({ id: 'gw-d2', reference: 'DUP-1', amountMinor: 50_000n, grossMinor: 50_000n }),
      makeBk({ id: 'bk-d1', reference: 'DUP-1', amountMinor: 50_000n }),
      // Non-duplicate ambiguous (different amounts on same reference)
      makeGw({ id: 'gw-a1', reference: 'AMB-1', amountMinor: 60_000n, grossMinor: 60_000n }),
      makeGw({ id: 'gw-a2', reference: 'AMB-1', amountMinor: 61_000n, grossMinor: 61_000n }),
      makeBk({ id: 'bk-a1', reference: 'AMB-1', amountMinor: 60_000n }),
      // Unclaimed duplicate pair (no bank partner)
      makeGw({ id: 'gw-u1', reference: 'UNMATCHED-DUP', amountMinor: 70_000n, grossMinor: 70_000n }),
      makeGw({ id: 'gw-u2', reference: 'UNMATCHED-DUP', amountMinor: 70_000n, grossMinor: 70_000n }),
    ];

    const res = runEngine(txs, DEFAULT_RULE_SET, '2026-03-31');
    expect(res.ownedBy.size).toBe(txs.length);
    expect(res.unclaimed).toHaveLength(0);

    const dupGroups = res.groups.filter((g) => g.outcome === 'DUPLICATE');
    expect(dupGroups).toHaveLength(2);
    expect(dupGroups[0]!.members.map((m) => m.transactionId).sort()).toEqual([
      'bk-d1',
      'gw-d1',
      'gw-d2',
    ]);
    expect(dupGroups[1]!.members.map((m) => m.transactionId).sort()).toEqual([
      'gw-u1',
      'gw-u2',
    ]);

    const ambGroups = res.groups.filter((g) => g.outcome === 'AMBIGUOUS');
    expect(ambGroups).toHaveLength(1);
    expect(ambGroups[0]!.members.map((m) => m.transactionId).sort()).toEqual([
      'bk-a1',
      'gw-a1',
      'gw-a2',
    ]);
  });

  it('computes Levenshtein on Unicode code points and scores candidate components in isolation', () => {
    expect(levenshteinCodePoints('PAY-₹100', 'PAY-₹101')).toBe(1);
    expect(levenshteinCodePoints('😀a', '😀b')).toBe(1);

    const gw = makeGw({
      id: 'gw-1',
      reference: 'PAY-1000',
      amountMinor: 100_000n,
      grossMinor: 100_000n,
      valueDate: '2026-03-10',
    });
    const bk = makeBk({
      id: 'bk-1',
      reference: 'PAY-1009',
      amountMinor: 98_000n, // 200 bps diff -> amountScore = 10000 - 200*5 = 9000
      valueDate: '2026-03-17', // dayDiff 7 / (2*7=14) -> dateScore = 5000
    });
    const s = scoreCandidatePair(gw, bk, 0, 7, 7);
    expect(s.amountScore).toBe(9000);
    expect(s.dateScore).toBe(5000);
    expect(s.referenceScore).toBe(8750); // 1 - 1/8 = 8750
    // floor((5000*9000 + 2500*5000 + 2500*8750) / 10000) = 7937
    expect(s.totalScore).toBe(7937);

    // Dropped reference component when one side has no reference
    const bkNoRef = makeBk({
      id: 'bk-2',
      reference: null,
      amountMinor: 98_000n,
      valueDate: '2026-03-17',
    });
    const sNoRef = scoreCandidatePair(gw, bkNoRef, 0, 7, 7);
    expect(sNoRef.referenceScore).toBeNull();
    // floor((5000*9000 + 2500*5000) / 7500) = 7666
    expect(sNoRef.totalScore).toBe(7666);
  });

  it('respects minScore boundary, maxPerRecord cap, and component grouping in Stage 4', () => {
    const txs: EngineTransaction[] = [
      makeGw({ id: 'gw-1', amountMinor: 100_000n, grossMinor: 100_000n, valueDate: '2026-03-01' }),
      // 4 bank candidates with slightly different amounts (all within 20%, outside Stage 2 windowDays=3)
      makeBk({ id: 'bk-1', amountMinor: 99_500n, valueDate: '2026-03-06' }),
      makeBk({ id: 'bk-2', amountMinor: 99_400n, valueDate: '2026-03-06' }),
      makeBk({ id: 'bk-3', amountMinor: 99_300n, valueDate: '2026-03-06' }),
      makeBk({ id: 'bk-4', amountMinor: 99_200n, valueDate: '2026-03-06' }),
    ];

    const rules: RuleSet = {
      ...DEFAULT_RULE_SET,
      candidates: { maxPerRecord: 2, minScore: 6000 },
    };
    const res = runEngine(txs, rules, '2026-03-31');
    const reviewGroups = res.groups.filter((g) => g.outcome === 'REQUIRES_REVIEW');
    expect(reviewGroups).toHaveLength(1);
    // maxPerRecord=2 -> gw-1 + bk-1 + bk-2; bk-3 and bk-4 fall through to Stage 5 MISSING_IN_GATEWAY
    expect(reviewGroups[0]!.members.map((m) => m.transactionId).sort()).toEqual([
      'bk-1',
      'bk-2',
      'gw-1',
    ]);
    expect(res.summary.MISSING_IN_GATEWAY).toBe(2);
    expect(res.summary.REQUIRES_REVIEW).toBe(1);
  });

  it('classifies Stage 5 age boundaries, future_dated, settlementId grouping, refunds, and bank remainders', () => {
    const txs: EngineTransaction[] = [
      // age 3 (within expectedDays 3) -> PENDING_OR_DELAYED
      makeGw({ id: 'gw-exp', valueDate: '2026-03-28', amountMinor: 10_000n, grossMinor: 10_000n }),
      // age 7 (at maxDays 7) -> PENDING_OR_DELAYED
      makeGw({ id: 'gw-max', valueDate: '2026-03-24', amountMinor: 20_000n, grossMinor: 20_000n }),
      // age 8 (maxDays + 1) -> MISSING_IN_BANK
      makeGw({ id: 'gw-miss', valueDate: '2026-03-23', amountMinor: 30_000n, grossMinor: 30_000n }),
      // future dated -> age 0, flag future_dated
      makeGw({ id: 'gw-fut', valueDate: '2026-04-02', amountMinor: 40_000n, grossMinor: 40_000n }),
      // settlementId group with earliest date age 10 -> ONE MISSING_IN_BANK group
      makeGw({ id: 'gw-s1', settlementId: 'SET-UNM', valueDate: '2026-03-21', amountMinor: 50_000n, grossMinor: 50_000n, feeMinor: 1_000n, taxMinor: 0n }),
      makeGw({ id: 'gw-s2', settlementId: 'SET-UNM', valueDate: '2026-03-25', amountMinor: 60_000n, grossMinor: 60_000n, feeMinor: 1_000n, taxMinor: 0n }),
      // refund missing -> MISSING_IN_BANK with gross
      makeGw({ id: 'gw-ref', kind: 'refund', direction: 'debit', valueDate: '2026-03-10', amountMinor: 70_000n, grossMinor: 70_000n }),
      // unmatched bank -> MISSING_IN_GATEWAY
      makeBk({ id: 'bk-miss', valueDate: '2026-03-10', amountMinor: 80_000n }),
    ];

    const res = runEngine(txs, DEFAULT_RULE_SET, '2026-03-31');
    expect(res.ownedBy.size).toBe(txs.length);
    expect(res.unclaimed).toHaveLength(0);

    const byId = (id: string) => res.groups[res.ownedBy.get(id)!]!;
    expect(byId('gw-exp').outcome).toBe('PENDING_OR_DELAYED');
    expect(byId('gw-exp').evidence.withinExpected).toBe(true);

    expect(byId('gw-max').outcome).toBe('PENDING_OR_DELAYED');
    expect(byId('gw-max').evidence.withinExpected).toBe(false);

    expect(byId('gw-miss').outcome).toBe('MISSING_IN_BANK');

    expect(byId('gw-fut').outcome).toBe('PENDING_OR_DELAYED');
    expect(byId('gw-fut').evidence.ageDays).toBe(0);
    expect(byId('gw-fut').evidence.flags).toContain('future_dated');

    expect(byId('gw-s1').outcome).toBe('MISSING_IN_BANK');
    expect(byId('gw-s1').members.map((m) => m.transactionId).sort()).toEqual(['gw-s1', 'gw-s2']);
    expect(byId('gw-s1').expectedMinor).toBe(108_000n);

    expect(byId('gw-ref').outcome).toBe('MISSING_IN_BANK');
    expect(byId('gw-ref').expectedMinor).toBe(70_000n);

    expect(byId('bk-miss').outcome).toBe('MISSING_IN_GATEWAY');
    expect(byId('bk-miss').observedMinor).toBe(80_000n);
  });
});

describe('Stages 4 & 5 property & brute-force tests', () => {
  it('matches naive all-pairs candidate scorer over 200 random cases and enforces complete partition', () => {
    const rng = createMulberry32(2026);
    for (let trial = 0; trial < 200; trial++) {
      const txs: EngineTransaction[] = [];
      for (let i = 0; i < 18; i++) {
        const isGw = rng() < 0.5;
        const day = 1 + Math.floor(rng() * 25);
        const dateStr = `2026-03-${String(day).padStart(2, '0')}`;
        const amount = BigInt(10_000 + Math.floor(rng() * 2500));
        const ref = rng() < 0.5 ? `REF-${Math.floor(rng() * 6)}` : null;
        txs.push(
          isGw
            ? makeGw({
                id: `gw-${trial}-${i}`,
                reference: ref,
                amountMinor: amount,
                grossMinor: amount,
                valueDate: dateStr,
                occurredAt: `${dateStr}T10:00:00.000Z`,
              })
            : makeBk({
                id: `bk-${trial}-${i}`,
                reference: ref,
                amountMinor: amount,
                valueDate: dateStr,
                occurredAt: `${dateStr}T10:00:00.000Z`,
              }),
        );
      }

      // Compare Stage 4 candidate search vs naive all-pairs on this small input
      const s4 = runCandidateSuggestionsStage(txs, DEFAULT_RULE_SET, new Set());
      const naivePairs: string[] = [];
      const gws = txs.filter((t) => t.sourceKind === 'gateway');
      const bks = txs.filter((t) => t.sourceKind === 'bank');
      for (const g of gws) {
        const scored = [];
        for (const b of bks) {
          if (g.currency !== b.currency || g.direction !== b.direction) continue;
          const maxA = g.amountMinor > b.amountMinor ? g.amountMinor : b.amountMinor;
          const absD = g.amountMinor > b.amountMinor ? g.amountMinor - b.amountMinor : b.amountMinor - g.amountMinor;
          if (absD * 5n > maxA) continue;
          const gD = Number(g.valueDate.slice(8, 10));
          const bD = Number(b.valueDate.slice(8, 10));
          if (Math.abs(bD - gD) > 2 * DEFAULT_RULE_SET.delay.maxDays) continue;
          const s = scoreCandidatePair(g, b, gD, bD, DEFAULT_RULE_SET.delay.maxDays);
          expect(s.totalScore).toBeGreaterThanOrEqual(0);
          expect(s.totalScore).toBeLessThanOrEqual(10000);
          if (s.totalScore >= DEFAULT_RULE_SET.candidates.minScore) {
            scored.push(s);
          }
        }
        scored.sort((a, b) => (a.totalScore !== b.totalScore ? b.totalScore - a.totalScore : a.bankId < b.bankId ? -1 : 1));
        for (const p of scored.slice(0, DEFAULT_RULE_SET.candidates.maxPerRecord)) {
          naivePairs.push(`${p.gatewayId}|${p.bankId}|${p.totalScore}`);
        }
      }
      const gotPairs: string[] = [];
      for (const grp of s4.groups) {
        const pairs = grp.evidence.pairs as Array<{ gatewayId: string; bankId: string; totalScore: number }>;
        for (const p of pairs) {
          gotPairs.push(`${p.gatewayId}|${p.bankId}|${p.totalScore}`);
        }
      }
      expect(gotPairs.sort()).toEqual(naivePairs.sort());

      // Full 5-stage run invariants
      const res1 = runEngine(txs, DEFAULT_RULE_SET, '2026-03-31');
      const res2 = runEngine([...txs].reverse(), DEFAULT_RULE_SET, '2026-03-31');
      expect(serializeResult(res1)).toBe(serializeResult(res2));
      expect(res1.unclaimed).toHaveLength(0);
      expect(res1.ownedBy.size).toBe(txs.length);

      const seenMembers = new Set<string>();
      for (const g of res1.groups) {
        expect(g.observedMinor - g.expectedMinor).toBe(g.diffMinor);
        for (const m of g.members) {
          expect(seenMembers.has(m.transactionId)).toBe(false);
          seenMembers.add(m.transactionId);
        }
      }
      expect(seenMembers.size).toBe(txs.length);
    }
  });
});

