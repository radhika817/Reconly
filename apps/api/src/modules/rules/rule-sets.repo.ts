import {
  hashRuleSet,
  ruleSetResponseSchema,
  ruleSetSchema,
  type RuleSetConfig,
  type RuleSetResponse,
  type TenantContext,
} from '@reconly/shared';
import type { PoolClient } from 'pg';

interface RuleSetRow {
  id: string;
  version: number;
  config: unknown;
  config_hash: string;
  note: string | null;
  created_by: string;
  created_by_email: string;
  created_by_display_name: string;
  created_at: Date | string;
  active_rule_set_id: string | null;
  active_activated_at: Date | string | null;
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapRuleSetRow(row: RuleSetRow): RuleSetResponse {
  const isActive = row.active_rule_set_id === row.id;
  return ruleSetResponseSchema.parse({
    id: row.id,
    version: row.version,
    config: ruleSetSchema.parse(row.config),
    configHash: row.config_hash,
    note: row.note,
    createdBy: {
      id: row.created_by,
      email: row.created_by_email,
      displayName: row.created_by_display_name,
    },
    createdAt: toIsoString(row.created_at),
    isActive,
    activatedAt: isActive && row.active_activated_at ? toIsoString(row.active_activated_at) : null,
  });
}

const BASE_SELECT = `
  WITH latest_activation AS (
    SELECT rule_set_id, activated_at
    FROM rule_set_activations
    WHERE org_id = $1
    ORDER BY activated_at DESC, id DESC
    LIMIT 1
  )
  SELECT
    rs.id,
    rs.version,
    rs.config,
    rs.config_hash,
    rs.note,
    rs.created_by,
    u.email AS created_by_email,
    u.display_name AS created_by_display_name,
    rs.created_at,
    la.rule_set_id AS active_rule_set_id,
    la.activated_at AS active_activated_at
  FROM rule_sets rs
  JOIN users u ON u.id = rs.created_by
  LEFT JOIN latest_activation la ON TRUE
  WHERE rs.org_id = $1
`;

export async function listRuleSets(
  client: PoolClient,
  orgId: string,
  opts: { limit: number; cursor?: number },
): Promise<{ items: RuleSetResponse[]; nextCursor: string | null }> {
  const params: unknown[] = [orgId];
  let cursorClause = '';
  if (opts.cursor !== undefined) {
    params.push(opts.cursor);
    cursorClause = `AND rs.version < $${params.length}`;
  }
  params.push(opts.limit + 1);

  const res = await client.query<RuleSetRow>(
    `${BASE_SELECT}
     ${cursorClause}
     ORDER BY rs.version DESC
     LIMIT $${params.length}`,
    params,
  );

  const hasMore = res.rows.length > opts.limit;
  const rows = hasMore ? res.rows.slice(0, opts.limit) : res.rows;
  const items = rows.map(mapRuleSetRow);
  const nextCursor =
    hasMore && items.length > 0 ? String(items[items.length - 1]!.version) : null;

  return { items, nextCursor };
}

export async function getRuleSetById(
  client: PoolClient,
  orgId: string,
  ruleSetId: string,
): Promise<RuleSetResponse | null> {
  const res = await client.query<RuleSetRow>(
    `${BASE_SELECT}
     AND rs.id = $2
     LIMIT 1`,
    [orgId, ruleSetId],
  );
  return res.rows[0] ? mapRuleSetRow(res.rows[0]) : null;
}

export async function getActiveRuleSet(
  client: PoolClient,
  orgId: string,
): Promise<RuleSetResponse | null> {
  const res = await client.query<RuleSetRow>(
    `${BASE_SELECT}
     AND rs.id = la.rule_set_id
     LIMIT 1`,
    [orgId],
  );
  return res.rows[0] ? mapRuleSetRow(res.rows[0]) : null;
}

export async function createRuleSet(
  client: PoolClient,
  ctx: TenantContext,
  requestId: string,
  input: { config: RuleSetConfig; note?: string },
): Promise<{ ruleSet: RuleSetResponse; duplicate: boolean }> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('rule_sets:' || $1::text))`, [
    ctx.orgId,
  ]);

  const configHash = hashRuleSet(input.config);

  const existing = await client.query<{ id: string }>(
    `SELECT id
     FROM rule_sets
     WHERE org_id = $1 AND config_hash = $2
     LIMIT 1`,
    [ctx.orgId, configHash],
  );

  if (existing.rows[0]) {
    const ruleSet = (await getRuleSetById(client, ctx.orgId, existing.rows[0].id))!;
    return { ruleSet, duplicate: true };
  }

  const nextRes = await client.query<{ next_version: number }>(
    `SELECT COALESCE(MAX(version), 0) + 1 AS next_version
     FROM rule_sets
     WHERE org_id = $1`,
    [ctx.orgId],
  );
  const nextVersion = nextRes.rows[0]!.next_version;
  const storedConfig = ruleSetSchema.parse({
    ...input.config,
    version: nextVersion,
  });

  const inserted = await client.query<{ id: string }>(
    `INSERT INTO rule_sets (org_id, version, config, config_hash, note, created_by)
     VALUES ($1, $2, $3::jsonb, $4, $5, $6)
     RETURNING id`,
    [
      ctx.orgId,
      nextVersion,
      JSON.stringify(storedConfig),
      configHash,
      input.note ?? null,
      ctx.userId,
    ],
  );
  const ruleSetId = inserted.rows[0]!.id;

  await client.query(
    `INSERT INTO audit_events (org_id, actor_id, action, entity_type, entity_id, before, after, request_id)
     VALUES ($1, $2, 'rule_set.created', 'rule_set', $3, NULL, $4::jsonb, $5)`,
    [
      ctx.orgId,
      ctx.userId,
      ruleSetId,
      JSON.stringify({
        version: nextVersion,
        configHash,
        config: storedConfig,
      }),
      requestId,
    ],
  );

  const ruleSet = (await getRuleSetById(client, ctx.orgId, ruleSetId))!;
  return { ruleSet, duplicate: false };
}

export async function activateRuleSet(
  client: PoolClient,
  ctx: TenantContext,
  requestId: string,
  ruleSetId: string,
  input: { reason?: string },
): Promise<RuleSetResponse | null> {
  const target = await getRuleSetById(client, ctx.orgId, ruleSetId);
  if (!target) {
    return null;
  }

  const current = await getActiveRuleSet(client, ctx.orgId);
  if (current && current.id === target.id) {
    return current;
  }

  await client.query(
    `INSERT INTO rule_set_activations (org_id, rule_set_id, activated_by, reason)
     VALUES ($1, $2, $3, $4)`,
    [ctx.orgId, target.id, ctx.userId, input.reason ?? null],
  );

  await client.query(
    `INSERT INTO audit_events (org_id, actor_id, action, entity_type, entity_id, before, after, request_id)
     VALUES ($1, $2, 'rule_set.activated', 'rule_set', $3, $4::jsonb, $5::jsonb, $6)`,
    [
      ctx.orgId,
      ctx.userId,
      target.id,
      current ? JSON.stringify({ id: current.id, version: current.version }) : null,
      JSON.stringify({ id: target.id, version: target.version, reason: input.reason ?? null }),
      requestId,
    ],
  );

  return getRuleSetById(client, ctx.orgId, target.id);
}
