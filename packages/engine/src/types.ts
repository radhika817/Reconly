export type EngineSourceKind = 'gateway' | 'bank';

export type EngineTransactionKind =
  | 'payment'
  | 'refund'
  | 'chargeback'
  | 'settlement'
  | 'bank_credit'
  | 'bank_debit';

export type EngineDirection = 'credit' | 'debit';

export interface EngineTransaction {
  id: string;
  sourceKind: EngineSourceKind;
  kind: EngineTransactionKind;
  direction: EngineDirection;
  reference: string | null;
  referenceAlt: string | null;
  settlementId: string | null;
  currency: string;
  amountMinor: bigint;
  grossMinor: bigint | null;
  feeMinor: bigint | null;
  taxMinor: bigint | null;
  netMinor: bigint | null;
  occurredAt: string;
  valueDate: string;
}

export type MatchGroupOutcome =
  | 'MATCHED'
  | 'FEE_OR_TAX_DIFFERENCE'
  | 'AMOUNT_MISMATCH'
  | 'AMBIGUOUS'
  | 'REQUIRES_REVIEW'
  | 'MISSING_IN_BANK'
  | 'MISSING_IN_GATEWAY'
  | 'PENDING_OR_DELAYED'
  | 'DUPLICATE';

export type MatchMemberRole = 'gateway' | 'bank' | 'candidate';

export type MatchRuleId =
  | 'stage1.exact_reference'
  | 'stage2.amount_date_window'
  | 'stage3.settlement_batch'
  | 'stage3.fee_aware_single'
  | 'stage4.candidate_suggestion'
  | 'stage5.duplicate'
  | 'stage5.pending_or_delayed'
  | 'stage5.missing_in_bank'
  | 'stage5.missing_in_gateway';

export interface MatchGroupMember {
  transactionId: string;
  role: MatchMemberRole;
}

export interface MatchGroup {
  outcome: MatchGroupOutcome;
  ruleId: MatchRuleId;
  stage: 1 | 2 | 3 | 4 | 5;
  members: MatchGroupMember[];
  expectedMinor: bigint;
  observedMinor: bigint;
  diffMinor: bigint;
  evidence: Record<string, unknown>;
  confidenceClass: 'high' | 'medium' | 'low';
}

export interface EngineResult {
  groups: MatchGroup[];
  claimedIds: Set<string>;
  ambiguousIds: Set<string>;
  duplicateIds: Set<string>;
  reviewIds: Set<string>;
  unclaimed: EngineTransaction[];
  ownedBy: Map<string, number>;
  summary: Record<MatchGroupOutcome, number>;
}
