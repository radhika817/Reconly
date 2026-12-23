import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_RULE_SET, hashRuleSet, ruleSetSchema, type RuleSet } from '@reconly/shared';
import { describe, expect, it } from 'vitest';
import { runEngine, type EngineTransaction } from './index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (
      entry.endsWith('.ts') &&
      !entry.endsWith('.test.ts') &&
      entry !== 'bench.ts'
    ) {
      out.push(full);
    }
  }
  return out;
}

function makeTx(overrides: Partial<EngineTransaction> & { id: string }): EngineTransaction {
  return {
    sourceKind: 'gateway',
    kind: 'payment',
    direction: 'credit',
    reference: 'REF-1',
    referenceAlt: null,
    settlementId: null,
    currency: 'INR',
    amountMinor: 100_00n,
    grossMinor: 100_00n,
    feeMinor: 0n,
    taxMinor: 0n,
    netMinor: 100_00n,
    occurredAt: '2026-03-10T10:00:00.000Z',
    valueDate: '2026-03-10',
    ...overrides,
  };
}

function makeBankTx(overrides: Partial<EngineTransaction> & { id: string }): EngineTransaction {
  return makeTx({
    sourceKind: 'bank',
    kind: 'bank_credit',
    grossMinor: null,
    feeMinor: null,
    taxMinor: null,
    netMinor: null,
    ...overrides,
  });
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

function createMulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('Engine purity & ruleSet schema', () => {
  it('contains no non-deterministic or I/O APIs in engine source files', () => {
    const files = collectTsFiles(__dirname);
    expect(files.length).toBeGreaterThan(0);
    const forbidden = [
      /\bMath\.random\b/,
      /\bDate\.now\b/,
      /\bnew\s+Date\s*\(\s*\)/,
      /\bnode:fs\b/,
      /\bnode:http\b/,
      /\bparseFloat\b/,
    ];
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      for (const pattern of forbidden) {
        expect(content, `Forbidden ${pattern} in ${file}`).not.toMatch(pattern);
      }
    }
  });

  it('validates ruleSetSchema, delay bounds, and deterministic hashRuleSet', () => {
    expect(hashRuleSet(DEFAULT_RULE_SET)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashRuleSet(DEFAULT_RULE_SET)).toBe(hashRuleSet({ ...DEFAULT_RULE_SET }));

    const badDelay = ruleSetSchema.safeParse({
      ...DEFAULT_RULE_SET,
      delay: { expectedDays: 8, maxDays: 7 },
    });
    expect(badDelay.success).toBe(false);
  });
});

describe('Stage 1: exact_reference', () => {
  it('pairs exact match and handles fee/tax variants and tolerance', () => {
    const cases: Array<{
      name: string;
      gw: EngineTransaction;
      bk: EngineTransaction;
      toleranceMinor?: string;
      expectedOutcome: string;
      expectedComponents?: string[];
      expectedDiff: bigint;
    }> = [
        {
          name: 'clean exact match',
          gw: makeTx({ id: 'gw-1', reference: 'R1', amountMinor: 50000n, grossMinor: 50000n }),
          bk: makeBankTx({ id: 'bk-1', reference: 'R1', amountMinor: 50000n }),
          expectedOutcome: 'MATCHED',
          expectedDiff: 0n,
        },
        {
          name: 'fee + tax difference',
          gw: makeTx({
            id: 'gw-2',
            reference: 'R2',
            amountMinor: 10000n,
            grossMinor: 10000n,
            feeMinor: 200n,
            taxMinor: 36n,
          }),
          bk: makeBankTx({ id: 'bk-2', reference: 'R2', amountMinor: 9764n }),
          expectedOutcome: 'FEE_OR_TAX_DIFFERENCE',
          expectedComponents: ['fee', 'tax'],
          expectedDiff: -236n,
        },
        {
          name: 'fee only difference',
          gw: makeTx({
            id: 'gw-3',
            reference: 'R3',
            amountMinor: 10000n,
            grossMinor: 10000n,
            feeMinor: 200n,
            taxMinor: 36n,
          }),
          bk: makeBankTx({ id: 'bk-3', reference: 'R3', amountMinor: 9800n }),
          expectedOutcome: 'FEE_OR_TAX_DIFFERENCE',
          expectedComponents: ['fee'],
          expectedDiff: -200n,
        },
        {
          name: 'tax only difference',
          gw: makeTx({
            id: 'gw-4',
            reference: 'R4',
            amountMinor: 10000n,
            grossMinor: 10000n,
            feeMinor: 200n,
            taxMinor: 36n,
          }),
          bk: makeBankTx({ id: 'bk-4', reference: 'R4', amountMinor: 9964n }),
          expectedOutcome: 'FEE_OR_TAX_DIFFERENCE',
          expectedComponents: ['tax'],
          expectedDiff: -36n,
        },
        {
          name: 'fee + tax within toleranceMinor',
          gw: makeTx({
            id: 'gw-5',
            reference: 'R5',
            amountMinor: 10000n,
            grossMinor: 10000n,
            feeMinor: 200n,
            taxMinor: 36n,
          }),
          bk: makeBankTx({ id: 'bk-5', reference: 'R5', amountMinor: 9766n }),
          toleranceMinor: '2',
          expectedOutcome: 'FEE_OR_TAX_DIFFERENCE',
          expectedComponents: ['fee', 'tax'],
          expectedDiff: -234n,
        },
        {
          name: 'amount mismatch with negative diff',
          gw: makeTx({
            id: 'gw-6',
            reference: 'R6',
            amountMinor: 10000n,
            grossMinor: 10000n,
            feeMinor: 200n,
            taxMinor: 36n,
          }),
          bk: makeBankTx({ id: 'bk-6', reference: 'R6', amountMinor: 9000n }),
          expectedOutcome: 'AMOUNT_MISMATCH',
          expectedDiff: -1000n,
        },
        {
          name: 'amount mismatch with positive diff',
          gw: makeTx({
            id: 'gw-7',
            reference: 'R7',
            amountMinor: 10000n,
            grossMinor: 10000n,
          }),
          bk: makeBankTx({ id: 'bk-7', reference: 'R7', amountMinor: 10500n }),
          expectedOutcome: 'AMOUNT_MISMATCH',
          expectedDiff: 500n,
        },
      ];

    for (const tc of cases) {
      const rules: RuleSet = {
        ...DEFAULT_RULE_SET,
        feeAware: {
          ...DEFAULT_RULE_SET.feeAware,
          toleranceMinor: tc.toleranceMinor ?? '0',
        },
      };
      const res = runEngine([tc.gw, tc.bk], rules, '2026-03-31');
      expect(res.groups, tc.name).toHaveLength(1);
      const grp = res.groups[0]!;
      expect(grp.outcome, tc.name).toBe(tc.expectedOutcome);
      expect(grp.diffMinor, tc.name).toBe(tc.expectedDiff);
      expect(grp.observedMinor - grp.expectedMinor, tc.name).toBe(grp.diffMinor);
      if (tc.expectedComponents) {
        expect(grp.evidence.components, tc.name).toEqual(tc.expectedComponents);
      }
      expect(res.claimedIds.has(tc.gw.id)).toBe(true);
      expect(res.claimedIds.has(tc.bk.id)).toBe(true);
    }
  });

  it('does not pair direction mismatch, currency mismatch, null references, or settlement rows', () => {
    const txs: EngineTransaction[] = [
      // Direction mismatch
      makeTx({ id: 'gw-dir', reference: 'REF-DIR', direction: 'credit' }),
      makeBankTx({ id: 'bk-dir', reference: 'REF-DIR', direction: 'debit', kind: 'bank_debit' }),
      // Currency mismatch
      makeTx({ id: 'gw-cur', reference: 'REF-CUR', currency: 'INR' }),
      makeBankTx({ id: 'bk-cur', reference: 'REF-CUR', currency: 'USD' }),
      // Null references (distinct amounts so Stage 2 also leaves them unclaimed)
      makeTx({ id: 'gw-null', reference: null, amountMinor: 300_00n, grossMinor: 300_00n }),
      makeBankTx({ id: 'bk-null', reference: null, amountMinor: 301_00n }),
      // Settlement row
      makeTx({ id: 'gw-set', kind: 'settlement', reference: 'SET-1', amountMinor: 400_00n, grossMinor: 400_00n }),
      makeBankTx({ id: 'bk-set', reference: 'SET-1', amountMinor: 400_00n }),
    ];

    const res = runEngine(txs, DEFAULT_RULE_SET, '2026-03-31');
    expect(res.groups).toHaveLength(0);
    expect(res.claimedIds.size).toBe(0);
    expect(res.unclaimed).toHaveLength(txs.length);
  });

  it('pairs via referenceAlt after reference-to-reference pass', () => {
    const txs: EngineTransaction[] = [
      makeTx({ id: 'gw-1', reference: 'ORD-PRIMARY', referenceAlt: 'ORD-ALT-1' }),
      makeBankTx({ id: 'bk-1', reference: 'ORD-ALT-1', referenceAlt: null }),
      makeTx({ id: 'gw-2', reference: 'PAY-2', referenceAlt: null }),
      makeBankTx({ id: 'bk-2', reference: 'BANK-REF', referenceAlt: 'PAY-2' }),
    ];

    const res = runEngine(txs, DEFAULT_RULE_SET, '2026-03-31');
    expect(res.groups).toHaveLength(2);
    expect(res.groups.every((g) => g.outcome === 'MATCHED')).toBe(true);
    expect(res.groups[0]!.evidence.matchedField).toBe('reference_alt');
    expect(res.claimedIds.size).toBe(4);
  });

  it('emits ONE AMBIGUOUS group when either side has > 1 candidate and withholds all from later passes', () => {
    const txs: EngineTransaction[] = [
      makeTx({ id: 'gw-dup-1', reference: 'DUP-REF', referenceAlt: 'ALT-UNIQ' }),
      makeTx({ id: 'gw-dup-2', reference: 'DUP-REF', referenceAlt: null }),
      makeBankTx({ id: 'bk-1', reference: 'DUP-REF' }),
      // Even though gw-dup-1 has ALT-UNIQ matching bk-alt, it was marked ambiguous so withheld!
      makeBankTx({ id: 'bk-alt', reference: 'ALT-UNIQ' }),
    ];

    const res = runEngine(txs, DEFAULT_RULE_SET, '2026-03-31');
    expect(res.groups).toHaveLength(1);
    const grp = res.groups[0]!;
    expect(grp.outcome).toBe('AMBIGUOUS');
    expect(grp.members.map((m) => m.transactionId)).toEqual(['bk-1', 'gw-dup-1', 'gw-dup-2']);
    expect(grp.members.every((m) => m.role === 'candidate')).toBe(true);
    expect(res.claimedIds.size).toBe(0);
    expect(Array.from(res.ambiguousIds).sort()).toEqual(['bk-1', 'gw-dup-1', 'gw-dup-2']);
    expect(res.unclaimed.map((u) => u.id)).toEqual(['bk-alt']);
  });

  it('produces identical output regardless of input order', () => {
    const txs: EngineTransaction[] = [
      makeTx({ id: 'gw-1', reference: 'R1', occurredAt: '2026-03-10T10:00:00.000Z' }),
      makeBankTx({ id: 'bk-1', reference: 'R1', occurredAt: '2026-03-10T12:00:00.000Z' }),
      makeTx({ id: 'gw-2', reference: 'R2', occurredAt: '2026-03-11T10:00:00.000Z', amountMinor: 500n, grossMinor: 500n }),
      makeBankTx({ id: 'bk-2', reference: 'R2', occurredAt: '2026-03-11T11:00:00.000Z', amountMinor: 400n }),
    ];

    const a = serializeResult(runEngine(txs, DEFAULT_RULE_SET, '2026-03-31'));
    const b = serializeResult(runEngine([...txs].reverse(), DEFAULT_RULE_SET, '2026-03-31'));
    expect(a).toBe(b);
  });
});

describe('Stage 1 property tests (seeded PRNG)', () => {
  it('satisfies partition, single-claim, BigInt diff, and shuffle-invariance over 50 trials', () => {
    const rng = createMulberry32(42);
    for (let trial = 0; trial < 50; trial++) {
      const txs: EngineTransaction[] = [];
      const count = 40;
      for (let i = 0; i < count; i++) {
        const isGw = rng() < 0.5;
        const refIdx = Math.floor(rng() * 15);
        const ref = rng() < 0.15 ? null : `REF-${refIdx}`;
        const refAlt = rng() < 0.2 ? `ALT-${Math.floor(rng() * 10)}` : null;
        const amount = BigInt(100 + Math.floor(rng() * 5000));
        const direction = rng() < 0.8 ? 'credit' : 'debit';
        txs.push({
          id: `${isGw ? 'gw' : 'bk'}-${trial}-${i}`,
          sourceKind: isGw ? 'gateway' : 'bank',
          kind: isGw ? (direction === 'credit' ? 'payment' : 'refund') : (direction === 'credit' ? 'bank_credit' : 'bank_debit'),
          direction,
          reference: ref,
          referenceAlt: refAlt,
          settlementId: null,
          currency: 'INR',
          amountMinor: amount,
          grossMinor: isGw ? amount : null,
          feeMinor: isGw ? 10n : null,
          taxMinor: isGw ? 2n : null,
          netMinor: isGw ? amount - 12n : null,
          occurredAt: `2026-03-${String(1 + (i % 28)).padStart(2, '0')}T10:00:00.000Z`,
          valueDate: `2026-03-${String(1 + (i % 28)).padStart(2, '0')}`,
        });
      }

      const res1 = runEngine(txs, DEFAULT_RULE_SET, '2026-03-31');
      const res2 = runEngine(txs, DEFAULT_RULE_SET, '2026-03-31');
      expect(serializeResult(res1)).toBe(serializeResult(res2));

      // Shuffled input
      const shuffled = [...txs];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = shuffled[i]!;
        shuffled[i] = shuffled[j]!;
        shuffled[j] = tmp;
      }
      const resShuffled = runEngine(shuffled, DEFAULT_RULE_SET, '2026-03-31');
      expect(serializeResult(resShuffled)).toBe(serializeResult(res1));

      // Partition invariant
      expect(res1.claimedIds.size + res1.ambiguousIds.size + res1.unclaimed.length).toBe(txs.length);
      for (const id of res1.claimedIds) {
        expect(res1.ambiguousIds.has(id)).toBe(false);
      }

      // No record claimed twice & diff == observed - expected
      const seenClaimed = new Set<string>();
      for (const g of res1.groups) {
        expect(g.observedMinor - g.expectedMinor).toBe(g.diffMinor);
        if (g.outcome !== 'AMBIGUOUS') {
          for (const m of g.members) {
            expect(seenClaimed.has(m.transactionId)).toBe(false);
            seenClaimed.add(m.transactionId);
          }
        }
      }
    }
  });
});

