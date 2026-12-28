import { z } from 'zod';
import {
  exceptionSeveritySchema,
  exceptionStatusSchema,
} from './exceptions.js';
import {
  isoDateSchema,
  matchGroupOutcomeSchema,
  reconRunStatusSchema,
} from './recon.js';

const signedIntegerStringSchema = z
  .string()
  .regex(/^-?(0|[1-9]\d{0,18})$/, 'Must be a signed integer string of minor units');

export const currencyMinorAmountSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/),
  minor: signedIntegerStringSchema,
});
export type CurrencyMinorAmount = z.infer<typeof currencyMinorAmountSchema>;

export const dashboardSummaryResponseSchema = z.object({
  run: z
    .object({
      id: z.string().uuid(),
      asOf: isoDateSchema,
      ruleSetVersion: z.number().int().positive(),
      finishedAt: z.string(),
    })
    .nullable(),
  imports: z.object({
    gatewayTransactions: z.number().int().nonnegative(),
    bankTransactions: z.number().int().nonnegative(),
    lastImport: z
      .object({
        id: z.string().uuid(),
        filename: z.string(),
        committedAt: z.string(),
      })
      .nullable(),
  }),
  reconciliation: z.object({
    transactions: z.number().int().nonnegative(),
    groups: z.number().int().nonnegative(),
    matched: z.object({
      count: z.number().int().nonnegative(),
      amountMinor: z.array(currencyMinorAmountSchema),
    }),
    byOutcome: z.array(
      z.object({
        outcome: matchGroupOutcomeSchema,
        count: z.number().int().nonnegative(),
        expectedMinor: z.array(currencyMinorAmountSchema),
        observedMinor: z.array(currencyMinorAmountSchema),
        diffMinor: z.array(currencyMinorAmountSchema),
      }),
    ),
  }),
  exceptions: z.object({
    openTotal: z.number().int().nonnegative(),
    bySeverity: z.object({
      low: z.number().int().nonnegative(),
      medium: z.number().int().nonnegative(),
      high: z.number().int().nonnegative(),
    }),
    byStatus: z.record(exceptionStatusSchema, z.number().int().nonnegative()),
    awaitingApproval: z.number().int().nonnegative(),
    resolvedLast7Days: z.number().int().nonnegative(),
  }),
  recent: z.object({
    imports: z.array(
      z.object({
        id: z.string().uuid(),
        filename: z.string(),
        sourceName: z.string(),
        status: z.string(),
        rowCount: z.number().int().nonnegative().nullable(),
        createdAt: z.string(),
      }),
    ),
    runs: z.array(
      z.object({
        id: z.string().uuid(),
        asOf: isoDateSchema,
        status: reconRunStatusSchema,
        transactionCount: z.number().int().nonnegative().nullable(),
        createdAt: z.string(),
        finishedAt: z.string().nullable(),
      }),
    ),
  }),
});
export type DashboardSummaryResponse = z.infer<typeof dashboardSummaryResponseSchema>;

export const dashboardTrendsPointSchema = z.object({
  runId: z.string().uuid(),
  asOf: isoDateSchema,
  transactions: z.number().int().nonnegative(),
  matched: z.number().int().nonnegative(),
  exceptionsOpened: z.number().int().nonnegative(),
  byOutcome: z.record(matchGroupOutcomeSchema, z.number().int().nonnegative()),
});
export type DashboardTrendsPoint = z.infer<typeof dashboardTrendsPointSchema>;

export const dashboardTrendsResponseSchema = z.object({
  points: z.array(dashboardTrendsPointSchema),
});
export type DashboardTrendsResponse = z.infer<typeof dashboardTrendsResponseSchema>;

export const transactionKindSchema = z.enum([
  'payment',
  'refund',
  'chargeback',
  'settlement',
  'bank_credit',
  'bank_debit',
]);
export type TransactionKind = z.infer<typeof transactionKindSchema>;

export const transactionDirectionSchema = z.enum(['credit', 'debit']);
export type TransactionDirection = z.infer<typeof transactionDirectionSchema>;

export const transactionSourceKindSchema = z.enum(['gateway', 'bank']);

export const transactionListItemSchema = z.object({
  id: z.string().uuid(),
  source: z.object({
    id: z.string().uuid(),
    name: z.string(),
    kind: transactionSourceKindSchema,
  }),
  kind: transactionKindSchema,
  direction: transactionDirectionSchema,
  externalId: z.string().nullable(),
  reference: z.string().nullable(),
  referenceAlt: z.string().nullable(),
  settlementId: z.string().nullable(),
  amountMinor: signedIntegerStringSchema,
  currency: z.string().regex(/^[A-Z]{3}$/),
  gross: signedIntegerStringSchema.nullable(),
  fee: signedIntegerStringSchema.nullable(),
  tax: signedIntegerStringSchema.nullable(),
  net: signedIntegerStringSchema.nullable(),
  occurredAt: z.string().nullable(),
  valueDate: isoDateSchema,
  status: z.string().nullable(),
  flags: z.array(z.string()),
});
export type TransactionListItem = z.infer<typeof transactionListItemSchema>;

export const transactionsListResponseSchema = z.object({
  items: z.array(transactionListItemSchema),
  nextCursor: z.string().nullable(),
});
export type TransactionsListResponse = z.infer<typeof transactionsListResponseSchema>;

export const transactionDetailResponseSchema = z.object({
  transaction: transactionListItemSchema,
  rawPayload: z.record(z.unknown()),
  importBatch: z.object({
    id: z.string().uuid(),
    filename: z.string(),
    rowNumber: z.number().int().positive(),
  }),
  reconciliation: z
    .object({
      runId: z.string().uuid(),
      groupId: z.string().uuid(),
      outcome: matchGroupOutcomeSchema,
      rule: z.string(),
      stage: z.number().int().min(1).max(5),
    })
    .nullable(),
  openException: z
    .object({
      id: z.string().uuid(),
      status: exceptionStatusSchema,
      severity: exceptionSeveritySchema,
    })
    .nullable(),
});
export type TransactionDetailResponse = z.infer<typeof transactionDetailResponseSchema>;

export const EXPORT_KINDS = ['exceptions', 'transactions', 'run_results'] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];
export const exportKindSchema = z.enum(EXPORT_KINDS);

export const EXPORT_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'expired'] as const;
export type ExportStatus = (typeof EXPORT_STATUSES)[number];
export const exportStatusSchema = z.enum(EXPORT_STATUSES);

export const exceptionsExportParamsSchema = z
  .object({
    status: exceptionStatusSchema.optional(),
    outcome: matchGroupOutcomeSchema.optional(),
    severity: exceptionSeveritySchema.optional(),
    assigneeId: z.string().uuid().optional(),
    runId: z.string().uuid().optional(),
  })
  .strict();

export const transactionsExportParamsSchema = z
  .object({
    sourceId: z.string().uuid().optional(),
    sourceKind: transactionSourceKindSchema.optional(),
    kind: transactionKindSchema.optional(),
    direction: transactionDirectionSchema.optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    reference: z.string().trim().min(1).max(200).optional(),
    amountMinorFrom: signedIntegerStringSchema.optional(),
    amountMinorTo: signedIntegerStringSchema.optional(),
    valueDateFrom: isoDateSchema.optional(),
    valueDateTo: isoDateSchema.optional(),
    status: z.string().trim().min(1).max(100).optional(),
    batchId: z.string().uuid().optional(),
  })
  .strict();

export const runResultsExportParamsSchema = z
  .object({
    runId: z.string().uuid(),
  })
  .strict();

export const createExportRequestSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('exceptions'),
    params: exceptionsExportParamsSchema.default({}),
  }),
  z.object({
    kind: z.literal('transactions'),
    params: transactionsExportParamsSchema.default({}),
  }),
  z.object({
    kind: z.literal('run_results'),
    params: runResultsExportParamsSchema,
  }),
]);
export type CreateExportRequest = z.infer<typeof createExportRequestSchema>;

export const exportResponseSchema = z.object({
  id: z.string().uuid(),
  kind: exportKindSchema,
  params: z.record(z.unknown()),
  status: exportStatusSchema,
  jobId: z.string().uuid().nullable(),
  filename: z.string(),
  sizeBytes: z.number().int().nonnegative().nullable(),
  rowCount: z.number().int().nonnegative().nullable(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  failure: z
    .object({
      code: z.string(),
      message: z.string(),
    })
    .nullable(),
  createdBy: z.object({
    id: z.string().uuid(),
    email: z.string(),
    displayName: z.string(),
  }),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  downloadUrl: z.string().nullable(),
});
export type ExportResponse = z.infer<typeof exportResponseSchema>;

export const createExportResponseSchema = z.object({
  export: exportResponseSchema,
  jobId: z.string().uuid(),
});
export type CreateExportResponse = z.infer<typeof createExportResponseSchema>;

export const exportsListResponseSchema = z.object({
  items: z.array(exportResponseSchema),
  nextCursor: z.string().nullable(),
});
export type ExportsListResponse = z.infer<typeof exportsListResponseSchema>;

