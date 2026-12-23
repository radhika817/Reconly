import type { RuleSet } from '@reconly/shared';
import type { EngineTransaction, MatchGroup, MatchGroupMember } from '../types.js';
import { DisjointSet, runAmountDateWindowMatch } from './amount-date.js';

function absBigInt(v: bigint): bigint {
  return v < 0n ? -v : v;
}

export function computeExpectedNet(tx: EngineTransaction): {
  gross: bigint;
  fee: bigint;
  tax: bigint;
  expectedNet: bigint;
  netMismatch: boolean;
} {
  const gross = tx.grossMinor ?? tx.amountMinor;
  const fee = tx.feeMinor ?? 0n;
  const tax = tx.taxMinor ?? 0n;
  const expectedNet = gross - fee - tax;
  const netMismatch = tx.netMinor !== null && tx.netMinor !== expectedNet;
  return { gross, fee, tax, expectedNet, netMismatch };
}

export interface Stage3Output {
  groups: MatchGroup[];
  claimedIds: Set<string>;
  ambiguousIds: Set<string>;
}

export function runFeeAwareStage(
  sortedTransactions: readonly EngineTransaction[],
  ruleSet: RuleSet,
  priorClaimedIds: ReadonlySet<string>,
  priorAmbiguousIds: ReadonlySet<string>,
): Stage3Output {
  const toleranceMinor = BigInt(ruleSet.feeAware.toleranceMinor);
  const groups: MatchGroup[] = [];
  const claimedIds = new Set<string>();
  const ambiguousIds = new Set<string>();
  const txOrderIndex = new Map<string, number>();

  sortedTransactions.forEach((tx, idx) => {
    txOrderIndex.set(tx.id, idx);
  });

  // Step A: Settlement-ID batches
  if (ruleSet.feeAware.groupBySettlementId) {
    const paymentGroups = new Map<string, EngineTransaction[]>();
    const settlementRows = new Map<string, EngineTransaction[]>();
    const bankCreditsByKey = new Map<string, EngineTransaction[]>();
    const bankCreditKeys = new Map<string, Set<string>>();

    for (const tx of sortedTransactions) {
      if (priorClaimedIds.has(tx.id) || priorAmbiguousIds.has(tx.id)) continue;

      if (tx.sourceKind === 'gateway' && tx.settlementId !== null && tx.settlementId !== '') {
        const key = `${tx.currency}\u001f${tx.settlementId}`;
        if (tx.kind === 'payment' && tx.direction === 'credit') {
          let arr = paymentGroups.get(key);
          if (!arr) {
            arr = [];
            paymentGroups.set(key, arr);
          }
          arr.push(tx);
        } else if (tx.kind === 'settlement') {
          let arr = settlementRows.get(key);
          if (!arr) {
            arr = [];
            settlementRows.set(key, arr);
          }
          arr.push(tx);
        }
      }
    }

    // Index eligible bank credits against existing payment group keys
    const eligibleBankCredits: EngineTransaction[] = [];
    for (const tx of sortedTransactions) {
      if (priorClaimedIds.has(tx.id) || priorAmbiguousIds.has(tx.id)) continue;
      if (tx.sourceKind !== 'bank' || tx.direction !== 'credit') continue;

      const matchedKeys = new Set<string>();
      if (tx.reference !== null && tx.reference !== '') {
        const k = `${tx.currency}\u001f${tx.reference}`;
        if (paymentGroups.has(k)) matchedKeys.add(k);
      }
      if (tx.referenceAlt !== null && tx.referenceAlt !== '') {
        const k = `${tx.currency}\u001f${tx.referenceAlt}`;
        if (paymentGroups.has(k)) matchedKeys.add(k);
      }

      if (matchedKeys.size > 0) {
        eligibleBankCredits.push(tx);
        bankCreditKeys.set(tx.id, matchedKeys);
        for (const k of matchedKeys) {
          let arr = bankCreditsByKey.get(k);
          if (!arr) {
            arr = [];
            bankCreditsByKey.set(k, arr);
          }
          arr.push(tx);
        }
      }
    }

    // Connected components over (linked paymentGroupKeys <-> eligibleBankCredits)
    const linkedKeys = Array.from(paymentGroups.keys())
      .filter((k) => bankCreditsByKey.has(k))
      .sort();

    if (linkedKeys.length > 0 && eligibleBankCredits.length > 0) {
      const keyIdxMap = new Map<string, number>();
      linkedKeys.forEach((k, i) => keyIdxMap.set(k, i));

      const bkIdxMap = new Map<string, number>();
      eligibleBankCredits.forEach((bk, i) => bkIdxMap.set(bk.id, i));

      const nK = linkedKeys.length;
      const nB = eligibleBankCredits.length;
      const dsu = new DisjointSet(nK + nB);

      for (const bk of eligibleBankCredits) {
        const bIdx = bkIdxMap.get(bk.id)!;
        for (const k of bankCreditKeys.get(bk.id)!) {
          const kIdx = keyIdxMap.get(k);
          if (kIdx !== undefined) {
            dsu.union(kIdx, nK + bIdx);
          }
        }
      }

      const compKeys = new Map<number, string[]>();
      const compBks = new Map<number, EngineTransaction[]>();

      for (let i = 0; i < nK; i++) {
        const root = dsu.find(i);
        let arr = compKeys.get(root);
        if (!arr) {
          arr = [];
          compKeys.set(root, arr);
        }
        arr.push(linkedKeys[i]!);
      }

      for (let j = 0; j < nB; j++) {
        const root = dsu.find(nK + j);
        let arr = compBks.get(root);
        if (!arr) {
          arr = [];
          compBks.set(root, arr);
        }
        arr.push(eligibleBankCredits[j]!);
      }

      const roots = Array.from(compKeys.keys())
        .filter((r) => compBks.has(r))
        .sort((a, b) => a - b);

      for (const root of roots) {
        const keys = compKeys.get(root)!;
        const bks = compBks.get(root)!;

        if (keys.length === 1 && bks.length === 1) {
          const key = keys[0]!;
          const bk = bks[0]!;
          const payments = paymentGroups.get(key)!;
          const setRows = settlementRows.get(key) ?? [];
          const settlementId = payments[0]!.settlementId!;

          let sumGross = 0n;
          let sumFee = 0n;
          let sumTax = 0n;
          let sumExpectedNet = 0n;
          let hasNetMismatch = false;

          for (const p of payments) {
            const calc = computeExpectedNet(p);
            sumGross += calc.gross;
            sumFee += calc.fee;
            sumTax += calc.tax;
            sumExpectedNet += calc.expectedNet;
            if (calc.netMismatch) hasNetMismatch = true;
          }

          let hasSettlementRowMismatch = false;
          for (const sr of setRows) {
            if (sr.netMinor !== null && sr.netMinor !== sumExpectedNet) {
              hasSettlementRowMismatch = true;
            }
          }

          const flags: string[] = [];
          if (hasNetMismatch) flags.push('net_mismatch');
          if (hasSettlementRowMismatch) flags.push('settlement_row_mismatch');

          const expectedMinor = sumExpectedNet;
          const observedMinor = bk.amountMinor;
          const diffMinor = observedMinor - expectedMinor;

          let outcome: MatchGroup['outcome'];
          let components: string[] = [];

          if (absBigInt(diffMinor) <= toleranceMinor) {
            outcome = 'MATCHED';
          } else if (absBigInt(observedMinor - (sumGross - sumFee)) <= toleranceMinor) {
            outcome = 'FEE_OR_TAX_DIFFERENCE';
            components = ['fee'];
          } else if (absBigInt(observedMinor - (sumGross - sumTax)) <= toleranceMinor) {
            outcome = 'FEE_OR_TAX_DIFFERENCE';
            components = ['tax'];
          } else if (absBigInt(observedMinor - sumGross) <= toleranceMinor) {
            outcome = 'FEE_OR_TAX_DIFFERENCE';
            components = ['fee', 'tax'];
          } else {
            outcome = 'AMOUNT_MISMATCH';
          }

          const members: MatchGroupMember[] = [
            ...payments.map((p) => ({ transactionId: p.id, role: 'gateway' as const })),
            ...setRows.map((sr) => ({ transactionId: sr.id, role: 'gateway' as const })),
            { transactionId: bk.id, role: 'bank' as const },
          ];

          groups.push({
            outcome,
            ruleId: 'stage3.settlement_batch',
            stage: 3,
            members,
            expectedMinor,
            observedMinor,
            diffMinor,
            evidence: {
              settlementId,
              currency: bk.currency,
              paymentCount: payments.length,
              settlementRowCount: setRows.length,
              sumGrossMinor: sumGross.toString(),
              sumFeeMinor: sumFee.toString(),
              sumTaxMinor: sumTax.toString(),
              sumExpectedNetMinor: sumExpectedNet.toString(),
              components,
              flags,
            },
            confidenceClass: 'high',
          });

          for (const m of members) claimedIds.add(m.transactionId);
        } else {
          const allTxs: EngineTransaction[] = [];
          for (const key of keys) {
            allTxs.push(...(paymentGroups.get(key) ?? []));
            allTxs.push(...(settlementRows.get(key) ?? []));
          }
          allTxs.push(...bks);

          const members = allTxs
            .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
            .map((tx) => ({ transactionId: tx.id, role: 'candidate' as const }));

          groups.push({
            outcome: 'AMBIGUOUS',
            ruleId: 'stage3.settlement_batch',
            stage: 3,
            members,
            expectedMinor: 0n,
            observedMinor: 0n,
            diffMinor: 0n,
            evidence: {
              settlementIds: keys.map((k) => k.split('\u001f')[1]!),
              bankCount: bks.length,
            },
            confidenceClass: 'low',
          });

          for (const m of members) ambiguousIds.add(m.transactionId);
        }
      }
    }
  }

  // Step B: Single payments by computed expected_net within delay.maxDays
  const stepBPriorClaimed = new Set([...priorClaimedIds, ...claimedIds]);
  const stepBPriorAmbiguous = new Set([...priorAmbiguousIds, ...ambiguousIds]);

  const stepB = runAmountDateWindowMatch({
    sortedTransactions,
    priorClaimedIds: stepBPriorClaimed,
    priorAmbiguousIds: stepBPriorAmbiguous,
    windowDays: ruleSet.delay.maxDays,
    sameDirection: true,
    gatewayFilter: (tx) => {
      if (tx.kind !== 'payment' || tx.direction !== 'credit') return false;
      const calc = computeExpectedNet(tx);
      // Skip zero-fee/tax payments (already covered by Stage 2)
      return calc.expectedNet !== calc.gross;
    },
    bankFilter: (tx) => tx.direction === 'credit',
    gatewayAmountSelector: (tx) => computeExpectedNet(tx).expectedNet,
    toleranceMinor,
    stage: 3,
    ruleId: 'stage3.fee_aware_single',
    confidenceClass: 'high',
    buildEvidenceExtra: (gw) => {
      const calc = computeExpectedNet(gw);
      return {
        grossMinor: calc.gross.toString(),
        feeMinor: calc.fee.toString(),
        taxMinor: calc.tax.toString(),
        expectedNetMinor: calc.expectedNet.toString(),
        flags: calc.netMismatch ? ['net_mismatch'] : [],
      };
    },
  });

  groups.push(...stepB.groups);
  for (const id of stepB.claimedIds) claimedIds.add(id);
  for (const id of stepB.ambiguousIds) ambiguousIds.add(id);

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

