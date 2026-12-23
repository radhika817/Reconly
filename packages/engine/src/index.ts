import { ruleSetSchema, type RuleSet } from '@reconly/shared';
import { runAmountDateStage } from './stages/amount-date.js';
import { runCandidateSuggestionsStage } from './stages/candidates.js';
import { runClassifyRemainderStage } from './stages/classify.js';
import { convertAmbiguousDuplicates, detectUnclaimedDuplicates } from './stages/duplicates.js';
import { runExactReferenceStage } from './stages/exact-reference.js';
import { runFeeAwareStage } from './stages/fee-aware.js';
import type { EngineResult, EngineTransaction, MatchGroup, MatchGroupOutcome } from './types.js';

/**
 * Engine semantic version. Any change to matching, scoring, or classification
 * behaviour MUST bump ENGINE_VERSION so persisted reconciliation runs stay traceable.
 */
export const ENGINE_VERSION = '1.0.0' as const;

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
export {
  CANDIDATE_NEAREST_CAP,
  CANDIDATE_RELATIVE_RANGE_BPS,
  CANDIDATE_WEIGHT_AMOUNT,
  CANDIDATE_WEIGHT_DATE,
  CANDIDATE_WEIGHT_REFERENCE,
  levenshteinCodePoints,
  runCandidateSuggestionsStage,
  scoreCandidatePair,
  type ScoredCandidatePair,
} from './stages/candidates.js';
export { runClassifyRemainderStage } from './stages/classify.js';
export { convertAmbiguousDuplicates, detectUnclaimedDuplicates } from './stages/duplicates.js';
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

function emptySummary(): Record<MatchGroupOutcome, number> {
  return {
    MATCHED: 0,
    FEE_OR_TAX_DIFFERENCE: 0,
    AMOUNT_MISMATCH: 0,
    AMBIGUOUS: 0,
    REQUIRES_REVIEW: 0,
    MISSING_IN_BANK: 0,
    MISSING_IN_GATEWAY: 0,
    PENDING_OR_DELAYED: 0,
    DUPLICATE: 0,
  };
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
  const txById = new Map<string, EngineTransaction>();
  for (const tx of sorted) txById.set(tx.id, tx);

  // Stage 1 + Duplicate post-pass on Stage 1 AMBIGUOUS groups
  const stage1Raw = runExactReferenceStage(sorted, validatedRuleSet);
  const dupPass1 = convertAmbiguousDuplicates(stage1Raw.groups, txById);

  const stage1MatchGroups = dupPass1.groups.filter((g) => g.stage === 1);
  const stage1DupGroups = dupPass1.groups.filter((g) => g.stage === 5);

  // Stage 2
  const stage2 = runAmountDateStage(
    sorted,
    validatedRuleSet,
    stage1Raw.claimedIds,
    new Set([...dupPass1.ambiguousIds, ...dupPass1.duplicateIds]),
  );

  // Stage 3
  const priorClaimed2 = new Set([...stage1Raw.claimedIds, ...stage2.claimedIds]);
  const priorAmbiguous2 = new Set([
    ...dupPass1.ambiguousIds,
    ...dupPass1.duplicateIds,
    ...stage2.ambiguousIds,
  ]);
  const stage3 = runFeeAwareStage(sorted, validatedRuleSet, priorClaimed2, priorAmbiguous2);

  const claimedIds = new Set([...priorClaimed2, ...stage3.claimedIds]);
  const ambiguousIds = new Set([...dupPass1.ambiguousIds, ...stage2.ambiguousIds, ...stage3.ambiguousIds]);

  // Unclaimed duplicates post-Stage 3
  const ownedBeforeUnclaimedDup = new Set([
    ...claimedIds,
    ...ambiguousIds,
    ...dupPass1.duplicateIds,
  ]);
  const dupPass2 = detectUnclaimedDuplicates(sorted, ownedBeforeUnclaimedDup);
  const duplicateIds = new Set([...dupPass1.duplicateIds, ...dupPass2.duplicateIds]);

  // Stage 4: Candidate suggestions
  const ownedBeforeStage4 = new Set([...claimedIds, ...ambiguousIds, ...duplicateIds]);
  const stage4 = runCandidateSuggestionsStage(sorted, validatedRuleSet, ownedBeforeStage4);
  const reviewIds = stage4.reviewIds;

  // Stage 5: Classify remainder
  const ownedBeforeStage5 = new Set([...ownedBeforeStage4, ...reviewIds]);
  const stage5ClassifyGroups = runClassifyRemainderStage(
    sorted,
    validatedRuleSet,
    asOf,
    ownedBeforeStage5,
  );

  // Stable stage order: Stage 1, Stage 2, Stage 3, Stage 4, Stage 5 (duplicates + classified)
  const groups: MatchGroup[] = [
    ...stage1MatchGroups,
    ...stage2.groups,
    ...stage3.groups,
    ...stage4.groups,
    ...stage1DupGroups,
    ...dupPass2.groups,
    ...stage5ClassifyGroups,
  ];

  const ownedBy = new Map<string, number>();
  const summary = emptySummary();
  groups.forEach((g, idx) => {
    summary[g.outcome] += 1;
    for (const m of g.members) {
      ownedBy.set(m.transactionId, idx);
    }
  });

  const unclaimed = sorted.filter((tx) => !ownedBy.has(tx.id));

  return {
    groups,
    claimedIds,
    ambiguousIds,
    duplicateIds,
    reviewIds,
    unclaimed,
    ownedBy,
    summary,
  };
}
