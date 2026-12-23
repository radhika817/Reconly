import type { RuleSet } from '@reconly/shared';
import type { EngineTransaction, MatchGroup, MatchGroupMember } from '../types.js';
import { civilDateToDays, DisjointSet } from './amount-date.js';

export const CANDIDATE_WEIGHT_AMOUNT = 5000;
export const CANDIDATE_WEIGHT_DATE = 2500;
export const CANDIDATE_WEIGHT_REFERENCE = 2500;
export const CANDIDATE_RELATIVE_RANGE_BPS = 2000n; // 20%
export const CANDIDATE_NEAREST_CAP = 200;

export function levenshteinCodePoints(a: string, b: string): number {
  const ca = Array.from(a);
  const cb = Array.from(b);
  const m = ca.length;
  const n = cb.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = new Int32Array(n + 1);
  let curr = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const chA = ca[i - 1]!;
    for (let j = 1; j <= n; j++) {
      const cost = chA === cb[j - 1]! ? 0 : 1;
      const del = prev[j]! + 1;
      const ins = curr[j - 1]! + 1;
      const sub = prev[j - 1]! + cost;
      curr[j] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n]!;
}

export interface ScoredCandidatePair {
  gatewayId: string;
  bankId: string;
  amountScore: number;
  dateScore: number;
  referenceScore: number | null;
  totalScore: number;
  dayDiff: number;
}

export function scoreCandidatePair(
  gw: EngineTransaction,
  bk: EngineTransaction,
  gwDay: number,
  bkDay: number,
  maxDays: number,
): ScoredCandidatePair {
  const gwAmt = gw.amountMinor;
  const bkAmt = bk.amountMinor;
  const maxAmt = gwAmt > bkAmt ? gwAmt : bkAmt;
  const absDiff = gwAmt > bkAmt ? gwAmt - bkAmt : bkAmt - gwAmt;
  const relDiffBps = maxAmt === 0n ? 0n : (absDiff * 10000n) / maxAmt;
  const amountScore = Math.max(0, 10000 - Number(relDiffBps) * 5);

  const dayDiff = Math.abs(bkDay - gwDay);
  const dateDenom = 2 * maxDays;
  const dateScore =
    dateDenom === 0
      ? dayDiff === 0
        ? 10000
        : 0
      : Math.max(0, 10000 - Math.floor((dayDiff * 10000) / dateDenom));

  const gwRefs = [gw.reference, gw.referenceAlt].filter(
    (r): r is string => r !== null && r !== '',
  );
  const bkRefs = [bk.reference, bk.referenceAlt].filter(
    (r): r is string => r !== null && r !== '',
  );

  let referenceScore: number | null = null;
  if (gwRefs.length > 0 && bkRefs.length > 0) {
    let best = 0;
    for (const rG of gwRefs) {
      for (const rB of bkRefs) {
        const maxLen = Math.max(Array.from(rG).length, Array.from(rB).length);
        const dist = levenshteinCodePoints(rG, rB);
        const score = maxLen === 0 ? 10000 : 10000 - Math.floor((dist * 10000) / maxLen);
        if (score > best) best = score;
      }
    }
    referenceScore = best;
  }

  let weightedSum = CANDIDATE_WEIGHT_AMOUNT * amountScore + CANDIDATE_WEIGHT_DATE * dateScore;
  let weightSum = CANDIDATE_WEIGHT_AMOUNT + CANDIDATE_WEIGHT_DATE;
  if (referenceScore !== null) {
    weightedSum += CANDIDATE_WEIGHT_REFERENCE * referenceScore;
    weightSum += CANDIDATE_WEIGHT_REFERENCE;
  }
  const totalScore = Math.floor(weightedSum / weightSum);

  return {
    gatewayId: gw.id,
    bankId: bk.id,
    amountScore,
    dateScore,
    referenceScore,
    totalScore,
    dayDiff,
  };
}

interface BankItem {
  tx: EngineTransaction;
  day: number;
}

function lowerBoundAmount(arr: readonly BankItem[], target: bigint): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid]!.tx.amountMinor < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function upperBoundAmount(arr: readonly BankItem[], target: bigint): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid]!.tx.amountMinor <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export interface Stage4Output {
  groups: MatchGroup[];
  reviewIds: Set<string>;
}

export function runCandidateSuggestionsStage(
  sortedTransactions: readonly EngineTransaction[],
  ruleSet: RuleSet,
  priorOwnedIds: ReadonlySet<string>,
): Stage4Output {
  const sameDirection = ruleSet.amountDate.sameDirection;
  const maxDays = ruleSet.delay.maxDays;
  const maxDateDiff = 2 * maxDays;
  const minScore = ruleSet.candidates.minScore;
  const maxPerRecord = ruleSet.candidates.maxPerRecord;

  const gwByBucket = new Map<string, Array<{ tx: EngineTransaction; day: number }>>();
  const bkByBucket = new Map<string, BankItem[]>();

  for (const tx of sortedTransactions) {
    if (priorOwnedIds.has(tx.id)) continue;
    const bucketKey = sameDirection ? `${tx.currency}\u001f${tx.direction}` : tx.currency;

    if (tx.sourceKind === 'gateway') {
      if (tx.kind !== 'payment' && tx.kind !== 'refund' && tx.kind !== 'chargeback') {
        continue;
      }
      let arr = gwByBucket.get(bucketKey);
      if (!arr) {
        arr = [];
        gwByBucket.set(bucketKey, arr);
      }
      arr.push({ tx, day: civilDateToDays(tx.valueDate) });
    } else {
      let arr = bkByBucket.get(bucketKey);
      if (!arr) {
        arr = [];
        bkByBucket.set(bucketKey, arr);
      }
      arr.push({ tx, day: civilDateToDays(tx.valueDate) });
    }
  }

  const keptPairs: ScoredCandidatePair[] = [];
  const gwMap = new Map<string, EngineTransaction>();
  const bkMap = new Map<string, EngineTransaction>();

  const bucketKeys = Array.from(gwByBucket.keys())
    .filter((k) => bkByBucket.has(k))
    .sort();

  for (const bucketKey of bucketKeys) {
    const gwList = gwByBucket.get(bucketKey)!;
    const bkList = bkByBucket.get(bucketKey)!.sort((a, b) => {
      if (a.tx.amountMinor < b.tx.amountMinor) return -1;
      if (a.tx.amountMinor > b.tx.amountMinor) return 1;
      return a.tx.id < b.tx.id ? -1 : a.tx.id > b.tx.id ? 1 : 0;
    });

    for (const gwItem of gwList) {
      const g = gwItem.tx;
      const gAmt = g.amountMinor;
      // 20% relative amount range: |a - b| * 5 <= max(a, b) => [ceil(4g/5), floor(5g/4)]
      const minAmt = (gAmt * 4n + 4n) / 5n;
      const maxAmt = (gAmt * 5n) / 4n;

      const lo = lowerBoundAmount(bkList, minAmt);
      const hi = upperBoundAmount(bkList, maxAmt);
      if (lo >= hi) continue;

      const inRange: Array<{ item: BankItem; absDiff: bigint }> = [];
      for (let j = lo; j < hi; j++) {
        const b = bkList[j]!;
        const absDiff = b.tx.amountMinor > gAmt ? b.tx.amountMinor - gAmt : gAmt - b.tx.amountMinor;
        inRange.push({ item: b, absDiff });
      }

      if (inRange.length > CANDIDATE_NEAREST_CAP) {
        inRange.sort((a, b) => {
          if (a.absDiff < b.absDiff) return -1;
          if (a.absDiff > b.absDiff) return 1;
          return a.item.tx.id < b.item.tx.id ? -1 : a.item.tx.id > b.item.tx.id ? 1 : 0;
        });
        inRange.length = CANDIDATE_NEAREST_CAP;
      }

      const scored: ScoredCandidatePair[] = [];
      for (const { item: bkItem } of inRange) {
        if (Math.abs(bkItem.day - gwItem.day) > maxDateDiff) continue;
        const s = scoreCandidatePair(g, bkItem.tx, gwItem.day, bkItem.day, maxDays);
        if (s.totalScore >= minScore) {
          scored.push(s);
          bkMap.set(bkItem.tx.id, bkItem.tx);
        }
      }

      if (scored.length === 0) continue;
      gwMap.set(g.id, g);
      scored.sort((a, b) => {
        if (a.totalScore !== b.totalScore) return b.totalScore - a.totalScore;
        return a.bankId < b.bankId ? -1 : a.bankId > b.bankId ? 1 : 0;
      });
      const top = scored.slice(0, maxPerRecord);
      for (const p of top) {
        keptPairs.push(p);
      }
    }
  }

  if (keptPairs.length === 0) {
    return { groups: [], reviewIds: new Set() };
  }

  const gwIds = Array.from(new Set(keptPairs.map((p) => p.gatewayId))).sort();
  const bkIds = Array.from(new Set(keptPairs.map((p) => p.bankId))).sort();
  const gwIdx = new Map<string, number>();
  gwIds.forEach((id, i) => gwIdx.set(id, i));
  const bkIdx = new Map<string, number>();
  bkIds.forEach((id, i) => bkIdx.set(id, i));

  const nG = gwIds.length;
  const nB = bkIds.length;
  const dsu = new DisjointSet(nG + nB);

  for (const pair of keptPairs) {
    dsu.union(gwIdx.get(pair.gatewayId)!, nG + bkIdx.get(pair.bankId)!);
  }

  const compPairs = new Map<number, ScoredCandidatePair[]>();
  const compGws = new Map<number, Set<string>>();
  const compBks = new Map<number, Set<string>>();

  for (const pair of keptPairs) {
    const root = dsu.find(gwIdx.get(pair.gatewayId)!);
    let pArr = compPairs.get(root);
    if (!pArr) {
      pArr = [];
      compPairs.set(root, pArr);
    }
    pArr.push(pair);

    let gSet = compGws.get(root);
    if (!gSet) {
      gSet = new Set();
      compGws.set(root, gSet);
    }
    gSet.add(pair.gatewayId);

    let bSet = compBks.get(root);
    if (!bSet) {
      bSet = new Set();
      compBks.set(root, bSet);
    }
    bSet.add(pair.bankId);
  }

  const txOrderIndex = new Map<string, number>();
  sortedTransactions.forEach((tx, idx) => txOrderIndex.set(tx.id, idx));

  const groups: MatchGroup[] = [];
  const reviewIds = new Set<string>();

  for (const root of Array.from(compPairs.keys()).sort((a, b) => a - b)) {
    const pairs = compPairs.get(root)!;
    pairs.sort((a, b) => {
      if (a.totalScore !== b.totalScore) return b.totalScore - a.totalScore;
      if (a.gatewayId !== b.gatewayId) return a.gatewayId < b.gatewayId ? -1 : 1;
      return a.bankId < b.bankId ? -1 : a.bankId > b.bankId ? 1 : 0;
    });

    const bestPair = pairs[0]!;
    const bestGw = gwMap.get(bestPair.gatewayId)!;
    const bestBk = bkMap.get(bestPair.bankId)!;
    const expectedMinor = bestGw.grossMinor ?? bestGw.amountMinor;
    const observedMinor = bestBk.amountMinor;

    const confidenceClass: MatchGroup['confidenceClass'] =
      bestPair.totalScore >= 9000
        ? 'high'
        : bestPair.totalScore >= 7500
          ? 'medium'
          : 'low';

    const members: MatchGroupMember[] = [
      ...Array.from(compGws.get(root)!)
        .sort()
        .map((id) => ({ transactionId: id, role: 'gateway' as const })),
      ...Array.from(compBks.get(root)!)
        .sort()
        .map((id) => ({ transactionId: id, role: 'candidate' as const })),
    ];

    groups.push({
      outcome: 'REQUIRES_REVIEW',
      ruleId: 'stage4.candidate_suggestion',
      stage: 4,
      members,
      expectedMinor,
      observedMinor,
      diffMinor: observedMinor - expectedMinor,
      evidence: {
        bestScore: bestPair.totalScore,
        pairs: pairs.map((p) => ({
          gatewayId: p.gatewayId,
          bankId: p.bankId,
          amountScore: p.amountScore,
          dateScore: p.dateScore,
          referenceScore: p.referenceScore,
          totalScore: p.totalScore,
          dayDiff: p.dayDiff,
        })),
      },
      confidenceClass,
    });

    for (const m of members) reviewIds.add(m.transactionId);
  }

  groups.sort((a, b) => {
    const aMin = Math.min(...a.members.map((m) => txOrderIndex.get(m.transactionId) ?? 0));
    const bMin = Math.min(...b.members.map((m) => txOrderIndex.get(m.transactionId) ?? 0));
    if (aMin !== bMin) return aMin - bMin;
    const aId = a.members[0]?.transactionId ?? '';
    const bId = b.members[0]?.transactionId ?? '';
    return aId < bId ? -1 : aId > bId ? 1 : 0;
  });

  return { groups, reviewIds };
}

