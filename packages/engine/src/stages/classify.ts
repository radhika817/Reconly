import type { RuleSet } from '@reconly/shared';
import type { EngineTransaction, MatchGroup } from '../types.js';
import { civilDateToDays } from './amount-date.js';
import { computeExpectedNet } from './fee-aware.js';

export function runClassifyRemainderStage(
  sortedTransactions: readonly EngineTransaction[],
  ruleSet: RuleSet,
  asOf: string,
  priorOwnedIds: ReadonlySet<string>,
): MatchGroup[] {
  const asOfDays = civilDateToDays(asOf);
  const expectedDays = ruleSet.delay.expectedDays;
  const maxDays = ruleSet.delay.maxDays;

  const txOrderIndex = new Map<string, number>();
  sortedTransactions.forEach((tx, idx) => txOrderIndex.set(tx.id, idx));

  const groups: MatchGroup[] = [];
  const gatewayBySettlement = new Map<string, EngineTransaction[]>();
  const standaloneGateways: EngineTransaction[] = [];
  const banks: EngineTransaction[] = [];

  for (const tx of sortedTransactions) {
    if (priorOwnedIds.has(tx.id)) continue;
    if (tx.sourceKind === 'gateway') {
      if (tx.settlementId !== null && tx.settlementId !== '') {
        const key = `${tx.currency}\u001f${tx.settlementId}`;
        let arr = gatewayBySettlement.get(key);
        if (!arr) {
          arr = [];
          gatewayBySettlement.set(key, arr);
        }
        arr.push(tx);
      } else {
        standaloneGateways.push(tx);
      }
    } else {
      banks.push(tx);
    }
  }

  const classifyGatewayOutcome = (ageDays: number) =>
    ageDays <= maxDays
      ? ({
          outcome: 'PENDING_OR_DELAYED' as const,
          ruleId: 'stage5.pending_or_delayed' as const,
        })
      : ({
          outcome: 'MISSING_IN_BANK' as const,
          ruleId: 'stage5.missing_in_bank' as const,
        });

  // 1. Gateway rows sharing a settlementId
  for (const key of Array.from(gatewayBySettlement.keys()).sort()) {
    const members = gatewayBySettlement.get(key)!;
    let earliestDays = Infinity;
    let expectedMinor = 0n;
    const payments = members.filter((m) => m.kind === 'payment');

    if (payments.length > 0) {
      for (const p of payments) {
        expectedMinor += computeExpectedNet(p).expectedNet;
      }
    } else {
      const settlementOnly = members.find((m) => m.kind === 'settlement');
      if (settlementOnly) {
        expectedMinor = settlementOnly.netMinor ?? settlementOnly.amountMinor;
      } else {
        for (const m of members) {
          expectedMinor += m.grossMinor ?? m.amountMinor;
        }
      }
    }

    for (const m of members) {
      const d = civilDateToDays(m.valueDate);
      if (d < earliestDays) earliestDays = d;
    }

    const futureDated = earliestDays > asOfDays;
    const ageDays = futureDated ? 0 : asOfDays - earliestDays;
    const { outcome, ruleId } = classifyGatewayOutcome(ageDays);

    groups.push({
      outcome,
      ruleId,
      stage: 5,
      members: [...members]
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .map((tx) => ({ transactionId: tx.id, role: 'gateway' as const })),
      expectedMinor,
      observedMinor: 0n,
      diffMinor: -expectedMinor,
      evidence: {
        ageDays,
        expectedDays,
        maxDays,
        withinExpected: ageDays <= expectedDays,
        settlementId: members[0]!.settlementId,
        flags: futureDated ? ['future_dated'] : [],
      },
      confidenceClass: 'high',
    });
  }

  // 2. Standalone gateway rows
  for (const tx of standaloneGateways) {
    const txDays = civilDateToDays(tx.valueDate);
    const futureDated = txDays > asOfDays;
    const ageDays = futureDated ? 0 : asOfDays - txDays;
    const expectedMinor =
      tx.kind === 'payment'
        ? computeExpectedNet(tx).expectedNet
        : (tx.grossMinor ?? tx.amountMinor);
    const { outcome, ruleId } = classifyGatewayOutcome(ageDays);

    groups.push({
      outcome,
      ruleId,
      stage: 5,
      members: [{ transactionId: tx.id, role: 'gateway' }],
      expectedMinor,
      observedMinor: 0n,
      diffMinor: -expectedMinor,
      evidence: {
        ageDays,
        expectedDays,
        maxDays,
        withinExpected: ageDays <= expectedDays,
        flags: futureDated ? ['future_dated'] : [],
      },
      confidenceClass: 'high',
    });
  }

  // 3. Unclaimed bank rows
  for (const bk of banks) {
    groups.push({
      outcome: 'MISSING_IN_GATEWAY',
      ruleId: 'stage5.missing_in_gateway',
      stage: 5,
      members: [{ transactionId: bk.id, role: 'bank' }],
      expectedMinor: 0n,
      observedMinor: bk.amountMinor,
      diffMinor: bk.amountMinor,
      evidence: {
        currency: bk.currency,
        valueDate: bk.valueDate,
      },
      confidenceClass: 'high',
    });
  }

  groups.sort((a, b) => {
    const aMin = Math.min(...a.members.map((m) => txOrderIndex.get(m.transactionId) ?? 0));
    const bMin = Math.min(...b.members.map((m) => txOrderIndex.get(m.transactionId) ?? 0));
    if (aMin !== bMin) return aMin - bMin;
    const aId = a.members[0]?.transactionId ?? '';
    const bId = b.members[0]?.transactionId ?? '';
    return aId < bId ? -1 : aId > bId ? 1 : 0;
  });

  return groups;
}

