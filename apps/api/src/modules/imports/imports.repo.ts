import type {
  DataSourceKind,
  GetImportPreviewResponse,
  GetImportValidationResponse,
  ImportBatch,
  ImportBatchesListResponse,
  ImportBatchStatus,
  ImportPreview,
  TenantContext,
  ValidationReport,
} from '@reconly/shared';
import type { Pool, PoolClient } from 'pg';
import { withTenant } from '../../db/tenant.js';

interface ImportBatchJoinRow {
  id: string;
  source_id: string;
  source_name: string;
  source_kind: DataSourceKind;
  original_filename: string;
  size_bytes: string | number;
  file_sha256: string;
  status: ImportBatchStatus;
  row_count: string | number | null;
  error_count: string | number | null;
  failure_code: string | null;
  failure_message: string | null;
  mapping_profile_id: string | null;
  mapped_at: Date | null;
  validation_report: ValidationReport | null;
  validated_at: Date | null;
  valid_row_count: string | number | null;
  duplicate_row_count: string | number | null;
  committed_at: Date | null;
  committed_row_count: string | number | null;
  skipped_existing_count: string | number | null;
  skipped_rejected_count: string | number | null;
  uploaded_by: string;
  uploader_email: string;
  uploader_display_name: string;
  created_at: Date;
  updated_at: Date;
  version: number;
}

function mapBatchRow(row: ImportBatchJoinRow): ImportBatch {
  return {
    id: row.id,
    sourceId: row.source_id,
    sourceName: row.source_name,
    kind: row.source_kind,
    filename: row.original_filename,
    sizeBytes: Number(row.size_bytes),
    sha256: row.file_sha256,
    status: row.status,
    rowCount: row.row_count === null ? null : Number(row.row_count),
    errorCount: row.error_count === null ? null : Number(row.error_count),
    failure:
      row.failure_code !== null || row.failure_message !== null
        ? {
            code: row.failure_code ?? 'import_failed',
            message: row.failure_message ?? 'Import processing failed',
          }
        : null,
    mappingProfileId: row.mapping_profile_id,
    mappedAt: row.mapped_at ? row.mapped_at.toISOString() : null,
    validationReport: row.validation_report,
    validatedAt: row.validated_at ? row.validated_at.toISOString() : null,
    validRowCount: row.valid_row_count === null ? null : Number(row.valid_row_count),
    duplicateRowCount: row.duplicate_row_count === null ? null : Number(row.duplicate_row_count),
    committedAt: row.committed_at ? row.committed_at.toISOString() : null,
    committedRowCount: row.committed_row_count === null ? null : Number(row.committed_row_count),
    skippedExistingCount: row.skipped_existing_count === null ? null : Number(row.skipped_existing_count),
    skippedRejectedCount: row.skipped_rejected_count === null ? null : Number(row.skipped_rejected_count),
    uploadedBy: {
      id: row.uploaded_by,
      email: row.uploader_email,
      displayName: row.uploader_display_name,
    },
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    version: row.version,
  };
}

function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(
    JSON.stringify({ createdAt: createdAt.toISOString(), id }),
    'utf8',
  ).toString('base64url');
}

function decodeCursor(raw: unknown): { createdAt: string; id: string } | null {
  if (typeof raw !== 'string' || raw.length === 0) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as {
      createdAt?: unknown;
      id?: unknown;
    };
    if (
      typeof parsed.createdAt === 'string' &&
      typeof parsed.id === 'string' &&
      !Number.isNaN(Date.parse(parsed.createdAt)) &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parsed.id)
    ) {
      return { createdAt: parsed.createdAt, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

const SELECT_JOIN_SQL = `
  SELECT ib.id, ib.source_id, ds.name AS source_name, ds.kind AS source_kind,
         ib.original_filename, ib.size_bytes, ib.file_sha256, ib.status,
         ib.row_count, ib.error_count, ib.failure_code, ib.failure_message,
         ib.mapping_profile_id, ib.mapped_at,
         ib.validation_report, ib.validated_at, ib.valid_row_count, ib.duplicate_row_count,
         ib.committed_at, ib.committed_row_count, ib.skipped_existing_count, ib.skipped_rejected_count,
         ib.uploaded_by, u.email AS uploader_email, u.display_name AS uploader_display_name,
         ib.created_at, ib.updated_at, ib.version
  FROM import_batches ib
  INNER JOIN data_sources ds ON ds.id = ib.source_id AND ds.org_id = ib.org_id
  INNER JOIN users u ON u.id = ib.uploaded_by
`;

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export const importsRepo = {
  async insertOrGetBySha256(
    client: PoolClient,
    ctx: TenantContext,
    input: {
      sourceId: string;
      fileSha256: string;
      storageKey: string;
      originalFilename: string;
      sizeBytes: number;
    },
  ): Promise<{ inserted: boolean; batch: ImportBatch }> {
    const insertRes = await client.query<{ id: string }>(
      `INSERT INTO import_batches
         (org_id, source_id, file_sha256, storage_key, original_filename, size_bytes, status, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6, 'uploaded', $7)
       ON CONFLICT (org_id, source_id, file_sha256) DO NOTHING
       RETURNING id`,
      [
        ctx.orgId,
        input.sourceId,
        input.fileSha256,
        input.storageKey,
        input.originalFilename,
        input.sizeBytes,
        ctx.userId,
      ],
    );

    const insertedId = insertRes.rows[0]?.id;
    if (insertedId) {
      const joined = await client.query<ImportBatchJoinRow>(
        `${SELECT_JOIN_SQL} WHERE ib.id = $1`,
        [insertedId],
      );
      return { inserted: true, batch: mapBatchRow(joined.rows[0]!) };
    }

    const existing = await client.query<ImportBatchJoinRow>(
      `${SELECT_JOIN_SQL} WHERE ib.source_id = $1 AND ib.file_sha256 = $2`,
      [input.sourceId, input.fileSha256],
    );
    if (!existing.rows[0]) {
      throw new Error('Conflict on import_batches insert but existing row not found');
    }
    return { inserted: false, batch: mapBatchRow(existing.rows[0]) };
  },

  async getById(
    pool: Pool,
    ctx: TenantContext,
    batchId: string,
  ): Promise<ImportBatch | null> {
    return withTenant(pool, ctx, async (client) => {
      const res = await client.query<ImportBatchJoinRow>(
        `${SELECT_JOIN_SQL} WHERE ib.id = $1`,
        [batchId],
      );
      const row = res.rows[0];
      return row ? mapBatchRow(row) : null;
    });
  },

  async getPreviewById(
    pool: Pool,
    ctx: TenantContext,
    batchId: string,
  ): Promise<GetImportPreviewResponse | null> {
    return withTenant(pool, ctx, async (client) => {
      const res = await client.query<{
        status: ImportBatchStatus;
        preview: ImportPreview | null;
      }>(
        `SELECT status, preview
         FROM import_batches
         WHERE id = $1`,
        [batchId],
      );
      const row = res.rows[0];
      return row ? { status: row.status, preview: row.preview } : null;
    });
  },

  async getForPreviewEnqueue(
    client: PoolClient,
    batchId: string,
  ): Promise<{ id: string; status: ImportBatchStatus; version: number } | null> {
    const res = await client.query<{
      id: string;
      status: ImportBatchStatus;
      version: number;
    }>(
      `SELECT id, status, version
       FROM import_batches
       WHERE id = $1`,
      [batchId],
    );
    return res.rows[0] ?? null;
  },

  async getValidationById(
    pool: Pool,
    ctx: TenantContext,
    batchId: string,
  ): Promise<GetImportValidationResponse | null> {
    return withTenant(pool, ctx, async (client) => {
      const res = await client.query<{
        status: ImportBatchStatus;
        validation_report: ValidationReport | null;
      }>(
        `SELECT status, validation_report
         FROM import_batches
         WHERE id = $1`,
        [batchId],
      );
      const row = res.rows[0];
      return row ? { status: row.status, report: row.validation_report } : null;
    });
  },

  async list(
    pool: Pool,
    ctx: TenantContext,
    params: {
      sourceId?: string;
      status?: string;
      cursor?: unknown;
      limit?: unknown;
    },
  ): Promise<ImportBatchesListResponse> {
    const rawLimit = params.limit === undefined ? DEFAULT_LIMIT : Number(params.limit);
    const limit =
      Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, MAX_LIMIT) : DEFAULT_LIMIT;
    const cursor = decodeCursor(params.cursor);

    const conditions: string[] = [];
    const values: unknown[] = [];

    if (params.sourceId) {
      values.push(params.sourceId);
      conditions.push(`ib.source_id = $${values.length}`);
    }
    if (params.status) {
      values.push(params.status);
      conditions.push(`ib.status = $${values.length}`);
    }
    if (cursor) {
      values.push(cursor.createdAt, cursor.id);
      conditions.push(
        `(ib.created_at, ib.id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`,
      );
    }

    values.push(limit + 1);
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const rows = await withTenant(pool, ctx, async (client) => {
      const res = await client.query<ImportBatchJoinRow>(
        `${SELECT_JOIN_SQL}
         ${whereClause}
         ORDER BY ib.created_at DESC, ib.id DESC
         LIMIT $${values.length}`,
        values,
      );
      return res.rows;
    });

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor = hasMore && lastRow ? encodeCursor(lastRow.created_at, lastRow.id) : null;

    return {
      items: pageRows.map(mapBatchRow),
      nextCursor,
    };
  },
};

