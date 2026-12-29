import {
  AI_TOOL_MAX_ROWS,
  type AiExceptionDetailsData,
  type AiMatchingRuleExplanationData,
  type AiReconciliationRunSummaryData,
  type AiRelatedTransactionsData,
  type AiSearchTransactionsData,
  type AiSourceImportSummaryData,
  type AiToolName,
  type SearchTransactionsArgs,
} from '@reconly/shared';
import type { Pool, PoolClient } from 'pg';
import { withTenant } from '../../db/tenant.js';
import type { TenantContext } from '@reconly/shared';

export interface AiValidationState {
  role: string | null;
  sessionValid: boolean;
  messageStatus: 'pending' | 'complete' | 'failed' | null;
  exceptionExists: boolean;
  toolCallCount: number;
}

export async function validateAiCallState(
  client: PoolClient,
  params: {
    orgId: string;
    userId: string;
    sessionId: string;
    messageId: string;
    exceptionId: string;
  },
): Promise<AiValidationState> {
  const memberRes = await client.query<{ role: string }>(
    `SELECT role FROM memberships WHERE org_id = $1 AND user_id = $2 LIMIT 1`,
    [params.orgId, params.userId],
  );
  const role = memberRes.rows[0]?.role ?? null;

  const sessionRes = await client.query<{ id: string }>(
    `SELECT id FROM ai_sessions
     WHERE id = $1 AND org_id = $2 AND user_id = $3 AND exception_id = $4 AND status = 'open'
     LIMIT 1`,
    [params.sessionId, params.orgId, params.userId, params.exceptionId],
  );
  const sessionValid = (sessionRes.rowCount ?? 0) > 0;

  const msgRes = await client.query<{ status: 'pending' | 'complete' | 'failed' }>(
    `SELECT status FROM ai_messages
     WHERE id = $1 AND org_id = $2 AND session_id = $3 AND role = 'assistant'
     LIMIT 1`,
    [params.messageId, params.orgId, params.sessionId],
  );
  const messageStatus = msgRes.rows[0]?.status ?? null;

  const excRes = await client.query<{ id: string }>(
    `SELECT id FROM exceptions WHERE id = $1 AND org_id = $2 LIMIT 1`,
    [params.exceptionId, params.orgId],
  );
  const exceptionExists = (excRes.rowCount ?? 0) > 0;

  const countRes = await client.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
     FROM ai_tool_calls
     WHERE org_id = $1 AND message_id = $2 AND status <> 'denied'`,
    [params.orgId, params.messageId],
  );
  const toolCallCount = Number(countRes.rows[0]?.cnt ?? '0');

  return {
    role,
    sessionValid,
    messageStatus,
    exceptionExists,
    toolCallCount,
  };
}

export async function recordAiToolCall(
  pool: Pool,
  ctx: TenantContext,
  params: {
    messageId: string;
    tool: AiToolName;
    args: Record<string, unknown>;
    resultSummary: Record<string, unknown>;
    status: 'ok' | 'error' | 'denied';
    errorCode: string | null;
    latencyMs: number;
  },
): Promise<string> {
  return withTenant(pool, ctx, async (client) => {
    const res = await client.query<{ id: string }>(
      `INSERT INTO ai_tool_calls (org_id, message_id, tool, args, result_summary, status, error_code, latency_ms)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8)
       RETURNING id`,
      [
        ctx.orgId,
        params.messageId,
        params.tool,
        JSON.stringify(params.args),
        JSON.stringify(params.resultSummary),
        params.status,
        params.errorCode,
        Math.max(0, Math.round(params.latencyMs)),
      ],
    );
    return res.rows[0]!.id;
  });
}

export async function queryExceptionDetails(
  client: PoolClient,
  exceptionId: string,
): Promise<AiExceptionDetailsData | null> {
  const res = await client.query<{
    id: string;
    outcome: AiExceptionDetailsData['outcome'];
    severity: AiExceptionDetailsData['severity'];
    status: AiExceptionDetailsData['status'];
    resolution_kind: AiExceptionDetailsData['resolutionKind'];
    resolution_action: string | null;
    resolution_reason: string | null;
    opened_run_id: string;
    last_run_id: string;
    expected_minor: string | null;
    observed_minor: string | null;
    diff_minor: string | null;
    currency: string;
    age_days: number;
    rule_set_version: number;
  }>(
    `SELECT e.id, e.outcome, e.severity, e.status, e.resolution_kind,
            e.resolution_action, e.resolution_reason, e.opened_run_id, e.last_run_id,
            mg.expected_minor::text AS expected_minor,
            mg.observed_minor::text AS observed_minor,
            mg.diff_minor::text AS diff_minor,
            mg.currency,
            GREATEST(0, (lr.as_of - orun.as_of))::int AS age_days,
            rs.version AS rule_set_version
     FROM exceptions e
     JOIN match_groups mg ON mg.id = e.match_group_id AND mg.org_id = e.org_id
     JOIN recon_runs lr ON lr.id = e.last_run_id AND lr.org_id = e.org_id
     JOIN recon_runs orun ON orun.id = e.opened_run_id AND orun.org_id = e.org_id
     JOIN rule_sets rs ON rs.id = lr.rule_set_id AND rs.org_id = lr.org_id
     WHERE e.id = $1
     LIMIT 1`,
    [exceptionId],
  );

  const row = res.rows[0];
  if (!row) return null;

  const eventsRes = await client.query<{ event_type: string; created_at: Date }>(
    `SELECT type AS event_type, created_at
     FROM exception_events
     WHERE exception_id = $1
     ORDER BY created_at DESC, id DESC`,
    [exceptionId],
  );

  const countsByType: Record<string, number> = {};
  for (const ev of eventsRes.rows) {
    countsByType[ev.event_type] = (countsByType[ev.event_type] ?? 0) + 1;
  }

  const recentEvents = eventsRes.rows.slice(0, 10).map((ev) => ({
    type: ev.event_type,
    createdAt: ev.created_at.toISOString(),
  }));

  const decisionsRes = await client.query<{
    kind: string;
    action: string;
    reason_code: string;
    requires_approval: boolean;
    created_at: Date;
  }>(
    `SELECT kind, action, reason_code, requires_approval, created_at
     FROM decisions
     WHERE exception_id = $1
     ORDER BY created_at DESC, id DESC
     LIMIT 50`,
    [exceptionId],
  );

  return {
    exceptionId: row.id,
    outcome: row.outcome,
    severity: row.severity,
    status: row.status,
    resolutionKind: row.resolution_kind,
    resolutionAction: row.resolution_action,
    resolutionReason: row.resolution_reason,
    amounts: {
      expectedMinor: row.expected_minor,
      observedMinor: row.observed_minor,
      diffMinor: row.diff_minor,
    },
    currency: row.currency,
    ageDays: row.age_days,
    ruleSetVersion: row.rule_set_version,
    openedRunId: row.opened_run_id,
    lastRunId: row.last_run_id,
    historySummary: {
      totalEvents: eventsRes.rows.length,
      countsByType,
      recentEvents,
    },
    decisionSummary: decisionsRes.rows.map((d) => ({
      kind: d.kind,
      action: d.action,
      reasonCode: d.reason_code,
      status:
        d.kind === 'proposal'
          ? d.requires_approval
            ? 'requires_approval'
            : 'direct'
          : d.kind,
      createdAt: d.created_at.toISOString(),
    })),
  };
}

export async function queryRelatedTransactions(
  client: PoolClient,
  exceptionId: string,
): Promise<AiRelatedTransactionsData | null> {
  const excRes = await client.query<{ match_group_id: string }>(
    `SELECT match_group_id FROM exceptions WHERE id = $1 LIMIT 1`,
    [exceptionId],
  );
  const exc = excRes.rows[0];
  if (!exc) return null;

  const countRes = await client.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM match_group_members WHERE group_id = $1`,
    [exc.match_group_id],
  );
  const totalCount = Number(countRes.rows[0]?.cnt ?? '0');

  const txRes = await client.query<{
    id: string;
    source_name: string;
    source_kind: 'gateway' | 'bank';
    kind: AiRelatedTransactionsData['transactions'][number]['kind'];
    direction: 'credit' | 'debit';
    reference: string | null;
    reference_alt: string | null;
    settlement_id: string | null;
    amount_minor: string;
    gross_minor: string | null;
    fee_minor: string | null;
    tax_minor: string | null;
    net_minor: string | null;
    currency: string;
    occurred_at: Date | null;
    value_date: string;
    description: string | null;
    status: string | null;
    flags: string[];
    role: string;
  }>(
    `SELECT t.id, ds.name AS source_name, ds.kind AS source_kind,
            t.kind, t.direction, t.reference, t.reference_alt, t.settlement_id,
            t.amount_minor::text AS amount_minor,
            t.gross_minor::text AS gross_minor,
            t.fee_minor::text AS fee_minor,
            t.tax_minor::text AS tax_minor,
            t.net_minor::text AS net_minor,
            t.currency, t.occurred_at, t.value_date::text AS value_date,
            t.description, t.status, t.flags, mgm.role
     FROM match_group_members mgm
     JOIN transactions t ON t.id = mgm.transaction_id AND t.org_id = mgm.org_id
     JOIN data_sources ds ON ds.id = t.source_id AND ds.org_id = t.org_id
     WHERE mgm.group_id = $1
     ORDER BY t.occurred_at DESC NULLS LAST, t.id ASC
     LIMIT $2`,
    [exc.match_group_id, AI_TOOL_MAX_ROWS],
  );

  return {
    exceptionId,
    totalCount,
    transactions: txRes.rows.map((r) => ({
      id: r.id,
      sourceName: r.source_name,
      sourceKind: r.source_kind,
      kind: r.kind,
      direction: r.direction,
      reference: r.reference,
      referenceAlt: r.reference_alt,
      settlementId: r.settlement_id,
      amountMinor: r.amount_minor,
      grossMinor: r.gross_minor,
      feeMinor: r.fee_minor,
      taxMinor: r.tax_minor,
      netMinor: r.net_minor,
      currency: r.currency,
      occurredAt: r.occurred_at ? r.occurred_at.toISOString() : null,
      valueDate: r.value_date,
      description: r.description,
      status: r.status,
      flags: r.flags ?? [],
      role: r.role,
    })),
  };
}

function buildOutcomeExplanation(
  outcome: AiMatchingRuleExplanationData['outcome'],
  stage: number,
  ruleId: string,
): string {
  switch (outcome) {
    case 'FEE_OR_TAX_DIFFERENCE':
      return `Classified at stage ${stage} (${ruleId}) because the gateway and bank records paired by reference/settlement, and the amount difference matches gateway fee and/or tax components.`;
    case 'AMOUNT_MISMATCH':
      return `Classified at stage ${stage} (${ruleId}) because the gateway and bank records paired by reference or settlement ID, but the observed bank amount differs from the expected amount beyond fee/tax and tolerance.`;
    case 'AMBIGUOUS':
      return `Withheld at stage ${stage} (${ruleId}) because multiple plausible partners matched the same key or amount/date window; no greedy pairing is performed.`;
    case 'REQUIRES_REVIEW':
      return `Suggested at stage ${stage} (${ruleId}) after earlier exact, amount-date, and fee-aware stages found no unique match. Candidate pairs scored above candidates.minScore are ranked for human review.`;
    case 'PENDING_OR_DELAYED':
      return `Classified at stage ${stage} (${ruleId}) after stages 1–4 found no bank partner and the gateway record's age at as_of is within delay.maxDays.`;
    case 'MISSING_IN_BANK':
      return `Classified at stage ${stage} (${ruleId}) after stages 1–4 found no bank partner and the gateway record's age at as_of exceeds delay.maxDays.`;
    case 'MISSING_IN_GATEWAY':
      return `Classified at stage ${stage} (${ruleId}) after stages 1–4 found no matching gateway or settlement record for this bank transaction.`;
    case 'DUPLICATE':
      return `Classified at stage ${stage} (${ruleId}) because multiple distinct records share the same source, currency, direction, reference, and amount.`;
    default:
      return `Classified as ${outcome} at stage ${stage} (${ruleId}) from stored run evidence.`;
  }
}

export async function queryMatchingRuleExplanation(
  client: PoolClient,
  exceptionId: string,
): Promise<AiMatchingRuleExplanationData | null> {
  const res = await client.query<{
    id: string;
    outcome: AiMatchingRuleExplanationData['outcome'];
    rule_id: string;
    stage: number;
    confidence_class: string;
    evidence: Record<string, unknown>;
    rule_set_version: number;
    config: Record<string, unknown>;
  }>(
    `SELECT e.id, e.outcome, mg.rule_id, mg.stage, mg.confidence_class,
            mg.evidence, rs.version AS rule_set_version, rs.config
     FROM exceptions e
     JOIN match_groups mg ON mg.id = e.match_group_id AND mg.org_id = e.org_id
     JOIN recon_runs rr ON rr.id = mg.run_id AND rr.org_id = mg.org_id
     JOIN rule_sets rs ON rs.id = rr.rule_set_id AND rs.org_id = rr.org_id
     WHERE e.id = $1
     LIMIT 1`,
    [exceptionId],
  );

  const row = res.rows[0];
  if (!row) return null;

  const cfg = row.config ?? {};
  const relevantConfig: Record<string, unknown> = {
    exactReference: cfg.exactReference ?? null,
    amountDate: cfg.amountDate ?? null,
    feeAware: cfg.feeAware ?? null,
    delay: cfg.delay ?? null,
    candidates: cfg.candidates ?? null,
  };

  const rawCandidates = Array.isArray(row.evidence?.candidates)
    ? (row.evidence.candidates as Array<Record<string, unknown>>)
    : [];

  const candidatePairs = rawCandidates.slice(0, AI_TOOL_MAX_ROWS).map((c) => ({
    gatewayTransactionId: String(c.gatewayTransactionId ?? c.gatewayId ?? ''),
    bankTransactionId: String(c.bankTransactionId ?? c.bankId ?? ''),
    totalScoreBps: Number(c.totalScoreBps ?? c.scoreBps ?? 0),
    amountScoreBps: Number(c.amountScoreBps ?? 0),
    dateScoreBps: Number(c.dateScoreBps ?? 0),
    referenceScoreBps:
      c.referenceScoreBps === null || c.referenceScoreBps === undefined
        ? null
        : Number(c.referenceScoreBps),
  })).filter((c) => c.gatewayTransactionId.length > 0 && c.bankTransactionId.length > 0);

  return {
    exceptionId: row.id,
    outcome: row.outcome,
    derivedFromStoredEvidence: true,
    ruleId: row.rule_id,
    stage: row.stage,
    confidenceClass: row.confidence_class,
    ruleSetVersion: row.rule_set_version,
    relevantConfig,
    evidence: row.evidence ?? {},
    candidatePairs,
    outcomeExplanation: buildOutcomeExplanation(row.outcome, row.stage, row.rule_id),
  };
}

export async function queryReconciliationRunSummary(
  client: PoolClient,
  runId: string,
): Promise<AiReconciliationRunSummaryData | null> {
  const res = await client.query<{
    id: string;
    status: AiReconciliationRunSummaryData['status'];
    as_of: string;
    engine_version: string;
    rule_set_version: number;
    scope: AiReconciliationRunSummaryData['scope'];
    transaction_count: string | null;
    summary: AiReconciliationRunSummaryData['summary'];
    created_at: Date;
    started_at: Date | null;
    finished_at: Date | null;
  }>(
    `SELECT rr.id, rr.status, rr.as_of::text AS as_of, rr.engine_version,
            rs.version AS rule_set_version, rr.scope,
            rr.transaction_count::text AS transaction_count, rr.summary,
            rr.created_at, rr.started_at, rr.finished_at
     FROM recon_runs rr
     JOIN rule_sets rs ON rs.id = rr.rule_set_id AND rs.org_id = rr.org_id
     WHERE rr.id = $1
     LIMIT 1`,
    [runId],
  );

  const row = res.rows[0];
  if (!row) return null;

  return {
    runId: row.id,
    status: row.status,
    asOf: row.as_of,
    engineVersion: row.engine_version,
    ruleSetVersion: row.rule_set_version,
    scope: row.scope,
    transactionCount: row.transaction_count !== null ? Number(row.transaction_count) : null,
    summary: row.summary,
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at ? row.started_at.toISOString() : null,
    finishedAt: row.finished_at ? row.finished_at.toISOString() : null,
  };
}

export async function querySearchTransactions(
  client: PoolClient,
  filters: SearchTransactionsArgs,
): Promise<AiSearchTransactionsData> {
  const where: string[] = [];
  const params: unknown[] = [];

  if (filters.reference !== undefined) {
    params.push(filters.reference);
    where.push(`(t.reference = $${params.length} OR t.reference_alt = $${params.length})`);
  }
  if (filters.amountMinorFrom !== undefined) {
    params.push(filters.amountMinorFrom);
    where.push(`t.amount_minor >= $${params.length}::bigint`);
  }
  if (filters.amountMinorTo !== undefined) {
    params.push(filters.amountMinorTo);
    where.push(`t.amount_minor <= $${params.length}::bigint`);
  }
  if (filters.valueDateFrom !== undefined) {
    params.push(filters.valueDateFrom);
    where.push(`t.value_date >= $${params.length}::date`);
  }
  if (filters.valueDateTo !== undefined) {
    params.push(filters.valueDateTo);
    where.push(`t.value_date <= $${params.length}::date`);
  }
  if (filters.sourceKind !== undefined) {
    params.push(filters.sourceKind);
    where.push(`ds.kind = $${params.length}`);
  }
  if (filters.kind !== undefined) {
    params.push(filters.kind);
    where.push(`t.kind = $${params.length}`);
  }
  if (filters.direction !== undefined) {
    params.push(filters.direction);
    where.push(`t.direction = $${params.length}`);
  }
  if (filters.currency !== undefined) {
    params.push(filters.currency);
    where.push(`t.currency = $${params.length}`);
  }

  const limit = Math.min(filters.limit ?? AI_TOOL_MAX_ROWS, AI_TOOL_MAX_ROWS);
  params.push(limit);

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const res = await client.query<{
    id: string;
    source_id: string;
    source_name: string;
    source_kind: 'gateway' | 'bank';
    kind: AiSearchTransactionsData['transactions'][number]['kind'];
    direction: 'credit' | 'debit';
    reference: string | null;
    reference_alt: string | null;
    settlement_id: string | null;
    amount_minor: string;
    currency: string;
    occurred_at: Date | null;
    value_date: string;
    description: string | null;
    status: string | null;
    flags: string[];
  }>(
    `SELECT t.id, t.source_id, ds.name AS source_name, ds.kind AS source_kind,
            t.kind, t.direction, t.reference, t.reference_alt, t.settlement_id,
            t.amount_minor::text AS amount_minor, t.currency,
            t.occurred_at, t.value_date::text AS value_date,
            t.description, t.status, t.flags
     FROM transactions t
     JOIN data_sources ds ON ds.id = t.source_id AND ds.org_id = t.org_id
     ${whereSql}
     ORDER BY t.occurred_at DESC NULLS LAST, t.id DESC
     LIMIT $${params.length}`,
    params,
  );

  return {
    totalReturned: res.rows.length,
    transactions: res.rows.map((r) => ({
      id: r.id,
      sourceId: r.source_id,
      sourceName: r.source_name,
      sourceKind: r.source_kind,
      kind: r.kind,
      direction: r.direction,
      reference: r.reference,
      referenceAlt: r.reference_alt,
      settlementId: r.settlement_id,
      amountMinor: r.amount_minor,
      currency: r.currency,
      occurredAt: r.occurred_at ? r.occurred_at.toISOString() : null,
      valueDate: r.value_date,
      description: r.description,
      status: r.status,
      flags: r.flags ?? [],
    })),
  };
}

export async function querySourceImportSummary(
  client: PoolClient,
  batchId: string,
): Promise<AiSourceImportSummaryData | null> {
  const res = await client.query<{
    id: string;
    source_id: string;
    source_name: string;
    source_kind: 'gateway' | 'bank';
    filename: string;
    status: string;
    row_count: string | null;
    valid_row_count: string | null;
    error_count: string | null;
    duplicate_row_count: string | null;
    committed_row_count: string | null;
    skipped_existing_count: string | null;
    skipped_rejected_count: string | null;
    validation_report: {
      issueCounts?: Array<{ code: string; severity: string; count: number }>;
    } | null;
    created_at: Date;
    previewed_at: Date | null;
    mapped_at: Date | null;
    validated_at: Date | null;
    committed_at: Date | null;
  }>(
    `SELECT ib.id, ib.source_id, ds.name AS source_name, ds.kind AS source_kind,
            ib.original_filename AS filename, ib.status,
            ib.row_count::text AS row_count,
            ib.valid_row_count::text AS valid_row_count,
            ib.error_count::text AS error_count,
            ib.duplicate_row_count::text AS duplicate_row_count,
            ib.committed_row_count::text AS committed_row_count,
            ib.skipped_existing_count::text AS skipped_existing_count,
            ib.skipped_rejected_count::text AS skipped_rejected_count,
            ib.validation_report,
            ib.created_at, ib.previewed_at, ib.mapped_at, ib.validated_at, ib.committed_at
     FROM import_batches ib
     JOIN data_sources ds ON ds.id = ib.source_id AND ds.org_id = ib.org_id
     WHERE ib.id = $1
     LIMIT 1`,
    [batchId],
  );

  const row = res.rows[0];
  if (!row) return null;

  const issueCounts = Array.isArray(row.validation_report?.issueCounts)
    ? row.validation_report.issueCounts.map((ic) => ({
        code: String(ic.code),
        severity: String(ic.severity),
        count: Number(ic.count),
      }))
    : [];

  return {
    batchId: row.id,
    sourceId: row.source_id,
    sourceName: row.source_name,
    sourceKind: row.source_kind,
    filename: row.filename,
    status: row.status,
    rowCount: row.row_count !== null ? Number(row.row_count) : null,
    validRowCount: row.valid_row_count !== null ? Number(row.valid_row_count) : null,
    errorCount: row.error_count !== null ? Number(row.error_count) : null,
    duplicateRowCount: row.duplicate_row_count !== null ? Number(row.duplicate_row_count) : null,
    committedRowCount: row.committed_row_count !== null ? Number(row.committed_row_count) : null,
    skippedExistingCount:
      row.skipped_existing_count !== null ? Number(row.skipped_existing_count) : null,
    skippedRejectedCount:
      row.skipped_rejected_count !== null ? Number(row.skipped_rejected_count) : null,
    issueCounts,
    createdAt: row.created_at.toISOString(),
    previewedAt: row.previewed_at ? row.previewed_at.toISOString() : null,
    mappedAt: row.mapped_at ? row.mapped_at.toISOString() : null,
    validatedAt: row.validated_at ? row.validated_at.toISOString() : null,
    committedAt: row.committed_at ? row.committed_at.toISOString() : null,
  };
}
