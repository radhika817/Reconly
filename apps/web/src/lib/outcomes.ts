import type { BadgeVariant } from '../components/ui/Badge';

export const RECONCILIATION_OUTCOMES = [
  'MATCHED',
  'AMOUNT_MISMATCH',
  'MISSING_IN_BANK',
  'MISSING_IN_GATEWAY',
  'PENDING_OR_DELAYED',
  'DUPLICATE',
  'FEE_OR_TAX_DIFFERENCE',
  'AMBIGUOUS',
  'REQUIRES_REVIEW',
  'IGNORED_OR_EXCLUDED',
] as const;

export type ReconciliationOutcome = (typeof RECONCILIATION_OUTCOMES)[number];

export interface OutcomeMeta {
  label: string;
  variant: BadgeVariant;
}

export const OUTCOME_META: Record<ReconciliationOutcome, OutcomeMeta> = {
  MATCHED: { label: 'Matched', variant: 'success' },
  AMOUNT_MISMATCH: { label: 'Amount mismatch', variant: 'danger' },
  MISSING_IN_BANK: { label: 'Missing in bank', variant: 'danger' },
  MISSING_IN_GATEWAY: { label: 'Missing in gateway', variant: 'danger' },
  PENDING_OR_DELAYED: { label: 'Pending / delayed', variant: 'warning' },
  DUPLICATE: { label: 'Duplicate', variant: 'warning' },
  FEE_OR_TAX_DIFFERENCE: { label: 'Fee / tax difference', variant: 'info' },
  AMBIGUOUS: { label: 'Ambiguous', variant: 'warning' },
  REQUIRES_REVIEW: { label: 'Requires review', variant: 'info' },
  IGNORED_OR_EXCLUDED: { label: 'Ignored / excluded', variant: 'neutral' },
};

export function getOutcomeMeta(outcome: ReconciliationOutcome): OutcomeMeta {
  return OUTCOME_META[outcome] ?? { label: outcome, variant: 'neutral' };
}

