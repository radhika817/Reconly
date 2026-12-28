import { createHash } from 'node:crypto';
import type { EngineDirection, EngineSourceKind, EngineTransaction, EngineTransactionKind, MatchGroup } from '@reconly/engine';
import {
  tenantContextSchema,
  type MatchGroupMemberResponse,
  type MatchGroupOutcomeSchema,
  type MatchGroupResponse,
  type MatchMemberRoleSchema,
  type ReconRunResponse,
  type ReconRunScope,
  type ReconRunStatus,
  type ReconRunSummary,
  type TenantContext,
} from '@reconly/shared';
import type { Pool, PoolClient } from 'pg';
import {
  cursorTimestampSql,
  decodeTimestampCursor,
  encodeTimestampCursor,
  type TimestampCursor,
} from '../../http/cursor.js';
import { writeAuditEvent } from '../audit/audit.repo.js';
import {
  syncExceptionsForRun,
  type SyncExceptionGroupInput,
} from '../exceptions/exceptions.repo.js';

export const RECON_TX_FETCH_CHUNK = 10_000;
export const RECON_INSERT_CHUNK = 1_000;

interface ReconRunRow {
  id: string;
  org_id: string;
  rule_set_id: string;
  rule_set_version: number;
  engine_version: string;
  scope: ReconRunScope;
  as_of: string;
  input_fingerprint: string | null;
  status: ReconRunStatus;
  job_id: string | null;
  transaction_count: string | number | null;
  summary: ReconRunSummary | null;
  failure_code: string | null;
  failure_message: string | null;
  created_by: string;
  created_by_email: string;
  created_by_display_name: string;
  created_at: Date;
  cursor_created_at: string;
  started_at: Date | null;
  finished_at: Date | null;
}

function mapReconRunRow(row: ReconRunRow, fromCache: boolean): ReconRunResponse {
  return {
    id: row.id,
    status: row.status,
    asOf: row.as_of,
    scope: row.scope,
    ruleSet: {
      id: row.rule_set_id,
      version: row.rule_set_version,
    },
    engineVersion: row.engine_version,
    transactionCount:
      row.transaction_count === null ? null : Number(row.transaction_count),
    summary: row.summary,
    failure:
      row.failure_code !== null || row.failure_message !== null
        ? {
            code: row.failure_code ?? 'recon_failed',
            message: row.failure_message ?? 'Reconciliation run failed',
          }
        : null,
    createdBy: {
      id: row.created_by,
      email: row.created_by_email,
      displayName: row.created_by_display_name,
    },
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at ? row.started_at.toISOString() : null,
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
    fromCache,
  };
}

const RECON_RUN_SELECT = `
  SELECT
    r.id,
    r.org_id,
    r.rule_set_id,
    rs.version AS rule_set_version,
    r.engine_version,
    r.scope,
    to_char(r.as_of, 'YYYY-MM-DD') AS as_of,
    r.input_fingerprint,
    r.status,
    r.job_id,
    r.transaction_count,
    r.summary,
    r.failure_code,
    r.failure_message,
    r.created_by,
    u.email AS created_by_email,
    u.display_name AS created_by_display_name,
    r.created_at,
    ${cursorTimestampSql('r.created_at')},
    r.started_at,
    r.finished_at
  FROM recon_runs r
  JOIN rule_sets rs ON rs.id = r.rule_set_id AND rs.org_id = r.org_id
  JOIN users u ON u.id = r.created_by
`;

export async function withTenantRepeatableRead<T>(
  pool: Pool,
  ctx: TenantContext,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const parsed = tenantContextSchema.safeParse(ctx);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', ');
    throw new Error(`Invalid tenant context: ${details}`);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query(
      "SELECT set_config('app.org_id', $1, true), set_config('app.user_id', $2, true)",
      [parsed.data.orgId, parsed.data.userId],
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

export function createInputFingerprintHasher(params: {
  ruleSetConfigHash: string;
  engineVersion: string;
  asOf: string;
}) {
  const hash = createHash('sha256');
  hash.update(`${params.engineVersion}\n${params.asOf}\n${params.ruleSetConfigHash}\n`, 'utf8');
  return {
    addTransactionId(id: string) {
      hash.update(`${id}\n`, 'utf8');
    },
    digest(): string {
      return hash.digest('hex');
    },
  };
}

export function buildScopeWhereClause(
  orgId: string,
  scope: ReconRunScope,
): { whereSql: string; params: unknown[] } {
  const clauses: string[] = ['t.org_id = $1'];
  const params: unknown[] = [orgId];

  if (scope.dateFrom) {
    params.push(scope.dateFrom);
    clauses.push(`t.value_date >= $${params.length}::date`);
  }
  if (scope.dateTo) {
    params.push(scope.dateTo);
    clauses.push(`t.value_date <= $${params.length}::date`);
  }

  if (scope.gatewaySourceIds && scope.bankSourceIds) {
    params.push(scope.gatewaySourceIds);
    const gwIdx = params.length;
    params.push(scope.bankSourceIds);
    const bkIdx = params.length;
    clauses.push(
      `((ds.kind = 'gateway' AND t.source_id = ANY($${gwIdx}::uuid[])) OR (ds.kind = 'bank' AND t.source_id = ANY($${bkIdx}::uuid[])))`,
    );
  } else if (scope.gatewaySourceIds) {
    params.push(scope.gatewaySourceIds);
    const gwIdx = params.length;
    clauses.push(
      `((ds.kind = 'gateway' AND t.source_id = ANY($${gwIdx}::uuid[])) OR ds.kind = 'bank')`,
    );
  } else if (scope.bankSourceIds) {
    params.push(scope.bankSourceIds);
    const bkIdx = params.length;
    clauses.push(
      `(ds.kind = 'gateway' OR (ds.kind = 'bank' AND t.source_id = ANY($${bkIdx}::uuid[])))`,
    );
  }

  return {
    whereSql: clauses.join(' AND '),
    params,
  };
}

interface TransactionCursorRow {
  id: string;
  source_kind: EngineSourceKind;
  kind: EngineTransactionKind;
  direction: EngineDirection;
  reference: string | null;
  reference_alt: string | null;
  settlement_id: string | null;
  currency: string;
  amount_minor: string;
  gross_minor: string | null;
  fee_minor: string | null;
  tax_minor: string | null;
  net_minor: string | null;
  occurred_at: Date | null;
  value_date: string;
}

export async function computeScopeInputFingerprint(
  client: PoolClient,
  orgId: string,
  scope: ReconRunScope,
  params: { ruleSetConfigHash: string; engineVersion: string; asOf: string },
): Promise<string> {
  const { whereSql, params: queryParams } = buildScopeWhereClause(orgId, scope);
  const hasher = createInputFingerprintHasher(params);

  await client.query(
    `DECLARE recon_fp_cursor NO SCROLL CURSOR FOR
     SELECT t.id
     FROM transactions t
     JOIN data_sources ds ON ds.id = t.source_id AND ds.org_id = t.org_id
     WHERE ${whereSql}
     ORDER BY t.occurred_at, t.id`,
    queryParams,
  );

  try {
    while (true) {
      const res = await client.query<{ id: string }>(
        `FETCH ${RECON_TX_FETCH_CHUNK} FROM recon_fp_cursor`,
      );
      if (res.rows.length === 0) break;
      for (const row of res.rows) {
        hasher.addTransactionId(row.id);
      }
      if (res.rows.length < RECON_TX_FETCH_CHUNK) break;
    }
  } finally {
    await client.query('CLOSE recon_fp_cursor').catch(() => undefined);
  }

  return hasher.digest();
}

export async function loadTransactionsInScope(
  pool: Pool,
  ctx: TenantContext,
  scope: ReconRunScope,
  fingerprintParams: { ruleSetConfigHash: string; engineVersion: string; asOf: string },
): Promise<{
  transactions: EngineTransaction[];
  inputFingerprint: string;
}> {
  return withTenantRepeatableRead(pool, ctx, async (client) => {
    const { whereSql, params } = buildScopeWhereClause(ctx.orgId, scope);
    const hasher = createInputFingerprintHasher(fingerprintParams);
    const transactions: EngineTransaction[] = [];

    await client.query(
      `DECLARE recon_tx_cursor NO SCROLL CURSOR FOR
       SELECT
         t.id,
         ds.kind AS source_kind,
         t.kind,
         t.direction,
         t.reference,
         t.reference_alt,
         t.settlement_id,
         t.currency,
         t.amount_minor::text AS amount_minor,
         t.gross_minor::text AS gross_minor,
         t.fee_minor::text AS fee_minor,
         t.tax_minor::text AS tax_minor,
         t.net_minor::text AS net_minor,
         t.occurred_at,
         to_char(t.value_date, 'YYYY-MM-DD') AS value_date
       FROM transactions t
       JOIN data_sources ds ON ds.id = t.source_id AND ds.org_id = t.org_id
       WHERE ${whereSql}
       ORDER BY t.occurred_at, t.id`,
      params,
    );

    try {
      while (true) {
        const res = await client.query<TransactionCursorRow>(
          `FETCH ${RECON_TX_FETCH_CHUNK} FROM recon_tx_cursor`,
        );
        if (res.rows.length === 0) break;
        for (const r of res.rows) {
          hasher.addTransactionId(r.id);
          transactions.push({
            id: r.id,
            sourceKind: r.source_kind,
            kind: r.kind,
            direction: r.direction,
            reference: r.reference,
            referenceAlt: r.reference_alt,
            settlementId: r.settlement_id,
            currency: r.currency,
            amountMinor: BigInt(r.amount_minor),
            grossMinor: r.gross_minor === null ? null : BigInt(r.gross_minor),
            feeMinor: r.fee_minor === null ? null : BigInt(r.fee_minor),
            taxMinor: r.tax_minor === null ? null : BigInt(r.tax_minor),
            netMinor: r.net_minor === null ? null : BigInt(r.net_minor),
            occurredAt: r.occurred_at
              ? r.occurred_at.toISOString()
              : `${r.value_date}T00:00:00.000Z`,
            valueDate: r.value_date,
          });
        }
        if (res.rows.length < RECON_TX_FETCH_CHUNK) break;
      }
    } finally {
      await client.query('CLOSE recon_tx_cursor').catch(() => undefined);
    }

    return {
      transactions,
      inputFingerprint: hasher.digest(),
    };
  });
}

export async function validateSourcesInOrg(
  client: PoolClient,
  orgId: string,
  gatewaySourceIds: string[] | null,
  bankSourceIds: string[] | null,
): Promise<{ ok: true } | { ok: false; field: string; message: string }> {
  if (gatewaySourceIds && gatewaySourceIds.length > 0) {
    const res = await client.query<{ id: string }>(
      `SELECT id FROM data_sources WHERE org_id = $1 AND kind = 'gateway' AND id = ANY($2::uuid[])`,
      [orgId, gatewaySourceIds],
    );
    if (res.rows.length !== new Set(gatewaySourceIds).size) {
      return {
        ok: false,
        field: 'gatewaySourceIds',
        message: 'One or more gateway source IDs do not belong to this organization or are not gateway sources',
      };
    }
  }
  if (bankSourceIds && bankSourceIds.length > 0) {
    const res = await client.query<{ id: string }>(
      `SELECT id FROM data_sources WHERE org_id = $1 AND kind = 'bank' AND id = ANY($2::uuid[])`,
      [orgId, bankSourceIds],
    );
    if (res.rows.length !== new Set(bankSourceIds).size) {
      return {
        ok: false,
        field: 'bankSourceIds',
        message: 'One or more bank source IDs do not belong to this organization or are not bank sources',
      };
    }
  }
  return { ok: true };
}

export async function resolveRuleSetForRun(
  client: PoolClient,
  orgId: string,
  ruleSetId?: string,
): Promise<{ id: string; version: number; config: unknown; configHash: string } | null> {
  if (ruleSetId) {
    const res = await client.query<{
      id: string;
      version: number;
      config: unknown;
      config_hash: string;
    }>(
      `SELECT id, version, config, config_hash FROM rule_sets WHERE org_id = $1 AND id = $2`,
      [orgId, ruleSetId],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      version: row.version,
      config: row.config,
      configHash: row.config_hash,
    };
  }

  const res = await client.query<{
    id: string;
    version: number;
    config: unknown;
    config_hash: string;
  }>(
    `SELECT rs.id, rs.version, rs.config, rs.config_hash
     FROM rule_set_activations a
     JOIN rule_sets rs ON rs.id = a.rule_set_id AND rs.org_id = a.org_id
     WHERE a.org_id = $1
     ORDER BY a.activated_at DESC, a.id DESC
     LIMIT 1`,
    [orgId],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    id: row.id,
    version: row.version,
    config: row.config,
    configHash: row.config_hash,
  };
}

export async function findSucceededRunByFingerprint(
  client: PoolClient,
  orgId: string,
  inputFingerprint: string,
): Promise<ReconRunResponse | null> {
  const res = await client.query<ReconRunRow>(
    `${RECON_RUN_SELECT}
     WHERE r.org_id = $1 AND r.input_fingerprint = $2 AND r.status = 'succeeded'
     LIMIT 1`,
    [orgId, inputFingerprint],
  );
  const row = res.rows[0];
  return row ? mapReconRunRow(row, true) : null;
}

export async function getReconRunById(
  client: PoolClient,
  orgId: string,
  runId: string,
): Promise<ReconRunResponse | null> {
  const res = await client.query<ReconRunRow>(
    `${RECON_RUN_SELECT}
     WHERE r.org_id = $1 AND r.id = $2
     LIMIT 1`,
    [orgId, runId],
  );
  const row = res.rows[0];
  return row ? mapReconRunRow(row, false) : null;
}

export async function createQueuedReconRun(
  client: PoolClient,
  params: {
    id: string;
    orgId: string;
    ruleSetId: string;
    engineVersion: string;
    scope: ReconRunScope;
    asOf: string;
    inputFingerprint: string;
    jobId: string;
    createdBy: string;
  },
): Promise<ReconRunResponse> {
  await client.query(
    `INSERT INTO recon_runs (
       id, org_id, rule_set_id, engine_version, scope, as_of, input_fingerprint,
       status, job_id, created_by
     )
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::date, $7, 'queued', $8, $9)`,
    [
      params.id,
      params.orgId,
      params.ruleSetId,
      params.engineVersion,
      JSON.stringify(params.scope),
      params.asOf,
      params.inputFingerprint,
      params.jobId,
      params.createdBy,
    ],
  );
  const created = await getReconRunById(client, params.orgId, params.id);
  if (!created) {
    throw new Error('Failed to load newly created recon_run');
  }
  return created;
}

export type ReconRunsCursor = TimestampCursor;

export function encodeReconRunsCursor(cursor: ReconRunsCursor): string {
  return encodeTimestampCursor(cursor.createdAt, cursor.id);
}

export function decodeReconRunsCursor(raw: string): ReconRunsCursor | null {
  return decodeTimestampCursor(raw);
}

export async function listReconRuns(
  client: PoolClient,
  orgId: string,
  options: {
    limit: number;
    cursor?: ReconRunsCursor;
    status?: ReconRunStatus;
  },
): Promise<{ items: ReconRunResponse[]; nextCursor: string | null }> {
  const clauses: string[] = ['r.org_id = $1'];
  const params: unknown[] = [orgId];

  if (options.status) {
    params.push(options.status);
    clauses.push(`r.status = $${params.length}`);
  }
  if (options.cursor) {
    params.push(options.cursor.createdAt);
    const tsIdx = params.length;
    params.push(options.cursor.id);
    const idIdx = params.length;
    clauses.push(`(r.created_at, r.id) < ($${tsIdx}::timestamptz, $${idIdx}::uuid)`);
  }

  params.push(options.limit + 1);
  const limitIdx = params.length;

  const res = await client.query<ReconRunRow>(
    `${RECON_RUN_SELECT}
     WHERE ${clauses.join(' AND ')}
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT $${limitIdx}`,
    params,
  );

  const hasMore = res.rows.length > options.limit;
  const rows = hasMore ? res.rows.slice(0, options.limit) : res.rows;
  const items = rows.map((row) => mapReconRunRow(row, false));
  const last = rows[rows.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeReconRunsCursor({
          createdAt: last.cursor_created_at,
          id: last.id,
        })
      : null;

  return { items, nextCursor };
}

interface MatchGroupRow {
  id: string;
  group_index: number;
  outcome: MatchGroupOutcomeSchema;
  rule_id: string;
  stage: number;
  confidence_class: string;
  currency: string;
  evidence: Record<string, unknown>;
  expected_minor: string;
  observed_minor: string;
  diff_minor: string;
}

interface MatchGroupMemberJoinedRow {
  group_id: string;
  transaction_id: string;
  role: MatchMemberRoleSchema;
  kind: string;
  direction: 'credit' | 'debit';
  reference: string | null;
  amount_minor: string;
  currency: string;
  value_date: string;
  source_name: string;
}

export async function listMatchGroups(
  client: PoolClient,
  orgId: string,
  runId: string,
  options: {
    limit: number;
    cursorGroupIndex?: number;
    outcome?: MatchGroupOutcomeSchema;
    stage?: number;
  },
): Promise<{ items: MatchGroupResponse[]; nextCursor: string | null }> {
  const clauses: string[] = ['mg.org_id = $1', 'mg.run_id = $2'];
  const params: unknown[] = [orgId, runId];

  if (options.outcome) {
    params.push(options.outcome);
    clauses.push(`mg.outcome = $${params.length}`);
  }
  if (options.stage !== undefined) {
    params.push(options.stage);
    clauses.push(`mg.stage = $${params.length}`);
  }
  if (options.cursorGroupIndex !== undefined) {
    params.push(options.cursorGroupIndex);
    clauses.push(`mg.group_index > $${params.length}`);
  }

  params.push(options.limit + 1);
  const limitIdx = params.length;

  const groupsRes = await client.query<MatchGroupRow>(
    `SELECT
       mg.id,
       mg.group_index,
       mg.outcome,
       mg.rule_id,
       mg.stage,
       mg.confidence_class,
       mg.currency,
       mg.evidence,
       mg.expected_minor::text AS expected_minor,
       mg.observed_minor::text AS observed_minor,
       mg.diff_minor::text AS diff_minor
     FROM match_groups mg
     WHERE ${clauses.join(' AND ')}
     ORDER BY mg.group_index ASC
     LIMIT $${limitIdx}`,
    params,
  );

  const hasMore = groupsRes.rows.length > options.limit;
  const rows = hasMore ? groupsRes.rows.slice(0, options.limit) : groupsRes.rows;

  const membersByGroup = new Map<string, MatchGroupMemberResponse[]>();
  if (rows.length > 0) {
    const groupIds = rows.map((r) => r.id);
    const membersRes = await client.query<MatchGroupMemberJoinedRow>(
      `SELECT
         m.group_id,
         m.transaction_id,
         m.role,
         t.kind,
         t.direction,
         t.reference,
         t.amount_minor::text AS amount_minor,
         t.currency,
         to_char(t.value_date, 'YYYY-MM-DD') AS value_date,
         ds.name AS source_name
       FROM match_group_members m
       JOIN transactions t ON t.id = m.transaction_id AND t.org_id = m.org_id
       JOIN data_sources ds ON ds.id = t.source_id AND ds.org_id = t.org_id
       WHERE m.org_id = $1 AND m.group_id = ANY($2::uuid[])
       ORDER BY m.role ASC, t.occurred_at ASC, t.id ASC`,
      [orgId, groupIds],
    );

    for (const m of membersRes.rows) {
      const list = membersByGroup.get(m.group_id) ?? [];
      list.push({
        transactionId: m.transaction_id,
        role: m.role,
        kind: m.kind,
        direction: m.direction,
        reference: m.reference,
        amountMinor: m.amount_minor,
        currency: m.currency,
        valueDate: m.value_date,
        sourceName: m.source_name,
      });
      membersByGroup.set(m.group_id, list);
    }
  }

  const items: MatchGroupResponse[] = rows.map((g) => ({
    id: g.id,
    groupIndex: g.group_index,
    outcome: g.outcome,
    ruleId: g.rule_id,
    stage: g.stage,
    confidenceClass: g.confidence_class,
    currency: g.currency,
    evidence: g.evidence,
    expectedMinor: g.expected_minor,
    observedMinor: g.observed_minor,
    diffMinor: g.diff_minor,
    members: membersByGroup.get(g.id) ?? [],
  }));

  const last = rows[rows.length - 1];
  const nextCursor = hasMore && last ? String(last.group_index) : null;

  return { items, nextCursor };
}

export async function persistSucceededRunResults(
  client: PoolClient,
  params: {
    ctx: TenantContext;
    runId: string;
    ruleSetId: string;
    ruleSetVersion: number;
    engineVersion: string;
    asOf: string;
    inputFingerprint: string;
    transactionCount: number;
    summary: ReconRunSummary;
    groups: readonly (MatchGroup & { currency: string })[];
    inScopeTxIds: ReadonlySet<string>;
    requestId: string;
  },
): Promise<void> {
  await client.query(
    `UPDATE recon_runs
     SET status = 'succeeded',
         input_fingerprint = $3,
         transaction_count = $4,
         summary = $5::jsonb,
         finished_at = now()
     WHERE org_id = $1 AND id = $2`,
    [
      params.ctx.orgId,
      params.runId,
      params.inputFingerprint,
      String(params.transactionCount),
      JSON.stringify(params.summary),
    ],
  );

  const groupsWithIds: SyncExceptionGroupInput[] = [];

  for (let offset = 0; offset < params.groups.length; offset += RECON_INSERT_CHUNK) {
    const chunk = params.groups.slice(offset, offset + RECON_INSERT_CHUNK);
    const groupIndices = chunk.map((_, idx) => offset + idx);
    const outcomes = chunk.map((g) => g.outcome);
    const ruleIds = chunk.map((g) => g.ruleId);
    const stages = chunk.map((g) => g.stage);
    const confidenceClasses = chunk.map((g) => g.confidenceClass);
    const currencies = chunk.map((g) => g.currency);
    const evidences = chunk.map((g) => JSON.stringify(g.evidence));
    const expectedMinors = chunk.map((g) => g.expectedMinor.toString());
    const observedMinors = chunk.map((g) => g.observedMinor.toString());
    const diffMinors = chunk.map((g) => g.diffMinor.toString());

    const insertedGroups = await client.query<{ id: string; group_index: number }>(
      `INSERT INTO match_groups (
         org_id, run_id, group_index, outcome, rule_id, stage,
         confidence_class, currency, evidence, expected_minor, observed_minor, diff_minor
       )
       SELECT
         $1::uuid, $2::uuid, t.group_index, t.outcome, t.rule_id, t.stage,
         t.confidence_class, t.currency, t.evidence, t.expected_minor, t.observed_minor, t.diff_minor
       FROM UNNEST(
         $3::int[],
         $4::text[],
         $5::text[],
         $6::int[],
         $7::text[],
         $8::text[],
         $9::jsonb[],
         $10::bigint[],
         $11::bigint[],
         $12::bigint[]
       ) AS t(group_index, outcome, rule_id, stage, confidence_class, currency, evidence, expected_minor, observed_minor, diff_minor)
       RETURNING id, group_index`,
      [
        params.ctx.orgId,
        params.runId,
        groupIndices,
        outcomes,
        ruleIds,
        stages,
        confidenceClasses,
        currencies,
        evidences,
        expectedMinors,
        observedMinors,
        diffMinors,
      ],
    );

    const groupIdByIndex = new Map<number, string>();
    for (const row of insertedGroups.rows) {
      groupIdByIndex.set(row.group_index, row.id);
    }

    const memberGroupIds: string[] = [];
    const memberTxIds: string[] = [];
    const memberRoles: string[] = [];

    for (let i = 0; i < chunk.length; i++) {
      const groupId = groupIdByIndex.get(offset + i)!;
      const g = chunk[i]!;
      groupsWithIds.push({
        id: groupId,
        outcome: g.outcome,
        expectedMinor: g.expectedMinor,
        observedMinor: g.observedMinor,
        diffMinor: g.diffMinor,
        memberTxIds: g.members.map((m) => m.transactionId),
      });
      for (const m of g.members) {
        memberGroupIds.push(groupId);
        memberTxIds.push(m.transactionId);
        memberRoles.push(m.role);
      }
    }

    for (let mOff = 0; mOff < memberGroupIds.length; mOff += RECON_INSERT_CHUNK) {
      const mEnd = mOff + RECON_INSERT_CHUNK;
      await client.query(
        `INSERT INTO match_group_members (group_id, org_id, transaction_id, role)
         SELECT t.group_id, $1::uuid, t.transaction_id, t.role
         FROM UNNEST($2::uuid[], $3::uuid[], $4::text[]) AS t(group_id, transaction_id, role)`,
        [
          params.ctx.orgId,
          memberGroupIds.slice(mOff, mEnd),
          memberTxIds.slice(mOff, mEnd),
          memberRoles.slice(mOff, mEnd),
        ],
      );
    }
  }

  const exceptionCounts = await syncExceptionsForRun(client, {
    orgId: params.ctx.orgId,
    runId: params.runId,
    groups: groupsWithIds,
    inScopeTxIds: params.inScopeTxIds,
  });

  await writeAuditEvent(client, params.ctx, {
    action: 'recon_run.completed',
    entityType: 'recon_run',
    entityId: params.runId,
    requestId: params.requestId,
    after: {
      runId: params.runId,
      ruleSetId: params.ruleSetId,
      ruleSetVersion: params.ruleSetVersion,
      engineVersion: params.engineVersion,
      asOf: params.asOf,
      transactionCount: params.transactionCount,
      summary: {
        ...params.summary,
        ...(exceptionCounts ? { exceptions: exceptionCounts } : {}),
      },
    },
  });
}
