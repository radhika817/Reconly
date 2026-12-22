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
});

export type UploadImportResponse = z.infer<typeof uploadImportResponseSchema>;

export const importBatchesListResponseSchema = z.object({
  items: z.array(importBatchSchema),
  nextCursor: z.string().nullable(),
});

export type ImportBatchesListResponse = z.infer<typeof importBatchesListResponseSchema>;

