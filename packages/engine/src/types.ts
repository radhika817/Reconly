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
  | 'MISSING_IN_BANK'
  | 'MISSING_IN_GATEWAY'
  | 'PENDING_OR_DELAYED'
  | 'DUPLICATE';

export type MatchMemberRole = 'gateway' | 'bank' | 'candidate';

export interface MatchGroupMember {
  transactionId: string;
  role: MatchMemberRole;
}

export type MatchRuleId =
  | 'stage1.exact_reference'
  | 'stage2.amount_date_window'
  | 'stage3.settlement_batch'
  | 'stage3.fee_aware_single';

export interface MatchGroup {
  outcome: MatchGroupOutcome;
  ruleId: MatchRuleId;
  stage: 1 | 2 | 3;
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
  unclaimed: EngineTransaction[];
}

