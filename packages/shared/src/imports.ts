import { z } from 'zod';

export const DATA_SOURCE_KINDS = ['gateway', 'bank'] as const;

export type DataSourceKind = (typeof DATA_SOURCE_KINDS)[number];

export const dataSourceKindSchema = z.enum(DATA_SOURCE_KINDS);

export const createSourceRequestSchema = z.object({
  kind: dataSourceKindSchema,
  name: z
    .string()
    .trim()
    .min(1, 'Source name is required')
    .max(120, 'Source name must be at most 120 characters'),
});

export type CreateSourceRequest = z.infer<typeof createSourceRequestSchema>;

export const dataSourceSchema = z.object({
  id: z.string().uuid(),
  orgId: z.string().uuid(),
  kind: dataSourceKindSchema,
  name: z.string(),
  mappingProfile: z.record(z.unknown()).nullable(),
  createdAt: z.string(),
  createdBy: z.string().uuid(),
});

export type DataSource = z.infer<typeof dataSourceSchema>;

export const sourcesListResponseSchema = z.object({
  items: z.array(dataSourceSchema),
});

export type SourcesListResponse = z.infer<typeof sourcesListResponseSchema>;

export const IMPORT_BATCH_STATUSES = [
  'uploaded',
  'previewed',
  'mapped',
  'validated',
  'committed',
  'failed',
  'cancelled',
] as const;

export type ImportBatchStatus = (typeof IMPORT_BATCH_STATUSES)[number];

export const importBatchStatusSchema = z.enum(IMPORT_BATCH_STATUSES);

export const PREVIEW_WARNING_CODES = [
  'encoding_assumed',
  'delimiter_low_confidence',
  'single_column',
  'duplicate_header',
  'empty_header',
  'ragged_row',
  'formula_like_cells',
  'no_data_rows',
  'preview_truncated',
  'cell_truncated',
  'mixed_line_endings',
] as const;

export type PreviewWarningCode = (typeof PREVIEW_WARNING_CODES)[number];

export const previewWarningCodeSchema = z.enum(PREVIEW_WARNING_CODES);

export const PREVIEW_DELIMITERS = ['comma', 'semicolon', 'tab', 'pipe'] as const;
export type PreviewDelimiter = (typeof PREVIEW_DELIMITERS)[number];

export const PREVIEW_DETECTED_TYPES = [
  'empty',
  'integer',
  'decimal',
  'date',
  'datetime',
  'text',
  'mixed',
] as const;
export type PreviewDetectedType = (typeof PREVIEW_DETECTED_TYPES)[number];

export const importPreviewColumnSchema = z.object({
  index: z.number().int().nonnegative(),
  name: z.string(),
  normalizedName: z.string(),
  detectedType: z.enum(PREVIEW_DETECTED_TYPES),
  numberFormat: z.enum(['plain', 'western_grouping', 'indian_grouping', 'mixed']).optional(),
  dateFormatCandidates: z.array(z.string()).optional(),
  nonEmptyCount: z.number().int().nonnegative(),
  emptyCount: z.number().int().nonnegative(),
  formulaLikeCount: z.number().int().nonnegative(),
});

export type ImportPreviewColumn = z.infer<typeof importPreviewColumnSchema>;

export const importPreviewWarningSchema = z.object({
  code: previewWarningCodeSchema,
  message: z.string(),
  record: z.number().int().positive().optional(),
});

export type ImportPreviewWarning = z.infer<typeof importPreviewWarningSchema>;

export const importPreviewSchema = z.object({
  encoding: z.object({
    name: z.enum(['utf-8', 'windows-1252']),
    hasBom: z.boolean(),
    assumed: z.boolean(),
  }),
  delimiter: z.object({
    name: z.enum(PREVIEW_DELIMITERS),
    confidence: z.enum(['high', 'medium', 'low']),
  }),
  lineEnding: z.enum(['lf', 'crlf', 'cr', 'mixed']),
  headerFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  columns: z.array(importPreviewColumnSchema),
  rows: z.array(z.array(z.string())).max(50),
  previewRowCount: z.number().int().nonnegative().max(50),
  moreRowsAvailable: z.boolean(),
  truncated: z.boolean(),
  warnings: z.array(importPreviewWarningSchema),
});

export type ImportPreview = z.infer<typeof importPreviewSchema>;

export const importBatchFailureSchema = z.object({
  code: z.string(),
  message: z.string(),
});

export type ImportBatchFailure = z.infer<typeof importBatchFailureSchema>;

export const ROW_ISSUE_CODES_FOR_VALIDATION = [
  'missing_required_field',
  'invalid_amount',
  'amount_precision_loss',
  'amount_not_positive',
  'amount_out_of_range',
  'invalid_currency',
  'invalid_date',
  'nonexistent_local_time',
  'ambiguous_local_time',
  'unknown_kind',
  'invalid_direction',
  'debit_and_credit_both',
  'debit_and_credit_neither',
  'ragged_row',
  'net_mismatch',
  'duplicate_row',
] as const;

export const validationIssueCodeSchema = z.enum(ROW_ISSUE_CODES_FOR_VALIDATION);

export const validationReportSchema = z.object({
  totalRecords: z.number().int().nonnegative(),
  validRecords: z.number().int().nonnegative(),
  rejectedRecords: z.number().int().nonnegative(),
  warningRecords: z.number().int().nonnegative(),
  duplicateRecords: z.number().int().nonnegative(),
  issueCounts: z.array(
    z.object({
      code: validationIssueCodeSchema,
      severity: z.enum(['error', 'warning']),
      count: z.number().int().positive(),
    }),
  ),
  samples: z.array(
    z.object({
      recordNumber: z.number().int().positive(),
      issues: z.array(
        z.object({
          code: validationIssueCodeSchema,
          field: z.string().optional(),
        }),
      ),
      cells: z.array(z.string()),
    }),
  ),
  samplesTruncated: z.boolean(),
  allRecordsRejected: z.boolean(),
});

export type ValidationReport = z.infer<typeof validationReportSchema>;

export const getImportValidationResponseSchema = z.object({
  status: importBatchStatusSchema,
  report: validationReportSchema.nullable(),
});

export type GetImportValidationResponse = z.infer<typeof getImportValidationResponseSchema>;

export const triggerImportValidationResponseSchema = z.object({
  jobId: z.string().uuid(),
});

export type TriggerImportValidationResponse = z.infer<typeof triggerImportValidationResponseSchema>;

export const importCommitSummarySchema = z.object({
  committed: z.number().int().nonnegative(),
  skippedExisting: z.number().int().nonnegative(),
  skippedRejected: z.number().int().nonnegative(),
  skippedInFileDuplicates: z.number().int().nonnegative(),
});

export type ImportCommitSummary = z.infer<typeof importCommitSummarySchema>;

export const triggerImportCommitResponseSchema = z.object({
  jobId: z.string().uuid(),
});

export type TriggerImportCommitResponse = z.infer<typeof triggerImportCommitResponseSchema>;

export const importBatchSchema = z.object({
  id: z.string().uuid(),
  sourceId: z.string().uuid(),
  sourceName: z.string(),
  kind: dataSourceKindSchema,
  filename: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  sha256: z.string().length(64),
  status: importBatchStatusSchema,
  rowCount: z.number().int().nonnegative().nullable(),
  errorCount: z.number().int().nonnegative().nullable(),
  failure: importBatchFailureSchema.nullable(),
  mappingProfileId: z.string().uuid().nullable(),
  mappedAt: z.string().nullable(),
  validationReport: validationReportSchema.nullable(),
  validatedAt: z.string().nullable(),
  validRowCount: z.number().int().nonnegative().nullable(),
  duplicateRowCount: z.number().int().nonnegative().nullable(),
  committedAt: z.string().nullable(),
  committedRowCount: z.number().int().nonnegative().nullable(),
  skippedExistingCount: z.number().int().nonnegative().nullable(),
  skippedRejectedCount: z.number().int().nonnegative().nullable(),
  uploadedBy: z.object({
    id: z.string().uuid(),
    email: z.string().email(),
    displayName: z.string(),
  }),
  createdAt: z.string(),
  updatedAt: z.string(),
  version: z.number().int().positive(),
});

export type ImportBatch = z.infer<typeof importBatchSchema>;

export const uploadImportResponseSchema = z.object({
  batch: importBatchSchema,
  duplicate: z.boolean(),
  jobId: z.string().uuid().nullable(),
});

export type UploadImportResponse = z.infer<typeof uploadImportResponseSchema>;

export const getImportPreviewResponseSchema = z.object({
  status: importBatchStatusSchema,
  preview: importPreviewSchema.nullable(),
});

export type GetImportPreviewResponse = z.infer<typeof getImportPreviewResponseSchema>;

export const triggerImportPreviewResponseSchema = z.object({
  jobId: z.string().uuid(),
});

export type TriggerImportPreviewResponse = z.infer<typeof triggerImportPreviewResponseSchema>;

export const importBatchesListResponseSchema = z.object({
  items: z.array(importBatchSchema),
  nextCursor: z.string().nullable(),
});

export type ImportBatchesListResponse = z.infer<typeof importBatchesListResponseSchema>;

