import type { JobResponse, JobsListResponse, TenantContext } from '@reconly/shared';
import type { Pool, PoolClient } from 'pg';
import type { PgBoss } from 'pg-boss';
import { withTenant } from '../../db/tenant.js';
import { AppError } from '../../http/errors.js';
import { writeAuditEvent } from '../audit/audit.repo.js';
import { cursorTimestampSql } from '../../http/cursor.js';
import { decodeJobCursor, encodeJobCursor } from './jobs.cursor.js';
import { sendWithClient } from './jobs.queue.js';
import type { JobDefinition } from './jobs.registry.js';

interface JobRow {
  id: string;
  org_id: string;
  type: string;
  status: JobResponse['status'];
  progress_done: string | number;
  progress_total: string | number | null;
  error_code: string | null;
  error_summary: string | null;
  result: Record<string, unknown> | null;
  queue_job_id: string | null;
  created_by: string | null;
  request_id: string;
  attempts: number;
  created_at: Date;
  cursor_created_at: string;
  started_at: Date | null;
  finished_at: Date | null;
}

function mapJobRow(row: JobRow): JobResponse {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    progress: {
      done: Number(row.progress_done),
      total: row.progress_total === null ? null : Number(row.progress_total),
    },
    error:
      row.error_code !== null || row.error_summary !== null
        ? {
            code: row.error_code ?? 'job_error',
            summary: row.error_summary ?? 'Job failed',
          }
        : null,
    result: row.result,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at ? row.started_at.toISOString() : null,
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
  };
}

export interface EnqueueJobInput {
  type: string;
  payload: Record<string, unknown>;
  requestId: string;
  boss: PgBoss;
  registry?: Map<string, JobDefinition<never>>;
  progressTotal?: number | null;
  actorId?: string | null;
}

/**
 * Inserts a jobs row, enqueues the execution job into pg-boss using the SAME
 * transaction client, and writes a job.enqueued audit event atomically.
 */
export async function enqueueJob(
  client: PoolClient,
  ctx: TenantContext,
  input: EnqueueJobInput,
): Promise<JobResponse> {
  const fullPayload = {
    ...input.payload,
    orgId: ctx.orgId,
    userId: ctx.userId,
  };

  let retryLimit = 3;
  let retryDelay = 1;
  let expireInSeconds = 60;

  if (input.registry) {
    const def = input.registry.get(input.type);
    if (!def) {
      throw new AppError({
        status: 422,
        code: 'unknown_job_type',
        title: 'Unprocessable Content',
        detail: `Unknown job type: ${input.type}`,
      });
    }
    const parsed = def.payloadSchema.safeParse(fullPayload);
    if (!parsed.success) {
      throw new AppError({
        status: 422,
        code: 'validation_failed',
        title: 'Validation Failed',
        detail: 'Invalid job payload',
      });
    }
    retryLimit = def.retryLimit;
    retryDelay = def.retryDelaySeconds;
    expireInSeconds = def.expireInSeconds;
  }

  const createdBy = input.actorId === undefined ? ctx.userId : input.actorId;
  const insertRes = await client.query<JobRow>(
    `INSERT INTO jobs (org_id, type, status, progress_done, progress_total, created_by, request_id)
     VALUES ($1, $2, 'queued', 0, $3, $4, $5)
     RETURNING id, org_id, type, status, progress_done, progress_total, error_code, error_summary,
               result, queue_job_id, created_by, request_id, attempts, created_at, started_at, finished_at`,
    [ctx.orgId, input.type, input.progressTotal ?? null, createdBy, input.requestId],
  );

  const jobRow = insertRes.rows[0];
  if (!jobRow) {
    throw new Error('Failed to insert job row');
  }

  const queueJobId = await sendWithClient(
    input.boss,
    input.type,
    {
      ...fullPayload,
      jobId: jobRow.id,
      requestId: input.requestId,
    },
    client,
    {
      retryLimit,
      retryDelay,
      retryBackoff: true,
      expireInSeconds,
    },
  );

  if (queueJobId) {
    await client.query(`UPDATE jobs SET queue_job_id = $1 WHERE id = $2`, [
      queueJobId,
      jobRow.id,
    ]);
    jobRow.queue_job_id = queueJobId;
  }

  await writeAuditEvent(client, ctx, {
    action: 'job.enqueued',
    entityType: 'job',
    entityId: jobRow.id,
    after: {
      type: input.type,
      status: 'queued',
    },
    requestId: input.requestId,
    actorId: createdBy,
  });

  return mapJobRow(jobRow);
}

export async function getJob(
  pool: Pool,
  ctx: TenantContext,
  jobId: string,
): Promise<JobResponse | null> {
  return withTenant(pool, ctx, async (client) => {
    const res = await client.query<JobRow>(
      `SELECT id, org_id, type, status, progress_done, progress_total, error_code, error_summary,
              result, queue_job_id, created_by, request_id, attempts, created_at,
              ${cursorTimestampSql('created_at')}, started_at, finished_at
       FROM jobs
       WHERE id = $1`,
      [jobId],
    );
    const row = res.rows[0];
    return row ? mapJobRow(row) : null;
  });
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export async function listJobs(
  pool: Pool,
  ctx: TenantContext,
  params: {
    status?: string;
    type?: string;
    cursor?: unknown;
    limit?: unknown;
  },
): Promise<JobsListResponse> {
  const rawLimit = params.limit === undefined ? DEFAULT_LIMIT : Number(params.limit);
  const limit =
    Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, MAX_LIMIT) : DEFAULT_LIMIT;
  const cursor = decodeJobCursor(params.cursor);

  const conditions: string[] = [];
  const values: unknown[] = [];

  if (params.status) {
    values.push(params.status);
    conditions.push(`status = $${values.length}`);
  }
  if (params.type) {
    values.push(params.type);
    conditions.push(`type = $${values.length}`);
  }
  if (cursor) {
    values.push(cursor.createdAt, cursor.id);
    conditions.push(`(created_at, id) < ($${values.length - 1}::timestamptz, $${values.length}::uuid)`);
  }

  values.push(limit + 1);
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const rows = await withTenant(pool, ctx, async (client) => {
    const res = await client.query<JobRow>(
      `SELECT id, org_id, type, status, progress_done, progress_total, error_code, error_summary,
              result, queue_job_id, created_by, request_id, attempts, created_at,
              ${cursorTimestampSql('created_at')}, started_at, finished_at
       FROM jobs
       ${whereClause}
       ORDER BY created_at DESC, id DESC
       LIMIT $${values.length}`,
      values,
    );
    return res.rows;
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && lastRow ? encodeJobCursor(lastRow.cursor_created_at, lastRow.id) : null;

  return {
    items: pageRows.map(mapJobRow),
    nextCursor,
  };
}

