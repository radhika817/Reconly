import { ruleSetSchema, type RuleSet } from '@reconly/shared';
import { runAmountDateStage } from './stages/amount-date.js';
import { runExactReferenceStage } from './stages/exact-reference.js';
import { runFeeAwareStage } from './stages/fee-aware.js';
import type { EngineResult, EngineTransaction } from './types.js';

export type {
  EngineDirection,
  EngineResult,
  EngineSourceKind,
  EngineTransaction,
  EngineTransactionKind,
  MatchGroup,
  MatchGroupMember,
  MatchGroupOutcome,
  MatchMemberRole,
  MatchRuleId,
} from './types.js';
export { civilDateToDays, runAmountDateStage } from './stages/amount-date.js';
export { runExactReferenceStage } from './stages/exact-reference.js';
export { computeExpectedNet, runFeeAwareStage } from './stages/fee-aware.js';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function sortTransactionsDeterministic(
  transactions: readonly EngineTransaction[],
): EngineTransaction[] {
  return [...transactions].sort((a, b) => {
    if (a.occurredAt < b.occurredAt) return -1;
    if (a.occurredAt > b.occurredAt) return 1;
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });
}

export function runEngine(
  transactions: readonly EngineTransaction[],
  ruleSet: RuleSet,
  asOf: string,
): EngineResult {
  if (!ISO_DATE_RE.test(asOf)) {
    throw new Error(`Invalid asOf date (expected YYYY-MM-DD): ${asOf}`);
  }
  const validatedRuleSet = ruleSetSchema.parse(ruleSet);
  const sorted = sortTransactionsDeterministic(transactions);

  const stage1 = runExactReferenceStage(sorted, validatedRuleSet);
  const stage2 = runAmountDateStage(
    sorted,
    validatedRuleSet,
    stage1.claimedIds,
    stage1.ambiguousIds,
  );
  const priorClaimed2 = new Set([...stage1.claimedIds, ...stage2.claimedIds]);
  const priorAmbiguous2 = new Set([...stage1.ambiguousIds, ...stage2.ambiguousIds]);
  const stage3 = runFeeAwareStage(sorted, validatedRuleSet, priorClaimed2, priorAmbiguous2);

  const claimedIds = new Set([...priorClaimed2, ...stage3.claimedIds]);
  const ambiguousIds = new Set([...priorAmbiguous2, ...stage3.ambiguousIds]);
  const groups = [...stage1.groups, ...stage2.groups, ...stage3.groups];
  const unclaimed = sorted.filter(
    (tx) => !claimedIds.has(tx.id) && !ambiguousIds.has(tx.id),
  );

  return {
    groups,
    claimedIds,
    ambiguousIds,
    unclaimed,
  };
}

