import { createHash } from 'node:crypto';
import {
  validationReportSchema,
  type ImportBatchStatus,
  type MappingProfile,
  type PreviewDelimiter,
  type RowIssueCode,
  type TenantContext,
  type ValidationReport,
} from '@reconly/shared';
import { parse } from 'csv-parse';
import iconv from 'iconv-lite';
import type { Pool } from 'pg';
import { withTenant } from '../../../db/tenant.js';
import type { FileStore } from '../../../storage/file-store.js';
import { writeAuditEvent } from '../../audit/audit.repo.js';
import { NonRetryableError } from '../../jobs/jobs.errors.js';
import type { JobHandlerContext } from '../../jobs/jobs.registry.js';
import { normalizeRow, type OrgDefaults } from '../normalize/row.js';

const NO_OP_STATUSES = new Set<ImportBatchStatus>(['committed', 'cancelled']);

const DELIMITER_CHAR: Record<PreviewDelimiter, string> = {
  comma: ',',
  semicolon: ';',
  tab: '\t',
  pipe: '|',
};

const MAX_SAMPLES_OVERALL = 100;
const MAX_SAMPLES_PER_CODE = 10;
const MAX_SAMPLE_CELL_LEN = 100;

async function markBatchFailed(
  pool: Pool,
  ctx: TenantContext,
  batchId: string,
  expectedVersion: number,
  code: string,
  message: string,
): Promise<void> {
  const safeMessage = message.slice(0, 300);
  await withTenant(pool, ctx, async (client) => {
    await client.query(
      `UPDATE import_batches
       SET status = 'failed',
           failure_code = $3,
           failure_message = $4,
           version = version + 1,
           updated_at = now()
       WHERE id = $1 AND version = $2`,
      [batchId, expectedVersion, code, safeMessage],
    );
  });
}

export async function handleImportValidateJob(
  deps: {
    pool: Pool;
    fileStore: FileStore;
    maxImportRows: number;
  },
  jobCtx: JobHandlerContext,
  payload: { orgId: string; userId: string; batchId: string },
): Promise<Record<string, unknown>> {
  if (payload.orgId !== jobCtx.ctx.orgId) {
    throw new NonRetryableError(
      'tenant_mismatch',
      'Payload organization does not match active tenant context',
    );
  }

  const batch = await withTenant(deps.pool, jobCtx.ctx, async (client) => {
    const res = await client.query<{
      id: string;
      status: ImportBatchStatus;
      storage_key: string;
      detected_encoding: string | null;
      detected_delimiter: PreviewDelimiter | null;
      mapping_snapshot: MappingProfile | null;
      version: number;
      default_currency: string;
      timezone: string;
    }>(
      `SELECT ib.id, ib.status, ib.storage_key, ib.detected_encoding,
              ib.detected_delimiter, ib.mapping_snapshot, ib.version,
              o.default_currency, o.timezone
       FROM import_batches ib
       INNER JOIN organizations o ON o.id = ib.org_id
       WHERE ib.id = $1`,
      [payload.batchId],
    );
    return res.rows[0] ?? null;
  });

  if (!batch) {
    throw new NonRetryableError('batch_not_found', 'Import batch not found');
  }

  if (NO_OP_STATUSES.has(batch.status)) {
    return { skipped: true, status: batch.status };
  }

  if (batch.status !== 'mapped' && batch.status !== 'validated') {
    throw new NonRetryableError(
      'import_state_invalid',
      `Batch in status "${batch.status}" cannot be validated`,
    );
  }

  if (!batch.mapping_snapshot || !batch.detected_delimiter || !batch.detected_encoding) {
    throw new NonRetryableError(
      'import_state_invalid',
      'Batch is missing mapping snapshot or preview metadata',
    );
  }

  const fileExists = await deps.fileStore.exists(batch.storage_key);
  if (!fileExists) {
    await markBatchFailed(
      deps.pool,
      jobCtx.ctx,
      batch.id,
      batch.version,
      'storage_file_missing',
      'Stored upload file is missing',
    );
    throw new NonRetryableError('storage_file_missing', 'Stored upload file is missing');
  }

  const orgDefaults: OrgDefaults = {
    defaultCurrency: batch.default_currency,
    timezone: batch.timezone,
  };

  const fileStream = deps.fileStore.getStream(batch.storage_key);
  const textStream =
    batch.detected_encoding === 'windows-1252'
      ? fileStream.pipe(iconv.decodeStream('win1252'))
      : fileStream;

  const parser = textStream.pipe(
    parse({
      delimiter: DELIMITER_CHAR[batch.detected_delimiter],
      relax_column_count: true,
      skip_empty_lines: true,
      bom: true,
      max_record_size: 262_144,
    }),
  );

  let headerNames: string[] | null = null;
  let totalRecords = 0;
  let validRecords = 0;
  let rejectedRecords = 0;
  let warningRecords = 0;
  let duplicateRecords = 0;
  let samplesTruncated = false;

  const seenHashes = new Set<string>();
  const issueCounts = new Map<string, { code: RowIssueCode | 'duplicate_row'; severity: 'error' | 'warning'; count: number }>();
  const sampleCountPerCode = new Map<string, number>();
  const samples: ValidationReport['samples'] = [];

  try {
    for await (const raw of parser) {
      const record = raw as string[];
      if (headerNames === null) {
        headerNames = record.map((h) => h.trim());
        continue;
      }

      totalRecords += 1;
      const recordNumber = totalRecords + 1;

      if (totalRecords > deps.maxImportRows) {
        fileStream.destroy();
        parser.destroy();
        await markBatchFailed(
          deps.pool,
          jobCtx.ctx,
          batch.id,
          batch.version,
          'too_many_rows',
          `Import exceeds maximum of ${deps.maxImportRows} data rows`,
        );
        throw new NonRetryableError(
          'too_many_rows',
          `Import exceeds maximum of ${deps.maxImportRows} data rows`,
        );
      }

      const rowHash = createHash('sha256')
        .update(JSON.stringify(record), 'utf8')
        .digest('hex');

      const combinedIssues: Array<{
        code: RowIssueCode | 'duplicate_row';
        severity: 'error' | 'warning';
        field?: string;
      }> = [];

      if (seenHashes.has(rowHash)) {
        duplicateRecords += 1;
        combinedIssues.push({ code: 'duplicate_row', severity: 'warning' });
      } else {
        seenHashes.add(rowHash);
      }

      const normRes = normalizeRow(
        batch.mapping_snapshot,
        headerNames,
        record,
        recordNumber,
        orgDefaults,
      );

      for (const iss of normRes.issues) {
        combinedIssues.push({
          code: iss.code,
          severity: iss.severity,
          ...(iss.field ? { field: iss.field } : {}),
        });
      }

      const hasError = combinedIssues.some((i) => i.severity === 'error');
      const hasWarning = combinedIssues.some((i) => i.severity === 'warning');

      if (hasError) {
        rejectedRecords += 1;
      } else {
        validRecords += 1;
        if (hasWarning) {
          warningRecords += 1;
        }
      }

      for (const iss of combinedIssues) {
        const key = `${iss.severity}:${iss.code}`;
        const existing = issueCounts.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          issueCounts.set(key, { code: iss.code, severity: iss.severity, count: 1 });
        }
      }

      if (combinedIssues.length > 0) {
        const needsSample =
          samples.length < MAX_SAMPLES_OVERALL &&
          combinedIssues.some((i) => (sampleCountPerCode.get(i.code) ?? 0) < MAX_SAMPLES_PER_CODE);
        if (needsSample) {
          for (const iss of combinedIssues) {
            sampleCountPerCode.set(iss.code, (sampleCountPerCode.get(iss.code) ?? 0) + 1);
          }
          samples.push({
            recordNumber,
            issues: combinedIssues.map((i) => ({
              code: i.code,
              ...(i.field ? { field: i.field } : {}),
            })),
            cells: record.map((c) =>
              c.length > MAX_SAMPLE_CELL_LEN ? c.slice(0, MAX_SAMPLE_CELL_LEN) : c,
            ),
          });
        } else {
          samplesTruncated = true;
        }
      }

      if (totalRecords % 1000 === 0) {
        await jobCtx.setProgress(totalRecords);
      }
    }
  } catch (err) {
    if (err instanceof NonRetryableError) {
      throw err;
    }
    const maybeRecord =
      err && typeof err === 'object' && 'record' in err && typeof err.record === 'number'
        ? err.record
        : undefined;
    const msg =
      maybeRecord !== undefined
        ? `Malformed CSV near record ${maybeRecord}`
        : 'Malformed CSV syntax during validation';
    await markBatchFailed(
      deps.pool,
      jobCtx.ctx,
      batch.id,
      batch.version,
      'csv_parse_error',
      msg,
    );
    throw new NonRetryableError('csv_parse_error', msg);
  }

  if (headerNames === null || headerNames.length === 0) {
    await markBatchFailed(
      deps.pool,
      jobCtx.ctx,
      batch.id,
      batch.version,
      'empty_or_no_header',
      'File contains no header record',
    );
    throw new NonRetryableError('empty_or_no_header', 'File contains no header record');
  }

  if (totalRecords === 0) {
    await markBatchFailed(
      deps.pool,
      jobCtx.ctx,
      batch.id,
      batch.version,
      'no_data_rows',
      'File contains no data rows to validate',
    );
    throw new NonRetryableError('no_data_rows', 'File contains no data rows to validate');
  }

  await jobCtx.setProgress(totalRecords, totalRecords);

  const report = validationReportSchema.parse({
    totalRecords,
    validRecords,
    rejectedRecords,
    warningRecords,
    duplicateRecords,
    issueCounts: Array.from(issueCounts.values()).sort(
      (a, b) => b.count - a.count || a.code.localeCompare(b.code),
    ),
    samples,
    samplesTruncated,
    allRecordsRejected: totalRecords > 0 && rejectedRecords === totalRecords,
  });

  await withTenant(deps.pool, jobCtx.ctx, async (client) => {
    const updateRes = await client.query<{ id: string }>(
      `UPDATE import_batches
       SET status = 'validated',
           validation_report = $3::jsonb,
           row_count = $4,
           error_count = $5,
           valid_row_count = $6,
           duplicate_row_count = $7,
           validated_at = now(),
           failure_code = NULL,
           failure_message = NULL,
           version = version + 1,
           updated_at = now()
       WHERE id = $1 AND version = $2
       RETURNING id`,
      [
        batch.id,
        batch.version,
        JSON.stringify(report),
        totalRecords,
        rejectedRecords,
        validRecords,
        duplicateRecords,
      ],
    );

    if (updateRes.rowCount === 0) {
      throw new Error('Optimistic version conflict while saving validation report');
    }

    if (batch.status !== 'validated') {
      await writeAuditEvent(client, jobCtx.ctx, {
        action: 'import.validated',
        entityType: 'import_batch',
        entityId: batch.id,
        after: {
          totalRecords,
          validRecords,
          rejectedRecords,
          warningRecords,
          duplicateRecords,
          issueCodes: report.issueCounts.map((i) => ({ code: i.code, count: i.count })),
        },
        requestId: jobCtx.job.requestId,
      });
    }
  });

  return {
    status: 'validated',
    totalRecords,
    validRecords,
    rejectedRecords,
    duplicateRecords,
  };
}

