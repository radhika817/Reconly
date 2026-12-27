import { createHash, randomUUID } from 'node:crypto';
import { civilDateToDays } from '@reconly/engine';
import {
  availableActions,
  deriveSeverity,
  reconRunScopeSchema,
  ruleSetSchema,
  type DecisionAction,
  type DecisionKind,
  type DecisionRecord,
  type ExceptionDetailResponse,
  type ExceptionEvent,
  type ExceptionEventType,
  type ExceptionListItem,
  type ExceptionSeverity,
  type ExceptionStatus,
  type ExceptionsSummaryResponse,
  type MatchGroupMemberResponse,
  type MatchGroupOutcomeSchema,
  type MatchMemberRoleSchema,
  type ReconRunExceptionCounts,
  type ReconRunScope,
  type Role,
} from '@reconly/shared';
import type { Pool, PoolClient } from 'pg';
import { withTenant } from '../../db/tenant.js';
import {
  cursorTimestampSql,
  decodeCursorPayload,
  encodeCursorPayload,
} from '../../http/cursor.js';
import { NonRetryableError } from '../jobs/jobs.errors.js';
import { buildScopeWhereClause } from '../recon/recon.repo.js';

const CHUNK_SIZE = 1_000;
const LOOKUP_CHUNK_SIZE = 5_000;

export interface SyncExceptionGroupInput {
  id: string;
  outcome: MatchGroupOutcomeSchema;
  expectedMinor: bigint;
  observedMinor: bigint;
  diffMinor: bigint;
  memberTxIds: string[];
}

export function computeExceptionFingerprint(memberTransactionIds: readonly string[]): string {
  const sorted = [...memberTransactionIds].sort();
  return createHash('sha256').update(sorted.join('\u001F'), 'utf8').digest('hex');
}

interface ExistingExceptionRow {
  id: string;
  fingerprint: string;
  match_group_id: string;
  outcome: MatchGroupOutcomeSchema;
  severity: ExceptionSeverity;
  status: ExceptionStatus;
  last_run_id: string;
  opened_as_of: string;
}

interface PendingEventInsert {
  exceptionId: string;
  type: ExceptionEventType;
  body: Record<string, unknown>;
}

export async function syncExceptionsForRun(
  client: PoolClient,
  params: {
    orgId: string;
    runId: string;
    groups: readonly SyncExceptionGroupInput[];
    inScopeTxIds: ReadonlySet<string>;
  },
): Promise<ReconRunExceptionCounts | null> {
  // Serialize concurrent exception syncs per organization.
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('exceptions_sync'), hashtext($1))`, [
    params.orgId,
  ]);

  const runRes = await client.query<{
    id: string;
    status: string;
    as_of: string;
    exceptions_synced_at: Date | null;
    rule_set_config: unknown;
  }>(
    `SELECT
       r.id,
       r.status,
       to_char(r.as_of, 'YYYY-MM-DD') AS as_of,
       r.exceptions_synced_at,
       rs.config AS rule_set_config
     FROM recon_runs r
     JOIN rule_sets rs ON rs.id = r.rule_set_id AND rs.org_id = r.org_id
     WHERE r.org_id = $1 AND r.id = $2
     FOR UPDATE OF r`,
    [params.orgId, params.runId],
  );

  const runRow = runRes.rows[0];
  if (!runRow) {
    throw new NonRetryableError('recon_run_not_found', 'Reconciliation run not found');
  }
  if (runRow.status !== 'succeeded') {
    return null;
  }
  if (runRow.exceptions_synced_at !== null) {
    return null;
  }

  const ruleSet = ruleSetSchema.parse(runRow.rule_set_config);
  const approvalThresholdMinor = BigInt(ruleSet.approval.reviewerRequiredAboveMinor);
  const currentAsOf = runRow.as_of;
  const currentAsOfDays = civilDateToDays(currentAsOf);

  // Build maps purely from the in-memory groups & members passed by the caller.
  const txToOutcome = new Map<string, MatchGroupOutcomeSchema>();
  const txToGroupId = new Map<string, string>();
  const nonMatchedGroups: Array<SyncExceptionGroupInput & { fingerprint: string }> = [];
  const seenFingerprints = new Set<string>();
  const groupIdToFingerprint = new Map<string, string>();

  for (const g of params.groups) {
    for (const txId of g.memberTxIds) {
      txToOutcome.set(txId, g.outcome);
      txToGroupId.set(txId, g.id);
    }
    if (g.outcome === 'MATCHED') continue;

    const fingerprint = computeExceptionFingerprint(g.memberTxIds);
    if (seenFingerprints.has(fingerprint)) {
      throw new NonRetryableError(
        'duplicate_exception_fingerprint',
        'Two non-matched groups in the same run share identical member transactions',
      );
    }
    seenFingerprints.add(fingerprint);
    groupIdToFingerprint.set(g.id, fingerprint);
    nonMatchedGroups.push({
      ...g,
      fingerprint,
    });
  }

  const fingerprints = nonMatchedGroups.map((g) => g.fingerprint);

  // Load existing exceptions for reappearing fingerprints in chunks of 5000.
  const existingByFingerprint = new Map<string, ExistingExceptionRow>();
  if (fingerprints.length > 0) {
    for (let i = 0; i < fingerprints.length; i += LOOKUP_CHUNK_SIZE) {
      const slice = fingerprints.slice(i, i + LOOKUP_CHUNK_SIZE);
      const exRes = await client.query<ExistingExceptionRow>(
        `SELECT
           e.id,
           e.fingerprint,
           e.match_group_id,
           e.outcome,
           e.severity,
           e.status,
           e.last_run_id,
           to_char(r_open.as_of, 'YYYY-MM-DD') AS opened_as_of
         FROM exceptions e
         JOIN recon_runs r_open ON r_open.id = e.opened_run_id AND r_open.org_id = e.org_id
         WHERE e.org_id = $1 AND e.fingerprint = ANY($2::text[])
         FOR UPDATE OF e`,
        [params.orgId, slice],
      );
      for (const row of exRes.rows) {
        existingByFingerprint.set(row.fingerprint, row);
      }
    }
  }

  // Load unresolved exceptions that did NOT reappear in this run.
  const missingUnresolvedRes = await client.query<{
    id: string;
    match_group_id: string;
    fingerprint: string;
  }>(
    `SELECT e.id, e.match_group_id, e.fingerprint
     FROM exceptions e
     WHERE e.org_id = $1
       AND e.status <> 'resolved'
       AND NOT (e.fingerprint = ANY($2::text[]))
     FOR UPDATE OF e`,
    [params.orgId, fingerprints],
  );

  // Prepare inserts, updates, and events.
  const newExceptions: Array<{
    id: string;
    matchGroupId: string;
    outcome: MatchGroupOutcomeSchema;
    severity: ExceptionSeverity;
    fingerprint: string;
    basisMinor: bigint;
  }> = [];

  const relinkOnlyUpdates: Array<{ id: string; matchGroupId: string }> = [];
  const activeUpdates: Array<{
    id: string;
    matchGroupId: string;
    outcome: MatchGroupOutcomeSchema;
    severity: ExceptionSeverity;
    basisMinor: bigint;
  }> = [];

  const pendingEvents: PendingEventInsert[] = [];
  const fingerprintToExceptionId = new Map<string, string>();

  let opened = 0;
  let reappeared = 0;

  for (const g of nonMatchedGroups) {
    const existing = existingByFingerprint.get(g.fingerprint);
    if (!existing) {
      const id = randomUUID();
      const { severity, basisMinor } = deriveSeverity({
        outcome: g.outcome,
        expectedMinor: g.expectedMinor,
        observedMinor: g.observedMinor,
        diffMinor: g.diffMinor,
        approvalThresholdMinor,
        ageDays: 0,
      });
      newExceptions.push({
        id,
        matchGroupId: g.id,
        outcome: g.outcome,
        severity,
        fingerprint: g.fingerprint,
        basisMinor,
      });
      fingerprintToExceptionId.set(g.fingerprint, id);
      pendingEvents.push({
        exceptionId: id,
        type: 'opened',
        body: {
          runId: params.runId,
          matchGroupId: g.id,
          outcome: g.outcome,
          severity,
          basisMinor: basisMinor.toString(),
        },
      });
      opened += 1;
    } else {
      reappeared += 1;
      fingerprintToExceptionId.set(g.fingerprint, existing.id);
      const linkChanged =
        existing.match_group_id !== g.id || existing.last_run_id !== params.runId;

      if (existing.status === 'resolved') {
        // Terminal state stands: relink last_run_id & match_group_id only.
        if (linkChanged) {
          relinkOnlyUpdates.push({ id: existing.id, matchGroupId: g.id });
          pendingEvents.push({
            exceptionId: existing.id,
            type: 'relinked',
            body: {
              runId: params.runId,
              oldMatchGroupId: existing.match_group_id,
              newMatchGroupId: g.id,
            },
          });
        }
      } else {
        const ageDays = Math.max(0, currentAsOfDays - civilDateToDays(existing.opened_as_of));
        const { severity, basisMinor } = deriveSeverity({
          outcome: g.outcome,
          expectedMinor: g.expectedMinor,
          observedMinor: g.observedMinor,
          diffMinor: g.diffMinor,
          approvalThresholdMinor,
          ageDays,
        });

        activeUpdates.push({
          id: existing.id,
          matchGroupId: g.id,
          outcome: g.outcome,
          severity,
          basisMinor,
        });

        if (linkChanged) {
          pendingEvents.push({
            exceptionId: existing.id,
            type: 'relinked',
            body: {
              runId: params.runId,
              oldMatchGroupId: existing.match_group_id,
              newMatchGroupId: g.id,
            },
          });
        }
        if (existing.outcome !== g.outcome) {
          pendingEvents.push({
            exceptionId: existing.id,
            type: 'outcome_changed',
            body: {
              runId: params.runId,
              oldOutcome: existing.outcome,
              newOutcome: g.outcome,
            },
          });
        }
        if (existing.severity !== severity) {
          pendingEvents.push({
            exceptionId: existing.id,
            type: 'severity_changed',
            body: {
              runId: params.runId,
              oldSeverity: existing.severity,
              newSeverity: severity,
              basisMinor: basisMinor.toString(),
              ageDays,
            },
          });
        }
      }
    }
  }

  // Evaluate missing unresolved exceptions for auto-resolve or supersede.
  const autoResolvedIds: string[] = [];
  const supersededIds: string[] = [];

  if (missingUnresolvedRes.rows.length > 0) {
    const oldGroupIds = missingUnresolvedRes.rows.map((r) => r.match_group_id);
    const oldMembersByGroup = new Map<string, string[]>();

    for (let i = 0; i < oldGroupIds.length; i += LOOKUP_CHUNK_SIZE) {
      const slice = oldGroupIds.slice(i, i + LOOKUP_CHUNK_SIZE);
      const oldMembersRes = await client.query<{
        group_id: string;
        transaction_id: string;
      }>(
        `SELECT group_id, transaction_id
         FROM match_group_members
         WHERE org_id = $1 AND group_id = ANY($2::uuid[])`,
        [params.orgId, slice],
      );
      for (const row of oldMembersRes.rows) {
        const list = oldMembersByGroup.get(row.group_id);
        if (list) list.push(row.transaction_id);
        else oldMembersByGroup.set(row.group_id, [row.transaction_id]);
      }
    }

    for (const ex of missingUnresolvedRes.rows) {
      const memberIds = oldMembersByGroup.get(ex.match_group_id) ?? [];
      if (memberIds.length === 0) continue;

      const allInScope = memberIds.every((txId) => params.inScopeTxIds.has(txId));
      if (!allInScope) {
        // Narrower run: leave untouched.
        continue;
      }

      const allMatched = memberIds.every((txId) => txToOutcome.get(txId) === 'MATCHED');
      if (allMatched) {
        autoResolvedIds.push(ex.id);
        const matchedGroupIds = [...new Set(memberIds.map((txId) => txToGroupId.get(txId)!))];
        pendingEvents.push({
          exceptionId: ex.id,
          type: 'auto_resolved_by_match',
          body: {
            runId: params.runId,
            matchGroupIds: matchedGroupIds,
          },
        });
      } else {
        supersededIds.push(ex.id);
        const newExceptionIds = new Set<string>();
        for (const txId of memberIds) {
          const newGroupId = txToGroupId.get(txId);
          if (!newGroupId) continue;
          const fp = groupIdToFingerprint.get(newGroupId);
          if (!fp) continue;
          const newExcId = fingerprintToExceptionId.get(fp);
          if (newExcId) newExceptionIds.add(newExcId);
        }
        pendingEvents.push({
          exceptionId: ex.id,
          type: 'superseded_by_run',
          body: {
            runId: params.runId,
            supersededByExceptionIds: [...newExceptionIds].sort(),
          },
        });
      }
    }
  }

  // Persist new exceptions in chunks.
  for (let i = 0; i < newExceptions.length; i += CHUNK_SIZE) {
    const chunk = newExceptions.slice(i, i + CHUNK_SIZE);
    await client.query(
      `INSERT INTO exceptions (
         id, org_id, match_group_id, outcome, severity, status,
         opened_run_id, last_run_id, fingerprint, basis_minor
       )
       SELECT
         t.id, $1::uuid, t.match_group_id, t.outcome, t.severity, 'open',
         $2::uuid, $2::uuid, t.fingerprint, t.basis_minor
       FROM UNNEST(
         $3::uuid[],
         $4::uuid[],
         $5::text[],
         $6::text[],
         $7::text[],
         $8::bigint[]
       ) AS t(id, match_group_id, outcome, severity, fingerprint, basis_minor)`,
      [
        params.orgId,
        params.runId,
        chunk.map((c) => c.id),
        chunk.map((c) => c.matchGroupId),
        chunk.map((c) => c.outcome),
        chunk.map((c) => c.severity),
        chunk.map((c) => c.fingerprint),
        chunk.map((c) => c.basisMinor.toString()),
      ],
    );
  }

  // Persist relink-only updates on resolved exceptions.
  for (let i = 0; i < relinkOnlyUpdates.length; i += CHUNK_SIZE) {
    const chunk = relinkOnlyUpdates.slice(i, i + CHUNK_SIZE);
    await client.query(
      `UPDATE exceptions e
       SET match_group_id = u.match_group_id,
           last_run_id = $2::uuid,
           updated_at = now(),
           version = e.version + 1
       FROM UNNEST($3::uuid[], $4::uuid[]) AS u(id, match_group_id)
       WHERE e.org_id = $1::uuid AND e.id = u.id`,
      [
        params.orgId,
        params.runId,
        chunk.map((c) => c.id),
        chunk.map((c) => c.matchGroupId),
      ],
    );
  }

  // Persist active exception updates.
  for (let i = 0; i < activeUpdates.length; i += CHUNK_SIZE) {
    const chunk = activeUpdates.slice(i, i + CHUNK_SIZE);
    await client.query(
      `UPDATE exceptions e
       SET match_group_id = u.match_group_id,
           last_run_id = $2::uuid,
           outcome = u.outcome,
           severity = u.severity,
           basis_minor = u.basis_minor,
           updated_at = now(),
           version = e.version + 1
       FROM UNNEST(
         $3::uuid[],
         $4::uuid[],
         $5::text[],
         $6::text[],
         $7::bigint[]
       ) AS u(id, match_group_id, outcome, severity, basis_minor)
       WHERE e.org_id = $1::uuid AND e.id = u.id`,
      [
        params.orgId,
        params.runId,
        chunk.map((c) => c.id),
        chunk.map((c) => c.matchGroupId),
        chunk.map((c) => c.outcome),
        chunk.map((c) => c.severity),
        chunk.map((c) => c.basisMinor.toString()),
      ],
    );
  }

  // Persist auto-resolved exceptions.
  if (autoResolvedIds.length > 0) {
    await client.query(
      `UPDATE exceptions
       SET status = 'resolved',
           resolution_kind = 'auto_resolved_by_match',
           pending_decision_id = NULL,
           last_run_id = $2::uuid,
           resolved_at = now(),
           updated_at = now(),
           version = version + 1
       WHERE org_id = $1::uuid AND id = ANY($3::uuid[])`,
      [params.orgId, params.runId, autoResolvedIds],
    );
  }

  // Persist superseded exceptions.
  if (supersededIds.length > 0) {
    await client.query(
      `UPDATE exceptions
       SET status = 'resolved',
           resolution_kind = 'superseded_by_run',
           pending_decision_id = NULL,
           last_run_id = $2::uuid,
           resolved_at = now(),
           updated_at = now(),
           version = version + 1
       WHERE org_id = $1::uuid AND id = ANY($3::uuid[])`,
      [params.orgId, params.runId, supersededIds],
    );
  }

  // Persist exception_events in chunks.
  for (let i = 0; i < pendingEvents.length; i += CHUNK_SIZE) {
    const chunk = pendingEvents.slice(i, i + CHUNK_SIZE);
    await client.query(
      `INSERT INTO exception_events (org_id, exception_id, type, actor_id, body, run_id)
       SELECT $1::uuid, t.exception_id, t.type, NULL, t.body, $2::uuid
       FROM UNNEST($3::uuid[], $4::text[], $5::jsonb[]) AS t(exception_id, type, body)`,
      [
        params.orgId,
        params.runId,
        chunk.map((e) => e.exceptionId),
        chunk.map((e) => e.type),
        chunk.map((e) => JSON.stringify(e.body)),
      ],
    );
  }

  const openRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt FROM exceptions WHERE org_id = $1 AND status <> 'resolved'`,
    [params.orgId],
  );
  const openTotal = openRes.rows[0]?.cnt ?? 0;

  const counts: ReconRunExceptionCounts = {
    opened,
    reappeared,
    autoResolved: autoResolvedIds.length,
    superseded: supersededIds.length,
    openTotal,
  };

  await client.query(
    `UPDATE recon_runs
     SET exceptions_synced_at = now(),
         summary = jsonb_set(COALESCE(summary, '{}'::jsonb), '{exceptions}', $3::jsonb)
     WHERE org_id = $1 AND id = $2`,
    [params.orgId, params.runId, JSON.stringify(counts)],
  );

  return counts;
}

export interface ExceptionsCursor {
  severityRank: number;
  createdAt: string;
  id: string;
}

export function encodeExceptionsCursor(cursor: ExceptionsCursor): string {
  return encodeCursorPayload({
    severityRank: cursor.severityRank,
    createdAt: cursor.createdAt,
    id: cursor.id,
  });
}

export function decodeExceptionsCursor(raw: string): ExceptionsCursor | null {
  return decodeCursorPayload(raw, (val): val is ExceptionsCursor => {
    if (!val || typeof val !== 'object') return false;
    const obj = val as { severityRank?: unknown; createdAt?: unknown; id?: unknown };
    return (
      typeof obj.severityRank === 'number' &&
      Number.isInteger(obj.severityRank) &&
      typeof obj.createdAt === 'string' &&
      typeof obj.id === 'string' &&
      !Number.isNaN(Date.parse(obj.createdAt))
    );
  });
}

interface ExceptionListRow {
  id: string;
  outcome: MatchGroupOutcomeSchema;
  severity: ExceptionSeverity;
  severity_rank: number;
  status: ExceptionStatus;
  resolution_kind: 'auto_resolved_by_match' | 'superseded_by_run' | 'human' | null;
  assignee_id: string | null;
  expected_minor: string;
  observed_minor: string;
  diff_minor: string;
  basis_minor: string;
  member_count: number;
  opened_run_id: string;
  last_run_id: string;
  opened_as_of: string;
  cursor_created_at: string;
  created_at: Date;
  updated_at: Date;
  resolved_at: Date | null;
}

export async function listExceptions(
  client: PoolClient,
  orgId: string,
  options: {
    limit: number;
    cursor?: ExceptionsCursor;
    status?: ExceptionStatus;
    outcome?: MatchGroupOutcomeSchema;
    severity?: ExceptionSeverity;
    assigneeId?: string;
    runId?: string;
    pending?: 'approval';
  },
): Promise<{ items: ExceptionListItem[]; nextCursor: string | null }> {
  const latestRunRes = await client.query<{ as_of: string | null }>(
    `SELECT to_char(as_of, 'YYYY-MM-DD') AS as_of
     FROM recon_runs
     WHERE org_id = $1 AND status = 'succeeded'
     ORDER BY created_at DESC, id DESC
     LIMIT 1`,
    [orgId],
  );
  const latestAsOf = latestRunRes.rows[0]?.as_of ?? null;
  const latestDays = latestAsOf ? civilDateToDays(latestAsOf) : null;

  const clauses: string[] = ['e.org_id = $1'];
  const params: unknown[] = [orgId];

  if (options.status) {
    params.push(options.status);
    clauses.push(`e.status = $${params.length}`);
  }
  if (options.outcome) {
    params.push(options.outcome);
    clauses.push(`e.outcome = $${params.length}`);
  }
  if (options.severity) {
    params.push(options.severity);
    clauses.push(`e.severity = $${params.length}`);
  }
  if (options.assigneeId) {
    params.push(options.assigneeId);
    clauses.push(`e.assignee_id = $${params.length}`);
  }
  if (options.runId) {
    params.push(options.runId);
    clauses.push(`e.last_run_id = $${params.length}`);
  }
  if (options.pending === 'approval') {
    clauses.push(`e.status = 'pending_approval'`);
  }
  if (options.cursor) {
    params.push(options.cursor.severityRank);
    const rankIdx = params.length;
    params.push(options.cursor.createdAt);
    const tsIdx = params.length;
    params.push(options.cursor.id);
    const idIdx = params.length;
    clauses.push(
      `(
        CASE e.severity WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END > $${rankIdx}
        OR (
          CASE e.severity WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END = $${rankIdx}
          AND (e.created_at, e.id) < ($${tsIdx}::timestamptz, $${idIdx}::uuid)
        )
      )`,
    );
  }

  params.push(options.limit + 1);
  const limitIdx = params.length;

  const res = await client.query<ExceptionListRow>(
    `SELECT
       e.id,
       e.outcome,
       e.severity,
       CASE e.severity WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END AS severity_rank,
       e.status,
       e.resolution_kind,
       e.assignee_id,
       mg.expected_minor::text AS expected_minor,
       mg.observed_minor::text AS observed_minor,
       mg.diff_minor::text AS diff_minor,
       e.basis_minor::text AS basis_minor,
       (SELECT count(*)::int FROM match_group_members m WHERE m.org_id = e.org_id AND m.group_id = e.match_group_id) AS member_count,
       e.opened_run_id,
       e.last_run_id,
       to_char(r_open.as_of, 'YYYY-MM-DD') AS opened_as_of,
       ${cursorTimestampSql('e.created_at')},
       e.created_at,
       e.updated_at,
       e.resolved_at
     FROM exceptions e
     JOIN match_groups mg ON mg.id = e.match_group_id AND mg.org_id = e.org_id
     JOIN recon_runs r_open ON r_open.id = e.opened_run_id AND r_open.org_id = e.org_id
     WHERE ${clauses.join(' AND ')}
     ORDER BY severity_rank ASC, e.created_at DESC, e.id DESC
     LIMIT $${limitIdx}`,
    params,
  );

  const hasMore = res.rows.length > options.limit;
  const rows = hasMore ? res.rows.slice(0, options.limit) : res.rows;

  const items: ExceptionListItem[] = rows.map((row) => ({
    id: row.id,
    outcome: row.outcome,
    severity: row.severity,
    status: row.status,
    resolutionKind: row.resolution_kind,
    assigneeId: row.assignee_id,
    expectedMinor: row.expected_minor,
    observedMinor: row.observed_minor,
    diffMinor: row.diff_minor,
    basisMinor: row.basis_minor,
    memberCount: row.member_count,
    ageDays:
      latestDays === null ? 0 : Math.max(0, latestDays - civilDateToDays(row.opened_as_of)),
    openedRunId: row.opened_run_id,
    lastRunId: row.last_run_id,
    openedAsOf: row.opened_as_of,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    resolvedAt: row.resolved_at ? row.resolved_at.toISOString() : null,
  }));

  const last = rows[rows.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeExceptionsCursor({
          severityRank: last.severity_rank,
          createdAt: last.cursor_created_at,
          id: last.id,
        })
      : null;

  return { items, nextCursor };
}

export async function getExceptionDetail(
  client: PoolClient,
  orgId: string,
  exceptionId: string,
  caller?: { userId: string; role: Role },
): Promise<ExceptionDetailResponse | null> {
  const latestRunRes = await client.query<{ as_of: string | null }>(
    `SELECT to_char(as_of, 'YYYY-MM-DD') AS as_of
     FROM recon_runs
     WHERE org_id = $1 AND status = 'succeeded'
     ORDER BY created_at DESC, id DESC
     LIMIT 1`,
    [orgId],
  );
  const latestAsOf = latestRunRes.rows[0]?.as_of ?? null;
  const latestDays = latestAsOf ? civilDateToDays(latestAsOf) : null;

  const exRes = await client.query<{
    id: string;
    outcome: MatchGroupOutcomeSchema;
    severity: ExceptionSeverity;
    status: ExceptionStatus;
    resolution_kind: 'auto_resolved_by_match' | 'superseded_by_run' | 'human' | null;
    assignee_id: string | null;
    assignee_email: string | null;
    assignee_display_name: string | null;
    pending_decision_id: string | null;
    resolution_action: DecisionAction | null;
    resolution_reason: string | null;
    fingerprint: string;
    version: number;
    match_group_id: string;
    basis_minor: string;
    opened_run_id: string;
    last_run_id: string;
    opened_as_of: string;
    created_at: Date;
    updated_at: Date;
    resolved_at: Date | null;
    group_index: number;
    group_outcome: MatchGroupOutcomeSchema;
    rule_id: string;
    stage: number;
    confidence_class: string;
    evidence: Record<string, unknown>;
    expected_minor: string;
    observed_minor: string;
    diff_minor: string;
  }>(
    `SELECT
       e.id,
       e.outcome,
       e.severity,
       e.status,
       e.resolution_kind,
       e.assignee_id,
       u_assignee.email AS assignee_email,
       u_assignee.display_name AS assignee_display_name,
       e.pending_decision_id,
       e.resolution_action,
       e.resolution_reason,
       e.fingerprint,
       e.version,
       e.match_group_id,
       e.basis_minor::text AS basis_minor,
       e.opened_run_id,
       e.last_run_id,
       to_char(r_open.as_of, 'YYYY-MM-DD') AS opened_as_of,
       ${cursorTimestampSql('e.created_at')},
       e.created_at,
       e.updated_at,
       e.resolved_at,
       mg.group_index,
       mg.outcome AS group_outcome,
       mg.rule_id,
       mg.stage,
       mg.confidence_class,
       mg.evidence,
       mg.expected_minor::text AS expected_minor,
       mg.observed_minor::text AS observed_minor,
       mg.diff_minor::text AS diff_minor
     FROM exceptions e
     JOIN match_groups mg ON mg.id = e.match_group_id AND mg.org_id = e.org_id
     JOIN recon_runs r_open ON r_open.id = e.opened_run_id AND r_open.org_id = e.org_id
     LEFT JOIN users u_assignee ON u_assignee.id = e.assignee_id
     WHERE e.org_id = $1 AND e.id = $2
     LIMIT 1`,
    [orgId, exceptionId],
  );

  const row = exRes.rows[0];
  if (!row) return null;

  const membersRes = await client.query<{
    transaction_id: string;
    role: MatchMemberRoleSchema;
    kind: string;
    direction: 'credit' | 'debit';
    reference: string | null;
    amount_minor: string;
    currency: string;
    value_date: string;
    source_name: string;
  }>(
    `SELECT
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
     WHERE m.org_id = $1 AND m.group_id = $2
     ORDER BY m.role ASC, t.occurred_at ASC, t.id ASC`,
    [orgId, row.match_group_id],
  );

  const members: MatchGroupMemberResponse[] = membersRes.rows.map((m) => ({
    transactionId: m.transaction_id,
    role: m.role,
    kind: m.kind,
    direction: m.direction,
    reference: m.reference,
    amountMinor: m.amount_minor,
    currency: m.currency,
    valueDate: m.value_date,
    sourceName: m.source_name,
  }));

  const eventsRes = await client.query<{
    id: string;
    type: ExceptionEventType;
    actor_id: string | null;
    body: Record<string, unknown>;
    run_id: string | null;
    created_at: Date;
  }>(
    `SELECT id, type, actor_id, body, run_id, created_at
     FROM exception_events
     WHERE org_id = $1 AND exception_id = $2
     ORDER BY created_at DESC, id DESC`,
    [orgId, row.id],
  );

  const events: ExceptionEvent[] = eventsRes.rows.map((ev) => ({
    id: ev.id,
    type: ev.type,
    actorId: ev.actor_id,
    body: ev.body,
    runId: ev.run_id,
    createdAt: ev.created_at.toISOString(),
  }));

  const decisionsRes = await client.query<{
    id: string;
    exception_id: string;
    kind: DecisionKind;
    action: DecisionAction;
    reason_code: string;
    note: string | null;
    actor_id: string;
    actor_email: string;
    actor_display_name: string;
    proposal_id: string | null;
    requires_approval: boolean;
    basis_minor: string;
    threshold_minor: string;
    original_outcome: MatchGroupOutcomeSchema;
    created_at: Date;
  }>(
    `SELECT
       d.id,
       d.exception_id,
       d.kind,
       d.action,
       d.reason_code,
       d.note,
       d.actor_id,
       u.email AS actor_email,
       u.display_name AS actor_display_name,
       d.proposal_id,
       d.requires_approval,
       d.basis_minor::text AS basis_minor,
       d.threshold_minor::text AS threshold_minor,
       d.original_outcome,
       d.created_at
     FROM decisions d
     JOIN users u ON u.id = d.actor_id
     WHERE d.org_id = $1 AND d.exception_id = $2
     ORDER BY d.created_at DESC, d.id DESC`,
    [orgId, row.id],
  );

  const decisions: DecisionRecord[] = decisionsRes.rows.map((d) => ({
    id: d.id,
    kind: d.kind,
    action: d.action,
    reasonCode: d.reason_code,
    note: d.note,
    actor: {
      id: d.actor_id,
      email: d.actor_email,
      displayName: d.actor_display_name,
    },
    proposalId: d.proposal_id,
    requiresApproval: d.requires_approval,
    basisMinor: d.basis_minor,
    thresholdMinor: d.threshold_minor,
    originalOutcome: d.original_outcome,
    createdAt: d.created_at.toISOString(),
  }));

  const pendingDecision = row.pending_decision_id
    ? (decisions.find((d) => d.id === row.pending_decision_id) ?? null)
    : null;

  const actions = caller
    ? availableActions({
        status: row.status,
        role: caller.role,
        userId: caller.userId,
        proposerId: pendingDecision?.actor.id ?? null,
        assigneeId: row.assignee_id,
        resolutionKind: row.resolution_kind,
      })
    : [];

  return {
    exception: {
      id: row.id,
      outcome: row.outcome,
      severity: row.severity,
      status: row.status,
      resolutionKind: row.resolution_kind,
      assigneeId: row.assignee_id,
      assignee: row.assignee_id
        ? {
            id: row.assignee_id,
            email: row.assignee_email ?? '',
            displayName: row.assignee_display_name ?? '',
          }
        : null,
      pendingDecisionId: row.pending_decision_id,
      resolutionAction: row.resolution_action,
      resolutionReason: row.resolution_reason,
      expectedMinor: row.expected_minor,
      observedMinor: row.observed_minor,
      diffMinor: row.diff_minor,
      basisMinor: row.basis_minor,
      memberCount: members.length,
      ageDays:
        latestDays === null ? 0 : Math.max(0, latestDays - civilDateToDays(row.opened_as_of)),
      openedRunId: row.opened_run_id,
      lastRunId: row.last_run_id,
      openedAsOf: row.opened_as_of,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      resolvedAt: row.resolved_at ? row.resolved_at.toISOString() : null,
      fingerprint: row.fingerprint,
      version: row.version,
      matchGroupId: row.match_group_id,
    },
    group: {
      id: row.match_group_id,
      groupIndex: row.group_index,
      outcome: row.group_outcome,
      ruleId: row.rule_id,
      stage: row.stage,
      confidenceClass: row.confidence_class,
      evidence: row.evidence,
      expectedMinor: row.expected_minor,
      observedMinor: row.observed_minor,
      diffMinor: row.diff_minor,
      members,
    },
    events,
    pendingDecision,
    decisions,
    availableActions: actions,
  };
}

export async function getExceptionsSummary(
  client: PoolClient,
  orgId: string,
): Promise<ExceptionsSummaryResponse> {
  const res = await client.query<{
    status: ExceptionStatus;
    outcome: MatchGroupOutcomeSchema;
    severity: ExceptionSeverity;
    cnt: number;
  }>(
    `SELECT status, outcome, severity, count(*)::int AS cnt
     FROM exceptions
     WHERE org_id = $1 AND status <> 'resolved'
     GROUP BY status, outcome, severity`,
    [orgId],
  );

  const byStatus: Record<string, number> = {};
  const byOutcome: Record<string, number> = {};
  const bySeverity = { low: 0, medium: 0, high: 0 };
  let openTotal = 0;

  for (const row of res.rows) {
    openTotal += row.cnt;
    byStatus[row.status] = (byStatus[row.status] ?? 0) + row.cnt;
    byOutcome[row.outcome] = (byOutcome[row.outcome] ?? 0) + row.cnt;
    bySeverity[row.severity] += row.cnt;
  }

  return {
    openTotal,
    byStatus,
    byOutcome,
    bySeverity,
  };
}

export async function syncExceptionsFromDbRun(
  client: PoolClient,
  params: { orgId: string; runId: string },
): Promise<ReconRunExceptionCounts | null> {
  const runMetaRes = await client.query<{
    scope: unknown;
    exceptions_synced_at: Date | null;
  }>(
    `SELECT scope, exceptions_synced_at
     FROM recon_runs
     WHERE org_id = $1 AND id = $2`,
    [params.orgId, params.runId],
  );
  const runMeta = runMetaRes.rows[0];
  if (!runMeta || runMeta.exceptions_synced_at !== null) {
    return null;
  }

  const scope: ReconRunScope = reconRunScopeSchema.parse(runMeta.scope);
  const { whereSql, params: scopeParams } = buildScopeWhereClause(params.orgId, scope);
  const inScopeTxIds = new Set<string>();

  await client.query(
    `DECLARE backfill_scope_cursor NO SCROLL CURSOR FOR
     SELECT t.id
     FROM transactions t
     JOIN data_sources ds ON ds.id = t.source_id AND ds.org_id = t.org_id
     WHERE ${whereSql}`,
    scopeParams,
  );
  try {
    while (true) {
      const res = await client.query<{ id: string }>(
        `FETCH ${LOOKUP_CHUNK_SIZE} FROM backfill_scope_cursor`,
      );
      if (res.rows.length === 0) break;
      for (const r of res.rows) inScopeTxIds.add(r.id);
      if (res.rows.length < LOOKUP_CHUNK_SIZE) break;
    }
  } finally {
    await client.query('CLOSE backfill_scope_cursor').catch(() => undefined);
  }

  const groups: SyncExceptionGroupInput[] = [];
  await client.query(
    `DECLARE backfill_groups_cursor NO SCROLL CURSOR FOR
     SELECT
       id,
       outcome,
       expected_minor::text AS expected_minor,
       observed_minor::text AS observed_minor,
       diff_minor::text AS diff_minor
     FROM match_groups
     WHERE org_id = $1 AND run_id = $2
     ORDER BY group_index ASC`,
    [params.orgId, params.runId],
  );
  try {
    while (true) {
      const gRes = await client.query<{
        id: string;
        outcome: MatchGroupOutcomeSchema;
        expected_minor: string;
        observed_minor: string;
        diff_minor: string;
      }>(`FETCH ${LOOKUP_CHUNK_SIZE} FROM backfill_groups_cursor`);
      if (gRes.rows.length === 0) break;

      const groupIds = gRes.rows.map((g) => g.id);
      const mRes = await client.query<{ group_id: string; transaction_id: string }>(
        `SELECT group_id, transaction_id
         FROM match_group_members
         WHERE org_id = $1 AND group_id = ANY($2::uuid[])`,
        [params.orgId, groupIds],
      );
      const membersByGroup = new Map<string, string[]>();
      for (const m of mRes.rows) {
        const list = membersByGroup.get(m.group_id);
        if (list) list.push(m.transaction_id);
        else membersByGroup.set(m.group_id, [m.transaction_id]);
      }

      for (const g of gRes.rows) {
        groups.push({
          id: g.id,
          outcome: g.outcome,
          expectedMinor: BigInt(g.expected_minor),
          observedMinor: BigInt(g.observed_minor),
          diffMinor: BigInt(g.diff_minor),
          memberTxIds: membersByGroup.get(g.id) ?? [],
        });
      }
      if (gRes.rows.length < LOOKUP_CHUNK_SIZE) break;
    }
  } finally {
    await client.query('CLOSE backfill_groups_cursor').catch(() => undefined);
  }

  return syncExceptionsForRun(client, {
    orgId: params.orgId,
    runId: params.runId,
    groups,
    inScopeTxIds,
  });
}

export async function backfillExceptionsForOrg(
  appPool: Pool,
  ctx: import('@reconly/shared').TenantContext,
): Promise<Array<{ runId: string; counts: ReconRunExceptionCounts | null }>> {
  return withTenant(appPool, ctx, async (client) => {
    const runsRes = await client.query<{ id: string }>(
      `SELECT id
       FROM recon_runs
       WHERE org_id = $1
         AND status = 'succeeded'
         AND exceptions_synced_at IS NULL
       ORDER BY created_at ASC, id ASC`,
      [ctx.orgId],
    );

    const results: Array<{ runId: string; counts: ReconRunExceptionCounts | null }> = [];
    for (const r of runsRes.rows) {
      const counts = await syncExceptionsFromDbRun(client, {
        orgId: ctx.orgId,
        runId: r.id,
      });
      results.push({ runId: r.id, counts });
    }
    return results;
  });
}
