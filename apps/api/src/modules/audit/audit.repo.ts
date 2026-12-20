import type { TenantContext } from '@reconly/shared';
import type { PoolClient } from 'pg';

export interface AuditEventInput {
  action: string;
  entityType: string;
  entityId: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  requestId: string;
  actorId?: string | null;
}

/**
 * Inserts an audit event using the caller's active transaction client so the
 * business change and its audit record commit or roll back atomically.
 */
export async function writeAuditEvent(
  client: PoolClient,
  ctx: TenantContext,
  event: AuditEventInput,
): Promise<{ id: string }> {
  const actorId = event.actorId === undefined ? ctx.userId : event.actorId;
  const res = await client.query<{ id: string }>(
    `INSERT INTO audit_events (org_id, actor_id, action, entity_type, entity_id, before, after, request_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [
      ctx.orgId,
      actorId,
      event.action,
      event.entityType,
      event.entityId,
      event.before ? JSON.stringify(event.before) : null,
      event.after ? JSON.stringify(event.after) : null,
      event.requestId,
    ],
  );

  const row = res.rows[0];
  if (!row) {
    throw new Error('Failed to insert audit event');
  }
  return row;
}

