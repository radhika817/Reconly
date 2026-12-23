import type { ExactReferenceField, RuleSet } from '@reconly/shared';
import type { EngineTransaction, MatchGroup } from '../types.js';

function absBigInt(value: bigint): bigint {
  return value < 0n ? -value : value;
}

function classifyPair(
  gw: EngineTransaction,
  bk: EngineTransaction,
  matchedField: ExactReferenceField,
  reference: string,
  toleranceMinor: bigint,
): MatchGroup {
  const expectedMinor = gw.grossMinor ?? gw.amountMinor;
  const observedMinor = bk.amountMinor;
  const diffMinor = observedMinor - expectedMinor;

  const baseEvidence: Record<string, unknown> = {
    matchedField,
    reference,
    currency: gw.currency,
    direction: gw.direction,
  };

  if (observedMinor === expectedMinor) {
    return {
      outcome: 'MATCHED',
      ruleId: 'stage1.exact_reference',
      stage: 1,
      members: [
        { transactionId: gw.id, role: 'gateway' },
        { transactionId: bk.id, role: 'bank' },
      ],
      expectedMinor,
      observedMinor,
      diffMinor: 0n,
      evidence: {
        ...baseEvidence,
        components: [],
      },
      confidenceClass: 'high',
    };
  }

  if (gw.grossMinor !== null && (gw.feeMinor !== null || gw.taxMinor !== null)) {
    const fee = gw.feeMinor ?? 0n;
    const tax = gw.taxMinor ?? 0n;
    const withinTol = (target: bigint) => absBigInt(observedMinor - target) <= toleranceMinor;

    let components: string[] | null = null;
    if (gw.feeMinor !== null && gw.taxMinor !== null && withinTol(gw.grossMinor - fee - tax)) {
      components = ['fee', 'tax'];
    } else if (gw.feeMinor !== null && fee > 0n && withinTol(gw.grossMinor - fee)) {
      components = ['fee'];
    } else if (gw.taxMinor !== null && tax > 0n && withinTol(gw.grossMinor - tax)) {
      components = ['tax'];
    }

    if (components !== null) {
      return {
        outcome: 'FEE_OR_TAX_DIFFERENCE',
        ruleId: 'stage1.exact_reference',
        stage: 1,
        members: [
          { transactionId: gw.id, role: 'gateway' },
          { transactionId: bk.id, role: 'bank' },
        ],
        expectedMinor,
        observedMinor,
        diffMinor,
        evidence: {
          ...baseEvidence,
          components,
          grossMinor: gw.grossMinor.toString(),
          feeMinor: gw.feeMinor?.toString() ?? null,
          taxMinor: gw.taxMinor?.toString() ?? null,
          toleranceMinor: toleranceMinor.toString(),
        },
        confidenceClass: 'high',
      };
    }
  }

  return {
    outcome: 'AMOUNT_MISMATCH',
    ruleId: 'stage1.exact_reference',
    stage: 1,
    members: [
      { transactionId: gw.id, role: 'gateway' },
      { transactionId: bk.id, role: 'bank' },
    ],
    expectedMinor,
    observedMinor,
    diffMinor,
    evidence: {
      ...baseEvidence,
      components: [],
    },
    confidenceClass: 'high',
  };
}

function buildAmbiguousGroup(
  gwList: EngineTransaction[],
  bkList: EngineTransaction[],
  matchedField: ExactReferenceField,
  reference: string,
): MatchGroup {
  const members = [...gwList, ...bkList]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((tx) => ({ transactionId: tx.id, role: 'candidate' as const }));

  return {
    outcome: 'AMBIGUOUS',
    ruleId: 'stage1.exact_reference',
    stage: 1,
    members,
    expectedMinor: 0n,
    observedMinor: 0n,
    diffMinor: 0n,
    evidence: {
      matchedField,
      reference,
      currency: gwList[0]!.currency,
      direction: gwList[0]!.direction,
      gatewayCount: gwList.length,
      bankCount: bkList.length,
    },
    confidenceClass: 'low',
  };
}

export interface Stage1Output {
  groups: MatchGroup[];
  claimedIds: Set<string>;
  ambiguousIds: Set<string>;
}

interface IndexedEntry {
  tx: EngineTransaction;
  fromAlt: boolean;
}

export function runExactReferenceStage(
  sortedTransactions: readonly EngineTransaction[],
  ruleSet: RuleSet,
): Stage1Output {
  const toleranceMinor = BigInt(ruleSet.feeAware.toleranceMinor);
  const groups: MatchGroup[] = [];
  const claimedIds = new Set<string>();
  const ambiguousIds = new Set<string>();
  const txOrderIndex = new Map<string, number>();

  sortedTransactions.forEach((tx, idx) => {
    txOrderIndex.set(tx.id, idx);
  });

  const isEligible = (tx: EngineTransaction) =>
    tx.kind !== 'settlement' && !claimedIds.has(tx.id) && !ambiguousIds.has(tx.id);

  for (const field of ruleSet.exactReference.fields) {
    const gwMap = new Map<string, IndexedEntry[]>();
    const bkMap = new Map<string, IndexedEntry[]>();

    const addEntry = (
      map: Map<string, IndexedEntry[]>,
      key: string,
      entry: IndexedEntry,
    ) => {
      let arr = map.get(key);
      if (!arr) {
        arr = [];
        map.set(key, arr);
      }
      if (!arr.some((e) => e.tx.id === entry.tx.id)) {
        arr.push(entry);
      }
    };

    for (const tx of sortedTransactions) {
      if (!isEligible(tx)) continue;
      const targetMap = tx.sourceKind === 'gateway' ? gwMap : bkMap;

      if (field === 'reference') {
        if (tx.reference !== null && tx.reference !== '') {
          const key = `${tx.currency}\u001f${tx.direction}\u001f${tx.reference}`;
          addEntry(targetMap, key, { tx, fromAlt: false });
        }
      } else {
        // reference_alt pass: index both reference and referenceAlt, requiring at least one alt side
        if (tx.reference !== null && tx.reference !== '') {
          const key = `${tx.currency}\u001f${tx.direction}\u001f${tx.reference}`;
          addEntry(targetMap, key, { tx, fromAlt: false });
        }
        if (tx.referenceAlt !== null && tx.referenceAlt !== '') {
          const key = `${tx.currency}\u001f${tx.direction}\u001f${tx.referenceAlt}`;
          addEntry(targetMap, key, { tx, fromAlt: true });
        }
      }
    }

    const commonKeys = Array.from(gwMap.keys())
      .filter((k) => bkMap.has(k))
      .sort();

    for (const key of commonKeys) {
      const gwEntries = gwMap.get(key)!.filter((e) => isEligible(e.tx));
      const bkEntries = bkMap.get(key)!.filter((e) => isEligible(e.tx));
      if (gwEntries.length === 0 || bkEntries.length === 0) continue;

      if (field === 'reference_alt') {
        const hasAlt =
          gwEntries.some((e) => e.fromAlt) || bkEntries.some((e) => e.fromAlt);
        if (!hasAlt) continue;
      }

      const ref = key.split('\u001f')[2]!;
      const gwList = gwEntries.map((e) => e.tx);
      const bkList = bkEntries.map((e) => e.tx);

      if (gwList.length === 1 && bkList.length === 1) {
        const gw = gwList[0]!;
        const bk = bkList[0]!;
        groups.push(classifyPair(gw, bk, field, ref, toleranceMinor));
        claimedIds.add(gw.id);
        claimedIds.add(bk.id);
      } else {
        groups.push(buildAmbiguousGroup(gwList, bkList, field, ref));
        for (const tx of gwList) ambiguousIds.add(tx.id);
        for (const tx of bkList) ambiguousIds.add(tx.id);
      }
    }
  }

  // Deterministic group order: earliest member in sortedTransactions, then member IDs
  groups.sort((a, b) => {
    const aMin = Math.min(...a.members.map((m) => txOrderIndex.get(m.transactionId) ?? 0));
    const bMin = Math.min(...b.members.map((m) => txOrderIndex.get(m.transactionId) ?? 0));
    if (aMin !== bMin) return aMin - bMin;
    const aId = a.members[0]?.transactionId ?? '';
    const bId = b.members[0]?.transactionId ?? '';
    return aId < bId ? -1 : aId > bId ? 1 : 0;
  });

  return { groups, claimedIds, ambiguousIds };
}

