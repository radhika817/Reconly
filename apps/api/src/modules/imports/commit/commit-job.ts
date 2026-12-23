import { createHash } from 'node:crypto';
import {
  importCommitSummarySchema,
  type ImportBatchStatus,
  type MappingProfile,
  type NormalizedRow,
  type PreviewDelimiter,
  type TenantContext,
  type ValidationReport,
} from '@reconly/shared';
import { parse } from 'csv-parse';
import iconv from 'iconv-lite';
import type { Pool, PoolClient } from 'pg';
import { withTenant } from '../../../db/tenant.js';
import type { FileStore } from '../../../storage/file-store.js';
import { writeAuditEvent } from '../../audit/audit.repo.js';
import { NonRetryableError } from '../../jobs/jobs.errors.js';
import type { JobHandlerContext } from '../../jobs/jobs.registry.js';
import { normalizeRow, type OrgDefaults } from '../normalize/row.js';

export const COMMIT_CHUNK_SIZE = 1000;

const DELIMITER_CHAR: Record<PreviewDelimiter, string> = {
  comma: ',',
  semicolon: ';',
  tab: '\t',
  pipe: '|',
};

export function buildPayloadKeys(headerNames: readonly string[]): string[] {
  const counts = new Map<string, number>();
  return headerNames.map((raw) => {
    const base = raw.trim();
    const seen = (counts.get(base) ?? 0) + 1;
    counts.set(base, seen);
    return seen === 1 ? base : `${base}#${seen}`;
  });
}

export function buildRowPayload(
  keys: readonly string[],
  record: readonly string[],
): Record<string, string> {
  const payload: Record<string, string> = {};
  for (let i = 0; i < keys.length; i++) {
    payload[keys[i]!] = record[i] ?? '';
  }
  return payload;
}

export function computeRawRowHash(record: readonly string[]): string {
  return createHash('sha256').update(record.join('\u001F'), 'utf8').digest('hex');
}

interface PendingCommitRow {
  rowNumber: number;
  payloadJson: string;
  rowHash: string;
  normalized: NormalizedRow;
}

async function flushCommitChunk(
  client: PoolClient,
  ctx: TenantContext,
  sourceId: string,
  batchId: string,
  chunk: readonly PendingCommitRow[],
): Promise<{ inserted: number; skippedExisting: number }> {
  if (chunk.length === 0) {
    return { inserted: 0, skippedExisting: 0 };
  }

  const rowNumbers = chunk.map((r) => String(r.rowNumber));
  const payloads = chunk.map((r) => r.payloadJson);
  const rowHashes = chunk.map((r) => r.rowHash);

  const rawInsertRes = await client.query<{ id: string; row_hash: string }>(
    `INSERT INTO raw_records (org_id, source_id, batch_id, row_number, payload, row_hash)
     SELECT $1::uuid, $2::uuid, $3::uuid, t.row_number, t.payload, t.row_hash
     FROM UNNEST($4::bigint[], $5::jsonb[], $6::text[]) AS t(row_number, payload, row_hash)
     ON CONFLICT (org_id, source_id, row_hash) DO NOTHING
     RETURNING id, row_hash`,
    [ctx.orgId, sourceId, batchId, rowNumbers, payloads, rowHashes],
  );

  const rawIdByHash = new Map<string, string>();
  for (const r of rawInsertRes.rows) {
    rawIdByHash.set(r.row_hash, r.id);
  }

  const toInsertTx = chunk.filter((r) => rawIdByHash.has(r.rowHash));
  const skippedExisting = chunk.length - toInsertTx.length;

  if (toInsertTx.length > 0) {
    const rawRecordIds = toInsertTx.map((r) => rawIdByHash.get(r.rowHash)!);
    const kinds = toInsertTx.map((r) => r.normalized.kind);
    const directions = toInsertTx.map((r) => r.normalized.direction);
    const externalIds = toInsertTx.map((r) => r.normalized.externalId);
    const references = toInsertTx.map((r) => r.normalized.reference);
    const referenceAlts = toInsertTx.map((r) => r.normalized.referenceAlt);
    const settlementIds = toInsertTx.map((r) => r.normalized.settlementId);
    const amountsMinor = toInsertTx.map((r) => r.normalized.amountMinor);
    const currencies = toInsertTx.map((r) => r.normalized.currency);
    const grossMinors = toInsertTx.map((r) => r.normalized.grossMinor);
    const feeMinors = toInsertTx.map((r) => r.normalized.feeMinor);
    const taxMinors = toInsertTx.map((r) => r.normalized.taxMinor);
    const netMinors = toInsertTx.map((r) => r.normalized.netMinor);
    const occurredAts = toInsertTx.map((r) => r.normalized.occurredAt);
    const occurredAtPrecisions = toInsertTx.map((r) => r.normalized.occurredAtPrecision);
    const valueDates = toInsertTx.map((r) => r.normalized.valueDate);
    const descriptions = toInsertTx.map((r) => r.normalized.description);
    const statuses = toInsertTx.map((r) => r.normalized.status);
    const flagsJsons = toInsertTx.map((r) => JSON.stringify(r.normalized.flags));

    await client.query(
      `INSERT INTO transactions (
         org_id, source_id, batch_id, raw_record_id,
         kind, direction, external_id, reference, reference_alt, settlement_id,
         amount_minor, currency, gross_minor, fee_minor, tax_minor, net_minor,
         occurred_at, occurred_at_precision, value_date, description, status, flags
       )
       SELECT $1::uuid, $2::uuid, $3::uuid, t.raw_record_id,
              t.kind, t.direction, t.external_id, t.reference, t.reference_alt, t.settlement_id,
              t.amount_minor, t.currency, t.gross_minor, t.fee_minor, t.tax_minor, t.net_minor,
              t.occurred_at, t.occurred_at_precision, t.value_date, t.description, t.status,
              ARRAY(SELECT jsonb_array_elements_text(t.flags_json))
       FROM UNNEST(
         $4::uuid[],
         $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[],
         $11::bigint[], $12::text[], $13::bigint[], $14::bigint[], $15::bigint[], $16::bigint[],
         $17::timestamptz[], $18::text[], $19::date[], $20::text[], $21::text[], $22::jsonb[]
       ) AS t(
         raw_record_id,
         kind, direction, external_id, reference, reference_alt, settlement_id,
         amount_minor, currency, gross_minor, fee_minor, tax_minor, net_minor,
         occurred_at, occurred_at_precision, value_date, description, status, flags_json
       )`,
      [
        ctx.orgId,
        sourceId,
        batchId,
        rawRecordIds,
        kinds,
        directions,
        externalIds,
        references,
        referenceAlts,
        settlementIds,
        amountsMinor,
        currencies,
        grossMinors,
        feeMinors,
        taxMinors,
        netMinors,
        occurredAts,
        occurredAtPrecisions,
        valueDates,
        descriptions,
        statuses,
        flagsJsons,
      ],
    );
  }

  return {
    inserted: toInsertTx.length,
    skippedExisting,
  };
}

export async function handleImportCommitJob(
  deps: {
    pool: Pool;
    fileStore: FileStore;
    onChunkFlushed?: (chunkNumber: number) => Promise<void> | void;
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
      source_id: string;
      status: ImportBatchStatus;
      storage_key: string;
      detected_encoding: string | null;
      detected_delimiter: PreviewDelimiter | null;
      mapping_snapshot: MappingProfile | null;
      validation_report: ValidationReport | null;
      version: number;
      default_currency: string;
      timezone: string;
    }>(
      `SELECT ib.id, ib.source_id, ib.status, ib.storage_key, ib.detected_encoding,
              ib.detected_delimiter, ib.mapping_snapshot, ib.validation_report,
              ib.version, o.default_currency, o.timezone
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

  if (batch.status === 'committed') {
    return { skipped: true, status: 'committed' };
  }

  if (batch.status !== 'validated') {
    throw new NonRetryableError(
      'import_state_invalid',
      `Batch in status "${batch.status}" cannot be committed`,
    );
  }

  if (batch.validation_report?.allRecordsRejected) {
    throw new NonRetryableError(
      'nothing_to_commit',
      'All records in batch were rejected during validation',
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
    throw new NonRetryableError('storage_file_missing', 'Stored upload file is missing');
  }

  const orgDefaults: OrgDefaults = {
    defaultCurrency: batch.default_currency,
    timezone: batch.timezone,
  };

  let committed = 0;
  let skippedExisting = 0;
  let skippedRejected = 0;
  let skippedInFileDuplicates = 0;

  await withTenant(deps.pool, jobCtx.ctx, async (client) => {
    const locked = await client.query<{ status: ImportBatchStatus; version: number }>(
      `SELECT status, version FROM import_batches WHERE id = $1 FOR UPDATE`,
      [batch.id],
    );
    const current = locked.rows[0];
    if (!current || current.status !== 'validated') {
      throw new NonRetryableError(
        'import_state_invalid',
        'Batch state changed before commit began',
      );
    }

    const fileStream = deps.fileStore.getStream(batch.storage_key);
    const textStream =
      batch.detected_encoding === 'windows-1252'
        ? fileStream.pipe(iconv.decodeStream('win1252'))
        : fileStream;

    const parser = textStream.pipe(
      parse({
        delimiter: DELIMITER_CHAR[batch.detected_delimiter!],
        relax_column_count: true,
        skip_empty_lines: true,
        bom: true,
        max_record_size: 262_144,
      }),
    );

    let headerNames: string[] | null = null;
    let payloadKeys: string[] = [];
    let dataRowCount = 0;
    let chunkNumber = 0;
    const seenHashes = new Set<string>();
    let chunk: PendingCommitRow[] = [];

    for await (const raw of parser) {
      const record = raw as string[];
      if (headerNames === null) {
        headerNames = record.map((h) => h.trim());
        payloadKeys = buildPayloadKeys(headerNames);
        continue;
      }

      dataRowCount += 1;
      const recordNumber = dataRowCount + 1;
      const rowHash = computeRawRowHash(record);

      if (seenHashes.has(rowHash)) {
        skippedInFileDuplicates += 1;
        continue;
      }
      seenHashes.add(rowHash);

      const normRes = normalizeRow(
        batch.mapping_snapshot!,
        headerNames,
        record,
        recordNumber,
        orgDefaults,
      );
      if (!normRes.normalized) {
        skippedRejected += 1;
        continue;
      }

      chunk.push({
        rowNumber: recordNumber,
        payloadJson: JSON.stringify(buildRowPayload(payloadKeys, record)),
        rowHash,
        normalized: normRes.normalized,
      });

      if (chunk.length >= COMMIT_CHUNK_SIZE) {
        const res = await flushCommitChunk(
          client,
          jobCtx.ctx,
          batch.source_id,
          batch.id,
          chunk,
        );
        committed += res.inserted;
        skippedExisting += res.skippedExisting;
        chunk = [];
        chunkNumber += 1;
        if (deps.onChunkFlushed) {
          await deps.onChunkFlushed(chunkNumber);
        }
        await jobCtx.setProgress(dataRowCount);
      }
    }

    if (chunk.length > 0) {
      const res = await flushCommitChunk(
        client,
        jobCtx.ctx,
        batch.source_id,
        batch.id,
        chunk,
      );
      committed += res.inserted;
      skippedExisting += res.skippedExisting;
      chunkNumber += 1;
      if (deps.onChunkFlushed) {
        await deps.onChunkFlushed(chunkNumber);
      }
    }

    if (committed === 0 && skippedExisting === 0) {
      throw new NonRetryableError(
        'nothing_to_commit',
        'No valid rows were available to commit',
      );
    }

    await jobCtx.setProgress(dataRowCount, dataRowCount);

    const updateRes = await client.query<{ id: string }>(
      `UPDATE import_batches
       SET status = 'committed',
           committed_at = now(),
           committed_row_count = $3,
           skipped_existing_count = $4,
           skipped_rejected_count = $5,
           version = version + 1,
           updated_at = now()
       WHERE id = $1 AND version = $2
       RETURNING id`,
      [batch.id, current.version, committed, skippedExisting, skippedRejected],
    );

    if (updateRes.rowCount === 0) {
      throw new Error('Optimistic version conflict while committing import batch');
    }

    await writeAuditEvent(client, jobCtx.ctx, {
      action: 'import.committed',
      entityType: 'import_batch',
      entityId: batch.id,
      after: {
        committed,
        skippedExisting,
        skippedRejected,
        skippedInFileDuplicates,
      },
      requestId: jobCtx.job.requestId,
    });
  });

  return importCommitSummarySchema.parse({
    committed,
    skippedExisting,
    skippedRejected,
    skippedInFileDuplicates,
  });
}

