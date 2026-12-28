import { randomBytes, randomUUID } from 'node:crypto';
import type {
  CreateExportRequest,
  ExportKind,
  ExportResponse,
  ExportStatus,
  ExportsListResponse,
  Role,
  TenantContext,
} from '@reconly/shared';
import type { PoolClient } from 'pg';
import type { PgBoss } from 'pg-boss';
import {
  cursorTimestampSql,
  decodeTimestampCursor,
  encodeTimestampCursor,
  type TimestampCursor,
} from '../../http/cursor.js';
import { writeAuditEvent } from '../audit/audit.repo.js';
import { enqueueJob } from '../jobs/jobs.service.js';

interface ExportRow {
  id: string;
  org_id: string;
  kind: ExportKind;
  params: Record<string, unknown>;
  status: ExportStatus;
  job_id: string | null;
  storage_key: string | null;
  filename: string;
  size_bytes: string | null;
  row_count: string | null;
  sha256: string | null;
  failure_code: string | null;
  failure_message: string | null;
  created_by: string;
  created_by_email: string;
  created_by_display_name: string;
  created_at: Date;
  cursor_created_at: string;
  started_at: Date | null;
  finished_at: Date | null;
  expires_at: Date | null;
}

export function isExportExpired(row: Pick<ExportRow, 'status' | 'expires_at'>): boolean {
  if (row.status === 'expired') return true;
  if (row.expires_at && row.expires_at.getTime() <= Date.now()) return true;
  return false;
}

export function mapExportRow(row: ExportRow): ExportResponse {
  const expired = isExportExpired(row);
  const effectiveStatus: ExportStatus =
    row.status === 'succeeded' && expired ? 'expired' : row.status;

  return {
    id: row.id,
    kind: row.kind,
    params: row.params ?? {},
    status: effectiveStatus,
    jobId: row.job_id,
    filename: row.filename,
    sizeBytes: row.size_bytes !== null ? Number(row.size_bytes) : null,
    rowCount: row.row_count !== null ? Number(row.row_count) : null,
    sha256: row.sha256,
    failure:
      row.failure_code && row.failure_message
        ? { code: row.failure_code, message: row.failure_message }
        : null,
    createdBy: {
      id: row.created_by,
      email: row.created_by_email,
      displayName: row.created_by_display_name,
    },
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at ? row.started_at.toISOString() : null,
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
    expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
    downloadUrl:
      effectiveStatus === 'succeeded'
        ? `/api/v1/orgs/${row.org_id}/exports/${row.id}/download`
        : null,
  };
}

export function generateSafeExportFilename(kind: ExportKind, now: Date = new Date()): string {
  const yyyymmdd = now.toISOString().slice(0, 10).replace(/-/g, '');
  const hex = randomBytes(4).toString('hex');
  return `reconly-${kind}-${yyyymmdd}-${hex}.csv`;
}

const BASE_EXPORT_SELECT = `
  SELECT
    e.id,
    e.org_id,
    e.kind,
    e.params,
    e.status,
    e.job_id,
    e.storage_key,
    e.filename,
    e.size_bytes::text AS size_bytes,
    e.row_count::text AS row_count,
    e.sha256,
    e.failure_code,
    e.failure_message,
    e.created_by,
    u.email AS created_by_email,
    u.display_name AS created_by_display_name,
    e.created_at,
    ${cursorTimestampSql('e.created_at')},
    e.started_at,
    e.finished_at,
    e.expires_at
  FROM exports e
  JOIN users u ON u.id = e.created_by
`;

export async function createExportRecord(
  client: PoolClient,
  boss: PgBoss,
  ctx: TenantContext,
  params: {
    input: CreateExportRequest;
    requestId: string;
  },
): Promise<{ export: ExportResponse; jobId: string }> {
  const exportId = randomUUID();
  const filename = generateSafeExportFilename(params.input.kind);

  await client.query(
    `INSERT INTO exports (id, org_id, kind, params, status, filename, created_by)
     VALUES ($1, $2, $3, $4::jsonb, 'queued', $5, $6)`,
    [
      exportId,
      ctx.orgId,
      params.input.kind,
      JSON.stringify(params.input.params),
      filename,
      ctx.userId,
    ],
  );

  const job = await enqueueJob(client, ctx, {
    boss,
    type: 'exports.generate',
    payload: {
      orgId: ctx.orgId,
      userId: ctx.userId,
      exportId,
    },
    requestId: params.requestId,
  });

  await client.query(
    `UPDATE exports SET job_id = $3 WHERE org_id = $1 AND id = $2`,
    [ctx.orgId, exportId, job.id],
  );

  await writeAuditEvent(client, ctx, {
    action: 'export.requested',
    entityType: 'export',
    entityId: exportId,
    after: {
      kind: params.input.kind,
      params: params.input.params,
      filename,
      jobId: job.id,
    },
    requestId: params.requestId,
  });

  const rowRes = await client.query<ExportRow>(
    `${BASE_EXPORT_SELECT} WHERE e.org_id = $1 AND e.id = $2 LIMIT 1`,
    [ctx.orgId, exportId],
  );
  return {
    export: mapExportRow(rowRes.rows[0]!),
    jobId: job.id,
  };
}

export async function listExports(
  client: PoolClient,
  orgId: string,
  userId: string,
  role: Role,
  options: { limit: number; cursor?: TimestampCursor },
): Promise<ExportsListResponse> {
  const clauses: string[] = ['e.org_id = $1'];
  const params: unknown[] = [orgId];

  if (role !== 'admin') {
    params.push(userId);
    clauses.push(`e.created_by = $${params.length}`);
  }

  if (options.cursor) {
    params.push(options.cursor.createdAt);
    const tsIdx = params.length;
    params.push(options.cursor.id);
    const idIdx = params.length;
    clauses.push(`(e.created_at, e.id) < ($${tsIdx}::timestamptz, $${idIdx}::uuid)`);
  }

  params.push(options.limit + 1);
  const limitIdx = params.length;

  const res = await client.query<ExportRow>(
    `${BASE_EXPORT_SELECT}
     WHERE ${clauses.join(' AND ')}
     ORDER BY e.created_at DESC, e.id DESC
     LIMIT $${limitIdx}`,
    params,
  );

  const hasMore = res.rows.length > options.limit;
  const rows = hasMore ? res.rows.slice(0, options.limit) : res.rows;
  const last = rows[rows.length - 1];
  const nextCursor =
    hasMore && last ? encodeTimestampCursor(last.cursor_created_at, last.id) : null;

  return {
    items: rows.map(mapExportRow),
    nextCursor,
  };
}

export async function getExportRowForAccess(
  client: PoolClient,
  orgId: string,
  exportId: string,
  userId: string,
  role: Role,
): Promise<ExportRow | null> {
  const params: unknown[] = [orgId, exportId];
  let ownerClause = '';
  if (role !== 'admin') {
    params.push(userId);
    ownerClause = `AND e.created_by = $${params.length}`;
  }

  const res = await client.query<ExportRow>(
    `${BASE_EXPORT_SELECT}
     WHERE e.org_id = $1 AND e.id = $2 ${ownerClause}
     LIMIT 1`,
    params,
  );
  return res.rows[0] ?? null;
}

export function decodeExportsCursor(raw: unknown): TimestampCursor | null {
  return decodeTimestampCursor(raw);
}
