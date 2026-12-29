import fs from 'node:fs';
import path from 'node:path';
import {
  AI_TOOL_MAX_ROWS,
  AI_TOOL_NAMES,
  getExceptionDetailsArgsSchema,
  getMatchingRuleExplanationArgsSchema,
  getReconciliationRunSummaryArgsSchema,
  getRelatedTransactionsArgsSchema,
  getSourceImportSummaryArgsSchema,
  searchTransactionsArgsSchema,
} from '@reconly/shared';

interface ToolSnapshot {
  name: string;
  required: string[];
  properties: Record<string, { type: string; format?: string; enum?: string[]; minimum?: number; maximum?: number; maxLength?: number; pattern?: string }>;
  additionalProperties: false;
}

const TOOL_SPECS: Record<(typeof AI_TOOL_NAMES)[number], ToolSnapshot> = {
  get_exception_details: {
    name: 'get_exception_details',
    required: Object.keys(getExceptionDetailsArgsSchema.shape),
    properties: {
      exception_id: { type: 'string', format: 'uuid' },
    },
    additionalProperties: false,
  },
  get_related_transactions: {
    name: 'get_related_transactions',
    required: Object.keys(getRelatedTransactionsArgsSchema.shape),
    properties: {
      exception_id: { type: 'string', format: 'uuid' },
    },
    additionalProperties: false,
  },
  get_matching_rule_explanation: {
    name: 'get_matching_rule_explanation',
    required: Object.keys(getMatchingRuleExplanationArgsSchema.shape),
    properties: {
      exception_id: { type: 'string', format: 'uuid' },
    },
    additionalProperties: false,
  },
  get_reconciliation_run_summary: {
    name: 'get_reconciliation_run_summary',
    required: Object.keys(getReconciliationRunSummaryArgsSchema.shape),
    properties: {
      run_id: { type: 'string', format: 'uuid' },
    },
    additionalProperties: false,
  },
  search_transactions: {
    name: 'search_transactions',
    required: [],
    properties: {
      reference: { type: 'string', maxLength: 300 },
      amountMinorFrom: { type: 'string', pattern: '^(0|[1-9]\\d{0,18})$' },
      amountMinorTo: { type: 'string', pattern: '^(0|[1-9]\\d{0,18})$' },
      valueDateFrom: { type: 'string', format: 'date' },
      valueDateTo: { type: 'string', format: 'date' },
      sourceKind: { type: 'string', enum: ['gateway', 'bank'] },
      kind: {
        type: 'string',
        enum: ['payment', 'refund', 'chargeback', 'settlement', 'bank_credit', 'bank_debit'],
      },
      direction: { type: 'string', enum: ['credit', 'debit'] },
      currency: { type: 'string', pattern: '^[A-Z]{3}$' },
      limit: { type: 'integer', minimum: 1, maximum: AI_TOOL_MAX_ROWS },
    },
    additionalProperties: false,
  },
  get_source_import_summary: {
    name: 'get_source_import_summary',
    required: Object.keys(getSourceImportSummaryArgsSchema.shape),
    properties: {
      batch_id: { type: 'string', format: 'uuid' },
    },
    additionalProperties: false,
  },
};

// Verify every key in searchTransactionsArgsSchema.shape is accounted for
const searchKeys = Object.keys(searchTransactionsArgsSchema.shape).sort();
const snapshotSearchKeys = Object.keys(TOOL_SPECS.search_transactions.properties).sort();
if (JSON.stringify(searchKeys) !== JSON.stringify(snapshotSearchKeys)) {
  throw new Error(`searchTransactionsArgsSchema drift: ${searchKeys.join(',')} vs ${snapshotSearchKeys.join(',')}`);
}

const outPath = path.resolve('tests/fixtures/ai-tool-schemas.json');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(
  outPath,
  JSON.stringify(
    {
      toolNames: [...AI_TOOL_NAMES],
      maxRows: AI_TOOL_MAX_ROWS,
      tools: TOOL_SPECS,
    },
    null,
    2,
  ) + '\n',
  'utf8',
);
console.log(`Wrote ${outPath}`);

