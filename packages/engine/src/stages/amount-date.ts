import type { RuleSet } from '@reconly/shared';
import type { EngineTransaction, MatchGroup, MatchRuleId } from '../types.js';

/**
 * Converts a YYYY-MM-DD civil date string to integer days since 1970-01-01
 * using Howard Hinnant's calendar-to-days algorithm (pure integer math, no Date).
 */
export function civilDateToDays(isoDate: string): number {
  const y0 = Number(isoDate.slice(0, 4));
  const m = Number(isoDate.slice(5, 7));
  const d = Number(isoDate.slice(8, 10));
  const y = m <= 2 ? y0 - 1 : y0;
  const era = Math.floor(y >= 0 ? y / 400 : (y - 399) / 400);
  const yoe = y - era * 400; // [0, 399]
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1; // [0, 365]
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy; // [0, 146096]
  return era * 146097 + doe - 719468;
}

export class DisjointSet {
  private parent: Int32Array;
  private size: Int32Array;

  constructor(n: number) {
    this.parent = new Int32Array(n);
    this.size = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      this.parent[i] = i;
      this.size[i] = 1;
    }
  }

  find(x: number): number {
    let root = x;
    while (this.parent[root]! !== root) {
      root = this.parent[root]!;
    }
    let curr = x;
    while (curr !== root) {
      const next = this.parent[curr]!;
      this.parent[curr] = root;
      curr = next;
    }
    return root;
  }

  union(a: number, b: number): void {
    let ra = this.find(a);
    let rb = this.find(b);
    if (ra === rb) return;
    if (this.size[ra]! < this.size[rb]!) {
      const tmp = ra;
      ra = rb;
      rb = tmp;
    }
    this.parent[rb] = ra;
    this.size[ra] = this.size[ra]! + this.size[rb]!;
  }
}

export interface Stage2Output {
  groups: MatchGroup[];
  claimedIds: Set<string>;
  ambiguousIds: Set<string>;
}

interface IndexedTx {
  tx: EngineTransaction;
  day: number;
  matchAmount: bigint;
}

export interface AmountDateWindowParams {
  sortedTransactions: readonly EngineTransaction[];
  priorClaimedIds: ReadonlySet<string>;
  priorAmbiguousIds: ReadonlySet<string>;
  windowDays: number;
  sameDirection: boolean;
  gatewayFilter: (tx: EngineTransaction) => boolean;
  bankFilter: (tx: EngineTransaction) => boolean;
  gatewayAmountSelector: (tx: EngineTransaction) => bigint;
  toleranceMinor: bigint;
  stage: 2 | 3;
  ruleId: Extract<MatchRuleId, 'stage2.amount_date_window' | 'stage3.fee_aware_single'>;
  confidenceClass: 'medium' | 'high';
  buildEvidenceExtra?: (
    gw: EngineTransaction,
    bk: EngineTransaction,
    expectedMinor: bigint,
  ) => Record<string, unknown>;
}

/**
 * Shared bipartite connected-component matcher for amount + symmetric date window.
 *
 * - When `toleranceMinor === 0n`, buckets by `(currency, [direction,] amountMinor)` and
 *   computes connected components in O(n log n) via two-pointer sliding window +
 *   interval-based union-find (zero quadratic pair materialization).
 * - When `toleranceMinor > 0n`, buckets by `(currency, [direction])` and sweeps a
 *   two-pointer amount window `[target - tol, target + tol]` before checking `windowDays`.
 */
export function runAmountDateWindowMatch(params: AmountDateWindowParams): Stage2Output {
  const {
    sortedTransactions,
    priorClaimedIds,
    priorAmbiguousIds,
    windowDays,
    sameDirection,
    gatewayFilter,
    bankFilter,
    gatewayAmountSelector,
    toleranceMinor,
    stage,
    ruleId,
    confidenceClass,
    buildEvidenceExtra,
  } = params;

  const groups: MatchGroup[] = [];
  const claimedIds = new Set<string>();
  const ambiguousIds = new Set<string>();
  const txOrderIndex = new Map<string, number>();

  sortedTransactions.forEach((tx, idx) => {
    txOrderIndex.set(tx.id, idx);
  });

  const gwBuckets = new Map<string, IndexedTx[]>();
  const bkBuckets = new Map<string, IndexedTx[]>();

  for (const tx of sortedTransactions) {
    if (priorClaimedIds.has(tx.id) || priorAmbiguousIds.has(tx.id)) continue;

    let matchAmount: bigint;
    if (tx.sourceKind === 'gateway') {
      if (!gatewayFilter(tx)) continue;
      matchAmount = gatewayAmountSelector(tx);
    } else {
      if (!bankFilter(tx)) continue;
      matchAmount = tx.amountMinor;
    }

    const dirPart = sameDirection ? `\u001f${tx.direction}` : '';
    const bucketKey =
      toleranceMinor === 0n
        ? `${tx.currency}${dirPart}\u001f${matchAmount.toString()}`
        : `${tx.currency}${dirPart}`;

    const entry: IndexedTx = {
      tx,
      day: civilDateToDays(tx.valueDate),
      matchAmount,
    };
    const map = tx.sourceKind === 'gateway' ? gwBuckets : bkBuckets;
    let list = map.get(bucketKey);
    if (!list) {
      list = [];
      map.set(bucketKey, list);
    }
    list.push(entry);
  }

  const commonBucketKeys = Array.from(gwBuckets.keys())
    .filter((k) => bkBuckets.has(k))
    .sort();

  const compareByDay = (a: IndexedTx, b: IndexedTx) => {
    if (a.day !== b.day) return a.day - b.day;
    return a.tx.id < b.tx.id ? -1 : a.tx.id > b.tx.id ? 1 : 0;
  };

  const compareByAmount = (a: IndexedTx, b: IndexedTx) => {
    if (a.matchAmount < b.matchAmount) return -1;
    if (a.matchAmount > b.matchAmount) return 1;
    return compareByDay(a, b);
  };

  for (const bucketKey of commonBucketKeys) {
    const gwList = gwBuckets.get(bucketKey)!;
    const bkList = bkBuckets.get(bucketKey)!;
    const nG = gwList.length;
    const nB = bkList.length;
    const dsu = new DisjointSet(nG + nB);

    if (toleranceMinor === 0n) {
      gwList.sort(compareByDay);
      bkList.sort(compareByDay);

      let lo = 0;
      let hi = -1;
      let maxMergedBk = -1;

      for (let i = 0; i < nG; i++) {
        const gDay = gwList[i]!.day;
        const minDay = gDay - windowDays;
        const maxDay = gDay + windowDays;

        while (lo < nB && bkList[lo]!.day < minDay) {
          lo++;
        }
        if (hi < lo - 1) {
          hi = lo - 1;
        }
        while (hi + 1 < nB && bkList[hi + 1]!.day <= maxDay) {
          hi++;
        }

        if (lo <= hi) {
          dsu.union(i, nG + lo);
          let j = lo > maxMergedBk ? lo : maxMergedBk;
          while (j < hi) {
            dsu.union(nG + j, nG + j + 1);
            j++;
          }
          if (hi > maxMergedBk) {
            maxMergedBk = hi;
          }
        }
      }
    } else {
      gwList.sort(compareByAmount);
      bkList.sort(compareByAmount);

      let lo = 0;
      let hi = -1;

      for (let i = 0; i < nG; i++) {
        const g = gwList[i]!;
        const minAmt = g.matchAmount - toleranceMinor;
        const maxAmt = g.matchAmount + toleranceMinor;

        while (lo < nB && bkList[lo]!.matchAmount < minAmt) {
          lo++;
        }
        if (hi < lo - 1) {
          hi = lo - 1;
        }
        while (hi + 1 < nB && bkList[hi + 1]!.matchAmount <= maxAmt) {
          hi++;
        }

        for (let j = lo; j <= hi; j++) {
          if (Math.abs(bkList[j]!.day - g.day) <= windowDays) {
            dsu.union(i, nG + j);
          }
        }
      }
    }

    const compGw = new Map<number, IndexedTx[]>();
    const compBk = new Map<number, IndexedTx[]>();

    for (let i = 0; i < nG; i++) {
      const root = dsu.find(i);
      let arr = compGw.get(root);
      if (!arr) {
        arr = [];
        compGw.set(root, arr);
      }
      arr.push(gwList[i]!);
    }

    for (let j = 0; j < nB; j++) {
      const root = dsu.find(nG + j);
      let arr = compBk.get(root);
      if (!arr) {
        arr = [];
        compBk.set(root, arr);
      }
      arr.push(bkList[j]!);
    }

    const roots = Array.from(compGw.keys())
      .filter((r) => compBk.has(r))
      .sort((a, b) => a - b);

    for (const root of roots) {
      const gws = compGw.get(root)!;
      const bks = compBk.get(root)!;

      if (gws.length === 1 && bks.length === 1) {
        const gw = gws[0]!;
        const bk = bks[0]!;
        const dayDiff = Math.abs(bk.day - gw.day);
        const expectedMinor = gw.matchAmount;
        const observedMinor = bk.tx.amountMinor;
        const extra = buildEvidenceExtra ? buildEvidenceExtra(gw.tx, bk.tx, expectedMinor) : {};

        groups.push({
          outcome: 'MATCHED',
          ruleId,
          stage,
          members: [
            { transactionId: gw.tx.id, role: 'gateway' },
            { transactionId: bk.tx.id, role: 'bank' },
          ],
          expectedMinor,
          observedMinor,
          diffMinor: observedMinor - expectedMinor,
          evidence: {
            bucketKey,
            currency: gw.tx.currency,
            amountMinor: expectedMinor.toString(),
            sameDirection,
            gatewayValueDate: gw.tx.valueDate,
            bankValueDate: bk.tx.valueDate,
            dayDifference: dayDiff,
            windowDays,
            ...extra,
          },
          confidenceClass,
        });
        claimedIds.add(gw.tx.id);
        claimedIds.add(bk.tx.id);
      } else {
        const members = [...gws.map((g) => g.tx), ...bks.map((b) => b.tx)]
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
          .map((tx) => ({ transactionId: tx.id, role: 'candidate' as const }));

        groups.push({
          outcome: 'AMBIGUOUS',
          ruleId,
          stage,
          members,
          expectedMinor: 0n,
          observedMinor: 0n,
          diffMinor: 0n,
          evidence: {
            bucketKey,
            currency: gws[0]!.tx.currency,
            sameDirection,
            windowDays,
            gatewayCount: gws.length,
            bankCount: bks.length,
          },
          confidenceClass: 'low',
        });
        for (const g of gws) ambiguousIds.add(g.tx.id);
        for (const b of bks) ambiguousIds.add(b.tx.id);
      }
    }
  }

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

export function runAmountDateStage(
  sortedTransactions: readonly EngineTransaction[],
  ruleSet: RuleSet,
  priorClaimedIds: ReadonlySet<string>,
  priorAmbiguousIds: ReadonlySet<string>,
): Stage2Output {
  return runAmountDateWindowMatch({
    sortedTransactions,
    priorClaimedIds,
    priorAmbiguousIds,
    windowDays: ruleSet.amountDate.windowDays,
    sameDirection: ruleSet.amountDate.sameDirection,
    gatewayFilter: (tx) =>
      tx.kind === 'payment' || tx.kind === 'refund' || tx.kind === 'chargeback',
    bankFilter: () => true,
    gatewayAmountSelector: (tx) => tx.amountMinor,
    toleranceMinor: 0n,
    stage: 2,
    ruleId: 'stage2.amount_date_window',
    confidenceClass: 'medium',
  });
}
