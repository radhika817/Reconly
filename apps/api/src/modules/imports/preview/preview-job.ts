import type { Readable } from 'node:stream';
import type { ImportBatchStatus, ImportPreview, TenantContext } from '@reconly/shared';
import type { Pool } from 'pg';
import { withTenant } from '../../../db/tenant.js';
import type { FileStore } from '../../../storage/file-store.js';
import { writeAuditEvent } from '../../audit/audit.repo.js';
import { NonRetryableError } from '../../jobs/jobs.errors.js';
import type { JobHandlerContext } from '../../jobs/jobs.registry.js';
import { buildPreview } from './build-preview.js';
import { PreviewParseError } from './delimiter.js';

const NO_OP_STATUSES = new Set<ImportBatchStatus>([
  'mapped',
  'validated',
  'committed',
  'cancelled',
]);

export async function readStreamHead(
  stream: Readable,
  maxBytes: number,
): Promise<{ buffer: Buffer; wasByteTruncated: boolean }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const finish = (wasByteTruncated: boolean) => {
      if (settled) return;
      settled = true;
      const combined = Buffer.concat(chunks, Math.min(total, maxBytes));
      resolve({ buffer: combined, wasByteTruncated });
    };

    stream.on('data', (chunk: Buffer) => {
      if (settled) return;
      const remaining = maxBytes - total;
      if (chunk.length > remaining) {
        if (remaining > 0) {
          chunks.push(chunk.subarray(0, remaining));
          total += remaining;
        }
        stream.destroy();
        finish(true);
        return;
      }
      chunks.push(chunk);
      total += chunk.length;
    });

    stream.on('end', () => finish(false));
    stream.on('close', () => finish(false));
    stream.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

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

export async function handleImportPreviewJob(
  deps: {
    pool: Pool;
    fileStore: FileStore;
    previewMaxBytes: number;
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
      version: number;
    }>(
      `SELECT id, status, storage_key, version
       FROM import_batches
       WHERE id = $1`,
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

  let sample: { buffer: Buffer; wasByteTruncated: boolean };
  try {
    sample = await readStreamHead(
      deps.fileStore.getStream(batch.storage_key),
      deps.previewMaxBytes,
    );
  } catch (err) {
    const isEnoent =
      err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT';
    if (isEnoent) {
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
    throw err;
  }

  let preview: ImportPreview;
  try {
    preview = buildPreview(sample.buffer, {
      wasByteTruncated: sample.wasByteTruncated,
    });
  } catch (err) {
    if (err instanceof PreviewParseError) {
      await markBatchFailed(
        deps.pool,
        jobCtx.ctx,
        batch.id,
        batch.version,
        err.code,
        err.message,
      );
      throw new NonRetryableError(err.code, err.message);
    }
    throw err;
  }

  await withTenant(deps.pool, jobCtx.ctx, async (client) => {
    const updateRes = await client.query<{ id: string }>(
      `UPDATE import_batches
       SET status = 'previewed',
           preview = $3::jsonb,
           detected_encoding = $4,
           detected_delimiter = $5,
           header_fingerprint = $6,
           previewed_at = now(),
           failure_code = NULL,
           failure_message = NULL,
           version = version + 1,
           updated_at = now()
       WHERE id = $1 AND version = $2
       RETURNING id`,
      [
        batch.id,
        batch.version,
        JSON.stringify(preview),
        preview.encoding.name,
        preview.delimiter.name,
        preview.headerFingerprint,
      ],
    );

    if (updateRes.rowCount === 0) {
      throw new Error('Optimistic version conflict while saving import preview');
    }

    if (batch.status !== 'previewed') {
      await writeAuditEvent(client, jobCtx.ctx, {
        action: 'import.previewed',
        entityType: 'import_batch',
        entityId: batch.id,
        after: {
          delimiter: preview.delimiter.name,
          encoding: preview.encoding.name,
          columnCount: preview.columns.length,
          headerFingerprint: preview.headerFingerprint,
          warningCodes: preview.warnings.map((w) => w.code),
        },
        requestId: jobCtx.job.requestId,
      });
    }
  });

  return {
    status: 'previewed',
    columnCount: preview.columns.length,
    previewRowCount: preview.previewRowCount,
  };
}

