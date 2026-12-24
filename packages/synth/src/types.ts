export type GatewayFormat = 'a' | 'b';

export const SCENARIO_NAMES = [
  'clean_exact_match',
  'amount_date_match',
  'fee_tax_single',
  'batch_settlement',
  'fee_difference',
  'amount_mismatch',
  'missing_in_bank',
  'pending_or_delayed',
  'missing_in_gateway',
  'duplicate_gateway',
  'ambiguous_pair',
  'refund_match',
  'refund_missing',
  'candidate_suggestion',
  'malformed_rows',
] as const;

export type ScenarioName = (typeof SCENARIO_NAMES)[number];

export const DEFAULT_RATES_BPS: Record<ScenarioName, number> = {
  clean_exact_match: 4000,
  amount_date_match: 1200,
  fee_tax_single: 1500,
  batch_settlement: 800,
  fee_difference: 300,
  amount_mismatch: 300,
  missing_in_bank: 250,
  pending_or_delayed: 350,
  missing_in_gateway: 250,
  duplicate_gateway: 200,
  ambiguous_pair: 150,
  refund_match: 300,
  refund_missing: 100,
  candidate_suggestion: 100,
  malformed_rows: 100,
};

export interface CanonicalGatewayRow {
  txnId: string;
  kind: 'payment' | 'refund' | 'chargeback' | 'settlement';
  status: string;
  reference: string;
  orderRef: string;
  settlementId: string;
  currency: string;
  grossMinor: string;
  feeMinor: string;
  taxMinor: string;
  netMinor: string;
  createdAtEpochDay: number;
  createdAtMinuteOfDay: number;
  /** Optional raw override strings for malformed rows. */
  rawAmountOverride?: string;
  rawDateOverride?: string;
  description: string;
}

export interface CanonicalBankRow {
  valueDateEpochDay: number;
  utr: string;
  reference: string;
  narration: string;
  direction: 'debit' | 'credit';
  amountMinor: bigint;
  numberStyle: 'plain' | 'indian' | 'international';
}

export interface GroundTruthEntry {
  caseId: string;
  scenario: ScenarioName;
  expectedOutcome: string | null;
  expectedStage: 1 | 2 | 3 | 4 | 5 | null;
  gatewayRowIds: string[];
  bankRowIds: string[];
  expectedMinor: {
    expected: string;
    observed: string;
    diff: string;
  } | null;
  ageDays: number | null;
  expectedValidation: string | null;
  notes: string;
}

export interface Manifest {
  generatorVersion: string;
  seed: number;
  volume: number;
  gatewayFormat: GatewayFormat;
  asOf: string;
  currency: 'INR';
  ratesBps: Record<ScenarioName, number>;
  realisedCounts: Record<ScenarioName, number>;
  batchSettlement: {
    batches: number;
    payments: number;
  };
  rowCounts: {
    gateway: number;
    bank: number;
    groundTruth: number;
  };
  sha256: {
    gatewayCsv: string;
    bankCsv: string;
    groundTruthJson: string;
  };
}

export interface GenerateOptions {
  seed: number;
  volume: number;
  gatewayFormat: GatewayFormat;
  asOf: string;
  outDir: string;
  ratesOverride?: Partial<Record<ScenarioName, number>>;
}

export interface VerifyResult {
  ok: boolean;
  errors: string[];
  checkedRows: {
    gateway: number;
    bank: number;
    groundTruth: number;
  };
}

