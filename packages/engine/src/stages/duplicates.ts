import type { EngineTransaction, MatchGroup } from '../types.js';

function duplicateKeyFor(tx: EngineTransaction): string | null {
  if (tx.reference === null || tx.reference === '') return null;
  return `${tx.sourceKind}\u001f${tx.currency}\u001f${tx.direction}\u001f${tx.reference}\u001f${tx.amountMinor.toString()}`;
}

function computeGroupAmounts(members: readonly EngineTransaction[]): {
  expectedMinor: bigint;
  observedMinor: bigint;
  diffMinor: bigint;
} {
  const gw = members.find((m) => m.sourceKind === 'gateway');
  const bk = members.find((m) => m.sourceKind === 'bank');
  const expectedMinor = gw ? (gw.grossMinor ?? gw.amountMinor) : 0n;
  const observedMinor = bk ? bk.amountMinor : 0n;
  return {
    expectedMinor,
    observedMinor,
    diffMinor: observedMinor - expectedMinor,
  };
}

export interface DuplicatePostPassOutput {
  groups: MatchGroup[];
  ambiguousIds: Set<string>;
  duplicateIds: Set<string>;
}

/**
 * Post-pass after Stage 1: converts any Stage 1 AMBIGUOUS group that contains a
 * duplicate set `(sourceKind, currency, direction, reference, amountMinor)` into
 * ONE `DUPLICATE` group keeping ALL members of that group.
 */
export function convertAmbiguousDuplicates(
  stage1Groups: readonly MatchGroup[],
  txById: ReadonlyMap<string, EngineTransaction>,
): DuplicatePostPassOutput {
  const groups: MatchGroup[] = [];
  const ambiguousIds = new Set<string>();
  const duplicateIds = new Set<string>();

  for (const grp of stage1Groups) {
    if (grp.outcome !== 'AMBIGUOUS') {
      groups.push(grp);
      continue;
    }

    const members = grp.members.map((m) => txById.get(m.transactionId)!);
    const byKey = new Map<string, EngineTransaction[]>();
    for (const tx of members) {
      const k = duplicateKeyFor(tx);
      if (!k) continue;
      let arr = byKey.get(k);
      if (!arr) {
        arr = [];
        byKey.set(k, arr);
      }
      arr.push(tx);
    }

    const dupEntries = Array.from(byKey.entries())
      .filter(([, list]) => list.length >= 2)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

    if (dupEntries.length > 0) {
      const [firstKey, firstList] = dupEntries[0]!;
      const dupMemberIds = firstList
        .map((t) => t.id)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const { expectedMinor, observedMinor, diffMinor } = computeGroupAmounts(members);

      groups.push({
        outcome: 'DUPLICATE',
        ruleId: 'stage5.duplicate',
        stage: 5,
        members: grp.members,
        expectedMinor,
        observedMinor,
        diffMinor,
        evidence: {
          duplicateKey: firstKey,
          duplicateIds: dupMemberIds,
          fromStage1Ambiguous: true,
        },
        confidenceClass: 'high',
      });
      for (const m of grp.members) {
        duplicateIds.add(m.transactionId);
      }
    } else {
      groups.push(grp);
      for (const m of grp.members) {
        ambiguousIds.add(m.transactionId);
      }
    }
  }

  return { groups, ambiguousIds, duplicateIds };
}

export interface UnclaimedDuplicatesOutput {
  groups: MatchGroup[];
  duplicateIds: Set<string>;
}

/**
 * Detects duplicate sets `(sourceKind, currency, direction, reference, amountMinor)`
 * among records still unclaimed after Stage 3.
 */
export function detectUnclaimedDuplicates(
  sortedTransactions: readonly EngineTransaction[],
  priorOwnedIds: ReadonlySet<string>,
): UnclaimedDuplicatesOutput {
  const byKey = new Map<string, EngineTransaction[]>();

  for (const tx of sortedTransactions) {
    if (priorOwnedIds.has(tx.id)) continue;
    const key = duplicateKeyFor(tx);
    if (!key) continue;
    let arr = byKey.get(key);
    if (!arr) {
      arr = [];
      byKey.set(key, arr);
    }
    arr.push(tx);
  }

  const groups: MatchGroup[] = [];
  const duplicateIds = new Set<string>();

  const dupKeys = Array.from(byKey.keys())
    .filter((k) => byKey.get(k)!.length >= 2)
    .sort();

  for (const key of dupKeys) {
    const list = byKey.get(key)!;
    const sortedMembers = [...list].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const first = sortedMembers[0]!;
    const expectedMinor = first.sourceKind === 'gateway' ? (first.grossMinor ?? first.amountMinor) : 0n;
    const observedMinor = first.sourceKind === 'bank' ? first.amountMinor : 0n;

    groups.push({
      outcome: 'DUPLICATE',
      ruleId: 'stage5.duplicate',
      stage: 5,
      members: sortedMembers.map((tx) => ({
        transactionId: tx.id,
        role: 'candidate' as const,
      })),
      expectedMinor,
      observedMinor,
      diffMinor: observedMinor - expectedMinor,
      evidence: {
        duplicateKey: key,
        duplicateIds: sortedMembers.map((t) => t.id),
        fromStage1Ambiguous: false,
      },
      confidenceClass: 'high',
    });

    for (const tx of sortedMembers) {
      duplicateIds.add(tx.id);
    }
  }

  return { groups, duplicateIds };
}

