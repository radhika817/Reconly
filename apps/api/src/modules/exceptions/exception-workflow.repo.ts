import {
  can,
  isTransitionAllowed,
  requiresApproval,
  type AssigneeOption,
  type DecisionAction,
  type ExceptionStatus,
  type MatchGroupOutcomeSchema,
  type Role,
} from '@reconly/shared';
import type { PoolClient } from 'pg';
import { AppError } from '../../http/errors.js';
import { getActiveRuleSet } from '../rules/rule-sets.repo.js';

interface LockedExceptionRow {
  id: string;
  outcome: MatchGroupOutcomeSchema;
  status: ExceptionStatus;
  resolution_kind: 'auto_resolved_by_match' | 'superseded_by_run' | 'human' | null;
  assignee_id: string | null;
  pending_decision_id: string | null;
  basis_minor: string;
  version: number;
}

interface ProposalRow {
  id: string;
  actor_id: string;
  action: DecisionAction;
  reason_code: string;
  basis_minor: string;
  threshold_minor: string;
  original_outcome: MatchGroupOutcomeSchema;
}

async function lockExceptionForUpdate(
  client: PoolClient,
  orgId: string,
  exceptionId: string,
  expectedVersion: number,
): Promise<LockedExceptionRow> {
  const res = await client.query<LockedExceptionRow>(
    `SELECT
       id,
       outcome,
       status,
       resolution_kind,
       assignee_id,
       pending_decision_id,
       basis_minor::text AS basis_minor,
       version
     FROM exceptions
     WHERE org_id = $1 AND id = $2
     FOR UPDATE`,
    [orgId, exceptionId],
  );

  const row = res.rows[0];
  if (!row) {
    throw new AppError({
      status: 404,
      code: 'exception_not_found',
      title: 'Not Found',
      detail: 'Exception not found',
    });
  }

  if (row.version !== expectedVersion) {
    throw new AppError({
      status: 409,
      code: 'version_conflict',
      title: 'Version Conflict',
      detail: `Exception version mismatch (expected ${expectedVersion}, current ${row.version})`,
    });
  }

  return row;
}

async function insertExceptionEvent(
  client: PoolClient,
  params: {
    orgId: string;
    exceptionId: string;
    type: string;
    actorId: string;
    body: Record<string, unknown>;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO exception_events (org_id, exception_id, type, actor_id, body, run_id)
     VALUES ($1, $2, $3, $4, $5::jsonb, NULL)`,
    [
      params.orgId,
      params.exceptionId,
      params.type,
      params.actorId,
      JSON.stringify(params.body),
    ],
  );
}

async function insertAuditEvent(
  client: PoolClient,
  params: {
    orgId: string;
    actorId: string;
    action: string;
    entityId: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
    requestId: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO audit_events (org_id, actor_id, action, entity_type, entity_id, before, after, request_id)
     VALUES ($1, $2, $3, 'exception', $4, $5::jsonb, $6::jsonb, $7)`,
    [
      params.orgId,
      params.actorId,
      params.action,
      params.entityId,
      params.before ? JSON.stringify(params.before) : null,
      params.after ? JSON.stringify(params.after) : null,
      params.requestId,
    ],
  );
}

function mapDecisionPgError(err: unknown): never {
  if (err && typeof err === 'object' && 'code' in err) {
    const pgErr = err as { code?: string; message?: string };
    if (pgErr.code === 'P0001' && pgErr.message?.includes('four_eyes_violation')) {
      throw new AppError({
        status: 403,
        code: 'four_eyes_violation',
        title: 'Forbidden',
        detail: 'Approver or rejecter must be a different user from the proposer',
      });
    }
    if (pgErr.code === '23505') {
      throw new AppError({
        status: 409,
        code: 'exception_state_invalid',
        title: 'Conflict',
        detail: 'Proposal has already been decided',
      });
    }
  }
  throw err;
}

export async function listAssignees(client: PoolClient, orgId: string): Promise<AssigneeOption[]> {
  const res = await client.query<{
    id: string;
    email: string;
    display_name: string;
    role: string;
  }>(
    `SELECT u.id, u.email, u.display_name, m.role
     FROM memberships m
     JOIN users u ON u.id = m.user_id
     WHERE m.org_id = $1
     ORDER BY u.display_name ASC, u.email ASC`,
    [orgId],
  );

  return res.rows
    .filter((r) => can(r.role as Role, 'exceptions.work'))
    .map((r) => ({
      id: r.id,
      email: r.email,
      displayName: r.display_name,
      role: r.role as Role,
    }));
}

export async function assignException(
  client: PoolClient,
  params: {
    orgId: string;
    exceptionId: string;
    actorId: string;
    expectedVersion: number;
    assigneeId: string | null;
    requestId: string;
  },
): Promise<void> {
  const row = await lockExceptionForUpdate(
    client,
    params.orgId,
    params.exceptionId,
    params.expectedVersion,
  );

  const action = params.assigneeId !== null ? 'assign' : 'unassign';
  if (!isTransitionAllowed(row.status, action)) {
    throw new AppError({
      status: 409,
      code: 'exception_state_invalid',
      title: 'Invalid Exception State',
      detail: `Cannot ${action} exception in status '${row.status}'`,
    });
  }

  if (params.assigneeId !== null) {
    const memberRes = await client.query<{ role: string }>(
      `SELECT role
       FROM memberships
       WHERE org_id = $1 AND user_id = $2
       LIMIT 1`,
      [params.orgId, params.assigneeId],
    );
    const member = memberRes.rows[0];
    if (!member || !can(member.role as Role, 'exceptions.work')) {
      throw new AppError({
        status: 422,
        code: 'validation_failed',
        title: 'Validation Failed',
        detail: 'Assignee must be an organization member with exceptions.work permission',
        errors: [
          {
            field: 'assigneeId',
            code: 'invalid_assignee',
            message: 'Must be an organization member with exceptions.work permission',
          },
        ],
      });
    }
  }

  const nextStatus: ExceptionStatus =
    row.status === 'open' && params.assigneeId !== null ? 'in_investigation' : row.status;

  await client.query(
    `UPDATE exceptions
     SET assignee_id = $3,
         status = $4,
         version = version + 1,
         updated_at = now()
     WHERE org_id = $1 AND id = $2`,
    [params.orgId, params.exceptionId, params.assigneeId, nextStatus],
  );

  await insertExceptionEvent(client, {
    orgId: params.orgId,
    exceptionId: params.exceptionId,
    type: params.assigneeId !== null ? 'assigned' : 'unassigned',
    actorId: params.actorId,
    body: {
      assigneeId: params.assigneeId,
      previousAssigneeId: row.assignee_id,
    },
  });

  if (nextStatus !== row.status) {
    await insertExceptionEvent(client, {
      orgId: params.orgId,
      exceptionId: params.exceptionId,
      type: 'started',
      actorId: params.actorId,
      body: {
        from: row.status,
        to: nextStatus,
        trigger: 'assign',
      },
    });
  }

  await insertAuditEvent(client, {
    orgId: params.orgId,
    actorId: params.actorId,
    action: params.assigneeId !== null ? 'exception.assigned' : 'exception.unassigned',
    entityId: params.exceptionId,
    before: { assigneeId: row.assignee_id, status: row.status },
    after: { assigneeId: params.assigneeId, status: nextStatus },
    requestId: params.requestId,
  });
}

export async function startException(
  client: PoolClient,
  params: {
    orgId: string;
    exceptionId: string;
    actorId: string;
    expectedVersion: number;
    requestId: string;
  },
): Promise<void> {
  const row = await lockExceptionForUpdate(
    client,
    params.orgId,
    params.exceptionId,
    params.expectedVersion,
  );

  if (!isTransitionAllowed(row.status, 'start')) {
    throw new AppError({
      status: 409,
      code: 'exception_state_invalid',
      title: 'Invalid Exception State',
      detail: `Cannot start investigation from status '${row.status}'`,
    });
  }

  await client.query(
    `UPDATE exceptions
     SET status = 'in_investigation',
         version = version + 1,
         updated_at = now()
     WHERE org_id = $1 AND id = $2`,
    [params.orgId, params.exceptionId],
  );

  await insertExceptionEvent(client, {
    orgId: params.orgId,
    exceptionId: params.exceptionId,
    type: 'started',
    actorId: params.actorId,
    body: {
      from: row.status,
      to: 'in_investigation',
      trigger: 'start',
    },
  });

  await insertAuditEvent(client, {
    orgId: params.orgId,
    actorId: params.actorId,
    action: 'exception.started',
    entityId: params.exceptionId,
    before: { status: row.status },
    after: { status: 'in_investigation' },
    requestId: params.requestId,
  });
}

export async function addExceptionNote(
  client: PoolClient,
  params: {
    orgId: string;
    exceptionId: string;
    actorId: string;
    expectedVersion: number;
    note: string;
    requestId: string;
  },
): Promise<void> {
  const row = await lockExceptionForUpdate(
    client,
    params.orgId,
    params.exceptionId,
    params.expectedVersion,
  );

  if (!isTransitionAllowed(row.status, 'note')) {
    throw new AppError({
      status: 409,
      code: 'exception_state_invalid',
      title: 'Invalid Exception State',
      detail: `Cannot add note to exception in status '${row.status}'`,
    });
  }

  await client.query(
    `UPDATE exceptions
     SET version = version + 1,
         updated_at = now()
     WHERE org_id = $1 AND id = $2`,
    [params.orgId, params.exceptionId],
  );

  await insertExceptionEvent(client, {
    orgId: params.orgId,
    exceptionId: params.exceptionId,
    type: 'note_added',
    actorId: params.actorId,
    body: { note: params.note },
  });

  // Never log or audit plain-text note content — record character length only.
  await insertAuditEvent(client, {
    orgId: params.orgId,
    actorId: params.actorId,
    action: 'exception.note_added',
    entityId: params.exceptionId,
    before: null,
    after: { noteLength: params.note.length },
    requestId: params.requestId,
  });
}

export async function proposeExceptionDecision(
  client: PoolClient,
  params: {
    orgId: string;
    exceptionId: string;
    actorId: string;
    expectedVersion: number;
    action: DecisionAction;
    reasonCode: string;
    note?: string;
    requestId: string;
  },
): Promise<void> {
  const row = await lockExceptionForUpdate(
    client,
    params.orgId,
    params.exceptionId,
    params.expectedVersion,
  );

  const workflowAction = params.action === 'resolve' ? 'propose_resolve' : 'propose_exclude';
  if (!isTransitionAllowed(row.status, workflowAction)) {
    throw new AppError({
      status: 409,
      code: 'exception_state_invalid',
      title: 'Invalid Exception State',
      detail: `Cannot propose ${params.action} from status '${row.status}'`,
    });
  }

  const activeRuleSet = await getActiveRuleSet(client, params.orgId);
  if (!activeRuleSet) {
    throw new AppError({
      status: 404,
      code: 'no_active_rule_set',
      title: 'Not Found',
      detail: 'No active rule set configured for this organization',
    });
  }

  const thresholdMinor = BigInt(activeRuleSet.config.approval.reviewerRequiredAboveMinor);
  const basisMinor = BigInt(row.basis_minor);
  const needsApproval = requiresApproval(basisMinor, thresholdMinor);

  if (row.status === 'open') {
    await insertExceptionEvent(client, {
      orgId: params.orgId,
      exceptionId: params.exceptionId,
      type: 'started',
      actorId: params.actorId,
      body: {
        from: 'open',
        to: 'in_investigation',
        trigger: 'propose',
      },
    });
  }

  const decisionKind = needsApproval ? 'proposal' : 'direct';
  const decisionRes = await client.query<{ id: string }>(
    `INSERT INTO decisions (
       org_id,
       exception_id,
       kind,
       action,
       reason_code,
       note,
       actor_id,
       proposal_id,
       requires_approval,
       basis_minor,
       threshold_minor,
       original_outcome
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8, $9::bigint, $10::bigint, $11)
     RETURNING id`,
    [
      params.orgId,
      params.exceptionId,
      decisionKind,
      params.action,
      params.reasonCode,
      params.note ?? null,
      params.actorId,
      needsApproval,
      row.basis_minor,
      thresholdMinor.toString(),
      row.outcome,
    ],
  );
  const decisionId = decisionRes.rows[0]!.id;

  await insertExceptionEvent(client, {
    orgId: params.orgId,
    exceptionId: params.exceptionId,
    type: 'proposed',
    actorId: params.actorId,
    body: {
      decisionId,
      action: params.action,
      reasonCode: params.reasonCode,
      note: params.note ?? null,
      requiresApproval: needsApproval,
      basisMinor: row.basis_minor,
      thresholdMinor: thresholdMinor.toString(),
    },
  });

  if (needsApproval) {
    await client.query(
      `UPDATE exceptions
       SET status = 'pending_approval',
           pending_decision_id = $3,
           version = version + 1,
           updated_at = now()
       WHERE org_id = $1 AND id = $2`,
      [params.orgId, params.exceptionId, decisionId],
    );

    await insertAuditEvent(client, {
      orgId: params.orgId,
      actorId: params.actorId,
      action: 'exception.resolution_proposed',
      entityId: params.exceptionId,
      before: { status: row.status },
      after: {
        status: 'pending_approval',
        decisionId,
        action: params.action,
        reasonCode: params.reasonCode,
        requiresApproval: true,
        basisMinor: row.basis_minor,
        thresholdMinor: thresholdMinor.toString(),
        noteLength: params.note ? params.note.length : 0,
      },
      requestId: params.requestId,
    });
  } else {
    const nextOutcome: MatchGroupOutcomeSchema =
      params.action === 'exclude' ? 'IGNORED_OR_EXCLUDED' : row.outcome;

    await client.query(
      `UPDATE exceptions
       SET status = 'resolved',
           resolution_kind = 'human',
           resolution_action = $3,
           resolution_reason = $4,
           pending_decision_id = NULL,
           outcome = $5,
           resolved_at = now(),
           version = version + 1,
           updated_at = now()
       WHERE org_id = $1 AND id = $2`,
      [params.orgId, params.exceptionId, params.action, params.reasonCode, nextOutcome],
    );

    await insertExceptionEvent(client, {
      orgId: params.orgId,
      exceptionId: params.exceptionId,
      type: params.action === 'exclude' ? 'excluded' : 'resolved',
      actorId: params.actorId,
      body: {
        decisionId,
        action: params.action,
        reasonCode: params.reasonCode,
        note: params.note ?? null,
        direct: true,
        originalOutcome: row.outcome,
        newOutcome: nextOutcome,
      },
    });

    await insertAuditEvent(client, {
      orgId: params.orgId,
      actorId: params.actorId,
      action: 'exception.resolved',
      entityId: params.exceptionId,
      before: { status: row.status, outcome: row.outcome },
      after: {
        status: 'resolved',
        resolutionKind: 'human',
        decisionId,
        action: params.action,
        reasonCode: params.reasonCode,
        direct: true,
        outcome: nextOutcome,
        noteLength: params.note ? params.note.length : 0,
      },
      requestId: params.requestId,
    });
  }
}

export async function approveExceptionDecision(
  client: PoolClient,
  params: {
    orgId: string;
    exceptionId: string;
    actorId: string;
    expectedVersion: number;
    note?: string;
    requestId: string;
  },
): Promise<void> {
  const row = await lockExceptionForUpdate(
    client,
    params.orgId,
    params.exceptionId,
    params.expectedVersion,
  );

  if (!isTransitionAllowed(row.status, 'approve') || !row.pending_decision_id) {
    throw new AppError({
      status: 409,
      code: 'exception_state_invalid',
      title: 'Invalid Exception State',
      detail: `Cannot approve exception in status '${row.status}'`,
    });
  }

  const propRes = await client.query<ProposalRow>(
    `SELECT
       id,
       actor_id,
       action,
       reason_code,
       basis_minor::text AS basis_minor,
       threshold_minor::text AS threshold_minor,
       original_outcome
     FROM decisions
     WHERE org_id = $1 AND id = $2
     LIMIT 1`,
    [params.orgId, row.pending_decision_id],
  );
  const proposal = propRes.rows[0];
  if (!proposal) {
    throw new AppError({
      status: 409,
      code: 'exception_state_invalid',
      title: 'Invalid Exception State',
      detail: 'Pending proposal not found',
    });
  }

  if (proposal.actor_id === params.actorId) {
    throw new AppError({
      status: 403,
      code: 'four_eyes_violation',
      title: 'Forbidden',
      detail: 'Approver must be a different user from the proposer',
    });
  }

  let decisionId: string;
  try {
    const res = await client.query<{ id: string }>(
      `INSERT INTO decisions (
         org_id,
         exception_id,
         kind,
         action,
         reason_code,
         note,
         actor_id,
         proposal_id,
         requires_approval,
         basis_minor,
         threshold_minor,
         original_outcome
       )
       VALUES ($1, $2, 'approval', $3, $4, $5, $6, $7, true, $8::bigint, $9::bigint, $10)
       RETURNING id`,
      [
        params.orgId,
        params.exceptionId,
        proposal.action,
        proposal.reason_code,
        params.note ?? null,
        params.actorId,
        proposal.id,
        proposal.basis_minor,
        proposal.threshold_minor,
        proposal.original_outcome,
      ],
    );
    decisionId = res.rows[0]!.id;
  } catch (err) {
    mapDecisionPgError(err);
  }

  const nextOutcome: MatchGroupOutcomeSchema =
    proposal.action === 'exclude' ? 'IGNORED_OR_EXCLUDED' : row.outcome;

  await client.query(
    `UPDATE exceptions
     SET status = 'resolved',
         resolution_kind = 'human',
         resolution_action = $3,
         resolution_reason = $4,
         pending_decision_id = NULL,
         outcome = $5,
         resolved_at = now(),
         version = version + 1,
         updated_at = now()
     WHERE org_id = $1 AND id = $2`,
    [params.orgId, params.exceptionId, proposal.action, proposal.reason_code, nextOutcome],
  );

  await insertExceptionEvent(client, {
    orgId: params.orgId,
    exceptionId: params.exceptionId,
    type: 'approved',
    actorId: params.actorId,
    body: {
      decisionId,
      proposalId: proposal.id,
      action: proposal.action,
      reasonCode: proposal.reason_code,
      note: params.note ?? null,
      originalOutcome: row.outcome,
      newOutcome: nextOutcome,
    },
  });

  await insertExceptionEvent(client, {
    orgId: params.orgId,
    exceptionId: params.exceptionId,
    type: proposal.action === 'exclude' ? 'excluded' : 'resolved',
    actorId: params.actorId,
    body: {
      decisionId,
      proposalId: proposal.id,
      action: proposal.action,
      reasonCode: proposal.reason_code,
      direct: false,
      originalOutcome: row.outcome,
      newOutcome: nextOutcome,
    },
  });

  await insertAuditEvent(client, {
    orgId: params.orgId,
    actorId: params.actorId,
    action: 'exception.approved',
    entityId: params.exceptionId,
    before: { status: row.status, outcome: row.outcome },
    after: {
      status: 'resolved',
      resolutionKind: 'human',
      decisionId,
      proposalId: proposal.id,
      action: proposal.action,
      reasonCode: proposal.reason_code,
      outcome: nextOutcome,
      noteLength: params.note ? params.note.length : 0,
    },
    requestId: params.requestId,
  });
}

export async function rejectExceptionDecision(
  client: PoolClient,
  params: {
    orgId: string;
    exceptionId: string;
    actorId: string;
    expectedVersion: number;
    reason: string;
    requestId: string;
  },
): Promise<void> {
  const row = await lockExceptionForUpdate(
    client,
    params.orgId,
    params.exceptionId,
    params.expectedVersion,
  );

  if (!isTransitionAllowed(row.status, 'reject') || !row.pending_decision_id) {
    throw new AppError({
      status: 409,
      code: 'exception_state_invalid',
      title: 'Invalid Exception State',
      detail: `Cannot reject exception in status '${row.status}'`,
    });
  }

  const propRes = await client.query<ProposalRow>(
    `SELECT
       id,
       actor_id,
       action,
       reason_code,
       basis_minor::text AS basis_minor,
       threshold_minor::text AS threshold_minor,
       original_outcome
     FROM decisions
     WHERE org_id = $1 AND id = $2
     LIMIT 1`,
    [params.orgId, row.pending_decision_id],
  );
  const proposal = propRes.rows[0];
  if (!proposal) {
    throw new AppError({
      status: 409,
      code: 'exception_state_invalid',
      title: 'Invalid Exception State',
      detail: 'Pending proposal not found',
    });
  }

  if (proposal.actor_id === params.actorId) {
    throw new AppError({
      status: 403,
      code: 'four_eyes_violation',
      title: 'Forbidden',
      detail: 'Rejecter must be a different user from the proposer',
    });
  }

  let decisionId: string;
  try {
    const res = await client.query<{ id: string }>(
      `INSERT INTO decisions (
         org_id,
         exception_id,
         kind,
         action,
         reason_code,
         note,
         actor_id,
         proposal_id,
         requires_approval,
         basis_minor,
         threshold_minor,
         original_outcome
       )
       VALUES ($1, $2, 'rejection', $3, $4, $5, $6, $7, true, $8::bigint, $9::bigint, $10)
       RETURNING id`,
      [
        params.orgId,
        params.exceptionId,
        proposal.action,
        proposal.reason_code,
        params.reason,
        params.actorId,
        proposal.id,
        proposal.basis_minor,
        proposal.threshold_minor,
        proposal.original_outcome,
      ],
    );
    decisionId = res.rows[0]!.id;
  } catch (err) {
    mapDecisionPgError(err);
  }

  await client.query(
    `UPDATE exceptions
     SET status = 'in_investigation',
         pending_decision_id = NULL,
         version = version + 1,
         updated_at = now()
     WHERE org_id = $1 AND id = $2`,
    [params.orgId, params.exceptionId],
  );

  await insertExceptionEvent(client, {
    orgId: params.orgId,
    exceptionId: params.exceptionId,
    type: 'rejected',
    actorId: params.actorId,
    body: {
      decisionId,
      proposalId: proposal.id,
      reason: params.reason,
      from: 'pending_approval',
      to: 'in_investigation',
    },
  });

  await insertAuditEvent(client, {
    orgId: params.orgId,
    actorId: params.actorId,
    action: 'exception.rejected',
    entityId: params.exceptionId,
    before: { status: row.status },
    after: {
      status: 'in_investigation',
      decisionId,
      proposalId: proposal.id,
      reasonLength: params.reason.length,
    },
    requestId: params.requestId,
  });
}

export async function reopenException(
  client: PoolClient,
  params: {
    orgId: string;
    exceptionId: string;
    actorId: string;
    expectedVersion: number;
    reason: string;
    requestId: string;
  },
): Promise<void> {
  const row = await lockExceptionForUpdate(
    client,
    params.orgId,
    params.exceptionId,
    params.expectedVersion,
  );

  if (!isTransitionAllowed(row.status, 'reopen') || row.resolution_kind !== 'human') {
    throw new AppError({
      status: 409,
      code: 'exception_state_invalid',
      title: 'Invalid Exception State',
      detail: 'Only human-resolved exceptions can be reopened',
    });
  }

  let restoredOutcome: MatchGroupOutcomeSchema = row.outcome;
  if (row.outcome === 'IGNORED_OR_EXCLUDED') {
    const prevRes = await client.query<{ original_outcome: MatchGroupOutcomeSchema }>(
      `SELECT original_outcome
       FROM decisions
       WHERE org_id = $1 AND exception_id = $2 AND kind IN ('direct', 'approval')
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [params.orgId, params.exceptionId],
    );
    if (prevRes.rows[0]) {
      restoredOutcome = prevRes.rows[0].original_outcome;
    }
  }

  await client.query(
    `UPDATE exceptions
     SET status = 'open',
         resolution_kind = NULL,
         resolution_action = NULL,
         resolution_reason = NULL,
         pending_decision_id = NULL,
         resolved_at = NULL,
         outcome = $3,
         version = version + 1,
         updated_at = now()
     WHERE org_id = $1 AND id = $2`,
    [params.orgId, params.exceptionId, restoredOutcome],
  );

  await insertExceptionEvent(client, {
    orgId: params.orgId,
    exceptionId: params.exceptionId,
    type: 'reopened',
    actorId: params.actorId,
    body: {
      reason: params.reason,
      previousOutcome: row.outcome,
      restoredOutcome,
    },
  });

  await insertAuditEvent(client, {
    orgId: params.orgId,
    actorId: params.actorId,
    action: 'exception.reopened',
    entityId: params.exceptionId,
    before: { status: row.status, outcome: row.outcome },
    after: {
      status: 'open',
      outcome: restoredOutcome,
      reasonLength: params.reason.length,
    },
    requestId: params.requestId,
  });
}

