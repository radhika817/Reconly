import { createHash } from 'node:crypto';
import type { WriteStream } from 'node:fs';
import {
  formatMinorUnitsPlain,
  type ExportKind,
  type TenantContext,
} from '@reconly/shared';
import type { Pool, PoolClient } from 'pg';
import { withTenant } from '../../db/tenant.js';
import type { LocalFileStore } from '../../storage/file-store.js';
import { writeAuditEvent } from '../audit/audit.repo.js';
import { NonRetryableError } from '../jobs/jobs.errors.js';
import type { JobHandlerContext } from '../jobs/jobs.registry.js';
import {
  buildTransactionsWhereClause,
  type TransactionFilterOptions,
} from '../transactions/transactions.repo.js';
import { formatCsvRow, type CsvCell } from './csv-writer.js';

const CURSOR_FETCH_SIZE = 5_000;

async function writeChunk(stream: WriteStream, chunk: string): Promise<void> {
  if (!stream.write(chunk, 'utf8')) {
    await new Promise<void>((resolve, reject) => {
      const onDrain = () => {
        cleanup();
        resolve();
      };
      const onError = (err: Error) => {
        cleanup();
        reject(err);
      };
      const cleanup = () => {
        stream.off('drain', onDrain);
        stream.off('error', onError);
      };
      stream.on('drain', onDrain);
      stream.on('error', onError);
    });
  }
}

async function closeWriteStream(stream: WriteStream): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    stream.end(() => resolve());
    stream.on('error', reject);
  });
}

function buildCursorQuery(
  orgId: string,
  kind: ExportKind,
  params: Record<string, unknown>,
): { header: string[]; sql: string; sqlParams: unknown[] } {
  if (kind === 'transactions') {
    const filters = params as TransactionFilterOptions;
    const { clauses, params: sqlParams } = buildTransactionsWhereClause(orgId, filters, 1);
    return {
      header: [
        'transaction_id',
        'source_name',
        'source_kind',
        'kind',
        'direction',
        'external_id',
        'reference',
        'reference_alt',
        'settlement_id',
        'currency',
        'amount',
        'gross',
        'fee',
        'tax',
        'net',
        'occurred_at',
        'value_date',
        'status',
        'flags',
      ],
      sql: `SELECT
              t.id,
              ds.name AS source_name,
              ds.kind AS source_kind,
              t.kind,
              t.direction,
              t.external_id,
              t.reference,
              t.reference_alt,
              t.settlement_id,
              t.currency,
              t.amount_minor::text AS amount_minor,
              t.gross_minor::text AS gross_minor,
              t.fee_minor::text AS fee_minor,
              t.tax_minor::text AS tax_minor,
              t.net_minor::text AS net_minor,
              to_char(t.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
              to_char(t.value_date, 'YYYY-MM-DD') AS value_date,
              t.status,
              array_to_string(t.flags, ';') AS flags
            FROM transactions t
            JOIN data_sources ds ON ds.id = t.source_id AND ds.org_id = t.org_id
            WHERE ${clauses.join(' AND ')}
            ORDER BY t.occurred_at DESC NULLS LAST, t.id DESC`,
      sqlParams,
    };
  }

  if (kind === 'exceptions') {
    const clauses: string[] = ['e.org_id = $1'];
    const sqlParams: unknown[] = [orgId];
    const push = (v: unknown) => {
      sqlParams.push(v);
      return `$${sqlParams.length}`;
    };
    if (typeof params.status === 'string') clauses.push(`e.status = ${push(params.status)}`);
    if (typeof params.outcome === 'string') clauses.push(`e.outcome = ${push(params.outcome)}`);
    if (typeof params.severity === 'string') clauses.push(`e.severity = ${push(params.severity)}`);
    if (typeof params.assigneeId === 'string')
      clauses.push(`e.assignee_id = ${push(params.assigneeId)}::uuid`);
    if (typeof params.runId === 'string')
      clauses.push(`e.last_run_id = ${push(params.runId)}::uuid`);

    return {
      header: [
        'exception_id',
        'outcome',
        'severity',
        'status',
        'resolution_kind',
        'resolution_action',
        'resolution_reason',
        'assignee_email',
        'currency',
        'expected',
        'observed',
        'difference',
        'basis',
        'opened_as_of',
        'opened_run_id',
        'last_run_id',
        'created_at',
        'resolved_at',
      ],
      sql: `SELECT
              e.id,
              e.outcome,
              e.severity,
              e.status,
              e.resolution_kind,
              e.resolution_action,
              e.resolution_reason,
              u.email AS assignee_email,
              COALESCE((
                SELECT t.currency
                FROM match_group_members m
                JOIN transactions t ON t.id = m.transaction_id AND t.org_id = m.org_id
                WHERE m.org_id = e.org_id AND m.group_id = e.match_group_id
                LIMIT 1
              ), 'INR') AS currency,
              mg.expected_minor::text AS expected_minor,
              mg.observed_minor::text AS observed_minor,
              mg.diff_minor::text AS diff_minor,
              e.basis_minor::text AS basis_minor,
              to_char(r_open.as_of, 'YYYY-MM-DD') AS opened_as_of,
              e.opened_run_id,
              e.last_run_id,
              to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
              to_char(e.resolved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS resolved_at
            FROM exceptions e
            JOIN match_groups mg ON mg.id = e.match_group_id AND mg.org_id = e.org_id
            JOIN recon_runs r_open ON r_open.id = e.opened_run_id AND r_open.org_id = e.org_id
            LEFT JOIN users u ON u.id = e.assignee_id
            WHERE ${clauses.join(' AND ')}
            ORDER BY
              CASE e.severity WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END ASC,
              e.created_at DESC,
              e.id DESC`,
      sqlParams,
    };
  }

  // kind === 'run_results'
  const runId = String(params.runId);
  return {
    header: [
      'run_id',
      'group_index',
      'group_id',
      'outcome',
      'rule_id',
      'stage',
      'confidence_class',
      'currency',
      'expected',
      'observed',
      'difference',
      'member_role',
      'transaction_id',
      'source_name',
      'kind',
      'direction',
      'reference',
      'member_amount',
      'value_date',
    ],
    sql: `SELECT
            mg.run_id,
            mg.group_index,
            mg.id AS group_id,
            mg.outcome,
            mg.rule_id,
            mg.stage,
            mg.confidence_class,
            t.currency,
            mg.expected_minor::text AS expected_minor,
            mg.observed_minor::text AS observed_minor,
            mg.diff_minor::text AS diff_minor,
            m.role AS member_role,
            t.id AS transaction_id,
            ds.name AS source_name,
            t.kind,
            t.direction,
            t.reference,
            t.amount_minor::text AS amount_minor,
            to_char(t.value_date, 'YYYY-MM-DD') AS value_date
          FROM match_groups mg
          JOIN match_group_members m ON m.group_id = mg.id AND m.org_id = mg.org_id
          JOIN transactions t ON t.id = m.transaction_id AND t.org_id = m.org_id
          JOIN data_sources ds ON ds.id = t.source_id AND ds.org_id = t.org_id
          WHERE mg.org_id = $1 AND mg.run_id = $2::uuid
          ORDER BY mg.group_index ASC, m.role ASC, t.occurred_at ASC NULLS LAST, t.id ASC`,
    sqlParams: [orgId, runId],
  };
}

function rowToCsvCells(kind: ExportKind, row: Record<string, unknown>): CsvCell[] {
  const txt = (v: unknown): CsvCell => ({
    value: v === null || v === undefined ? '' : String(v),
    kind: 'text',
  });
  const money = (minor: unknown, currency: string): CsvCell => ({
    value:
      minor === null || minor === undefined ? '' : formatMinorUnitsPlain(String(minor), currency),
    kind: 'numeric',
  });
  const num = (v: unknown): CsvCell => ({
    value: v === null || v === undefined ? '' : String(v),
    kind: 'numeric',
  });

  const currency = String(row.currency ?? 'INR');

  if (kind === 'transactions') {
    return [
      txt(row.id),
      txt(row.source_name),
      txt(row.source_kind),
      txt(row.kind),
      txt(row.direction),
      txt(row.external_id),
      txt(row.reference),
      txt(row.reference_alt),
      txt(row.settlement_id),
      txt(currency),
      money(row.amount_minor, currency),
      money(row.gross_minor, currency),
      money(row.fee_minor, currency),
      money(row.tax_minor, currency),
      money(row.net_minor, currency),
      txt(row.occurred_at),
      txt(row.value_date),
      txt(row.status),
      txt(row.flags),
    ];
  }

  if (kind === 'exceptions') {
    return [
      txt(row.id),
      txt(row.outcome),
      txt(row.severity),
      txt(row.status),
      txt(row.resolution_kind),
      txt(row.resolution_action),
      txt(row.resolution_reason),
      txt(row.assignee_email),
      txt(currency),
      money(row.expected_minor, currency),
      money(row.observed_minor, currency),
      money(row.diff_minor, currency),
      money(row.basis_minor, currency),
      txt(row.opened_as_of),
      txt(row.opened_run_id),
      txt(row.last_run_id),
      txt(row.created_at),
      txt(row.resolved_at),
    ];
  }

  return [
    txt(row.run_id),
    num(row.group_index),
    txt(row.group_id),
    txt(row.outcome),
    txt(row.rule_id),
    num(row.stage),
    txt(row.confidence_class),
    txt(currency),
    money(row.expected_minor, currency),
    money(row.observed_minor, currency),
    money(row.diff_minor, currency),
    txt(row.member_role),
    txt(row.transaction_id),
    txt(row.source_name),
    txt(row.kind),
    txt(row.direction),
    txt(row.reference),
    money(row.amount_minor, currency),
    txt(row.value_date),
  ];
}

async function runRepeatableReadCursor<T>(
  pool: Pool,
  ctx: TenantContext,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query(
      "SELECT set_config('app.org_id', $1, true), set_config('app.user_id', $2, true)",
      [ctx.orgId, ctx.userId],
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function handleExportsGenerateJob(
  jobCtx: JobHandlerContext,
  payload: { orgId: string; userId: string; exportId: string },
  deps: {
    pool: Pool;
    fileStore: LocalFileStore;
    exportTtlHours: number;
    exportMaxRows: number;
  },
): Promise<Record<string, unknown>> {
  const { ctx } = jobCtx;
  if (payload.orgId !== ctx.orgId) {
    throw new NonRetryableError('tenant_mismatch', 'Payload orgId mismatch');
  }

  const meta = await withTenant(deps.pool, ctx, async (client) => {
    const res = await client.query<{
      id: string;
      kind: ExportKind;
      params: Record<string, unknown>;
      status: string;
    }>(
      `SELECT id, kind, params, status
       FROM exports
       WHERE org_id = $1 AND id = $2
       LIMIT 1`,
      [ctx.orgId, payload.exportId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new NonRetryableError('export_not_found', 'Export record not found');
    }
    if (row.status === 'succeeded') {
      return null;
    }
    await client.query(
      `UPDATE exports
       SET status = 'running', started_at = COALESCE(started_at, now())
       WHERE org_id = $1 AND id = $2`,
      [ctx.orgId, payload.exportId],
    );
    return row;
  });

  if (!meta) {
    return { skipped: true };
  }

  const { tempPath, writeStream } = await deps.fileStore.createTempFile();
  const hasher = createHash('sha256');
  let sizeBytes = 0;
  let rowCount = 0;

  try {
    const { header, sql, sqlParams } = buildCursorQuery(ctx.orgId, meta.kind, meta.params);
    const headerLine = formatCsvRow(header.map((h) => ({ value: h, kind: 'text' })));
    const headerBuf = Buffer.from(headerLine, 'utf8');
    hasher.update(headerBuf);
    sizeBytes += headerBuf.length;
    await writeChunk(writeStream, headerLine);

    await runRepeatableReadCursor(deps.pool, ctx, async (cursorClient) => {
      await cursorClient.query(
        `DECLARE export_cursor NO SCROLL CURSOR FOR ${sql}`,
        sqlParams,
      );

      while (true) {
        if (await jobCtx.isCancelled()) {
          throw new NonRetryableError('export_cancelled', 'Export job was cancelled');
        }
        const batchRes = await cursorClient.query<Record<string, unknown>>(
          `FETCH ${CURSOR_FETCH_SIZE} FROM export_cursor`,
        );
        if (batchRes.rows.length === 0) {
          break;
        }

        let chunkStr = '';
        for (const row of batchRes.rows) {
          rowCount++;
          if (rowCount > deps.exportMaxRows) {
            throw new NonRetryableError(
              'export_too_large',
              `Export exceeds maximum allowed rows (${deps.exportMaxRows})`,
            );
          }
          chunkStr += formatCsvRow(rowToCsvCells(meta.kind, row));
        }

        const buf = Buffer.from(chunkStr, 'utf8');
        hasher.update(buf);
        sizeBytes += buf.length;
        await writeChunk(writeStream, chunkStr);
        await jobCtx.setProgress(rowCount, null);
      }

      await cursorClient.query('CLOSE export_cursor');
    });

    await closeWriteStream(writeStream);

    const storageKey = `exports/${ctx.orgId}/${payload.exportId}`;
    await deps.fileStore.promoteTempFile(tempPath, storageKey);
    const sha256 = hasher.digest('hex');

    await withTenant(deps.pool, ctx, async (client) => {
      await client.query(
        `UPDATE exports
         SET status = 'succeeded',
             storage_key = $3,
             size_bytes = $4::bigint,
             row_count = $5::bigint,
             sha256 = $6,
             finished_at = now(),
             expires_at = now() + ($7::int * interval '1 hour')
         WHERE org_id = $1 AND id = $2`,
        [
          ctx.orgId,
          payload.exportId,
          storageKey,
          sizeBytes.toString(),
          rowCount.toString(),
          sha256,
          deps.exportTtlHours,
        ],
      );

      await writeAuditEvent(client, ctx, {
        action: 'export.generated',
        entityType: 'export',
        entityId: payload.exportId,
        after: {
          kind: meta.kind,
          rowCount,
          sizeBytes,
          sha256,
        },
        requestId: jobCtx.job.requestId,
      });
    });

    return { rowCount, sizeBytes };
  } catch (err) {
    await closeWriteStream(writeStream).catch(() => undefined);
    await deps.fileStore.deletePath(tempPath).catch(() => undefined);

    const failureCode =
      err instanceof NonRetryableError ? err.code : 'export_generation_failed';
    const failureMessage =
      err instanceof NonRetryableError
        ? err.message.slice(0, 300)
        : 'Failed to generate CSV export';

    await withTenant(deps.pool, ctx, async (client) => {
      await client.query(
        `UPDATE exports
         SET status = 'failed',
             failure_code = $3,
             failure_message = $4,
             finished_at = now()
         WHERE org_id = $1 AND id = $2 AND status <> 'succeeded'`,
        [ctx.orgId, payload.exportId, failureCode, failureMessage],
      );
    }).catch(() => undefined);

    throw err;
  }
}
