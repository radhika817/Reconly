import type {
  ExceptionSeverity,
  ExceptionStatus,
  MatchGroupOutcomeSchema,
  TransactionDetailResponse,
  TransactionDirection,
  TransactionKind,
  TransactionListItem,
  TransactionsListResponse,
} from '@reconly/shared';
import type { PoolClient } from 'pg';
import {
  cursorTimestampSql,
  decodeTimestampCursor,
  encodeTimestampCursor,
  type TimestampCursor,
} from '../../http/cursor.js';

export interface TransactionFilterOptions {
  sourceId?: string;
  sourceKind?: 'gateway' | 'bank';
  kind?: TransactionKind;
  direction?: TransactionDirection;
  currency?: string;
  reference?: string;
  amountMinorFrom?: string;
  amountMinorTo?: string;
  valueDateFrom?: string;
  valueDateTo?: string;
  status?: string;
  batchId?: string;
}

export function buildTransactionsWhereClause(
  orgId: string,
  filters: TransactionFilterOptions,
  startParamIndex = 1,
): { clauses: string[]; params: unknown[] } {
  const clauses: string[] = [`t.org_id = $${startParamIndex}`];
  const params: unknown[] = [orgId];

  const push = (val: unknown) => {
    params.push(val);
    return `$${startParamIndex + params.length - 1}`;
  };

  if (filters.sourceId) {
    const idx = push(filters.sourceId);
    clauses.push(`t.source_id = ${idx}::uuid`);
  }
  if (filters.sourceKind) {
    const idx = push(filters.sourceKind);
    clauses.push(`ds.kind = ${idx}`);
  }
  if (filters.kind) {
    const idx = push(filters.kind);
    clauses.push(`t.kind = ${idx}`);
  }
  if (filters.direction) {
    const idx = push(filters.direction);
    clauses.push(`t.direction = ${idx}`);
  }
  if (filters.currency) {
    const idx = push(filters.currency);
    clauses.push(`t.currency = ${idx}`);
  }
  if (filters.reference) {
    const idx = push(filters.reference);
    clauses.push(`(t.reference = ${idx} OR t.reference_alt = ${idx})`);
  }
  if (filters.amountMinorFrom !== undefined) {
    const idx = push(filters.amountMinorFrom);
    clauses.push(`t.amount_minor >= ${idx}::bigint`);
  }
  if (filters.amountMinorTo !== undefined) {
    const idx = push(filters.amountMinorTo);
    clauses.push(`t.amount_minor <= ${idx}::bigint`);
  }
  if (filters.valueDateFrom) {
    const idx = push(filters.valueDateFrom);
    clauses.push(`t.value_date >= ${idx}::date`);
  }
  if (filters.valueDateTo) {
    const idx = push(filters.valueDateTo);
    clauses.push(`t.value_date <= ${idx}::date`);
  }
  if (filters.status) {
    const idx = push(filters.status);
    clauses.push(`t.status = ${idx}`);
  }
  if (filters.batchId) {
    const idx = push(filters.batchId);
    clauses.push(`t.batch_id = ${idx}::uuid`);
  }

  return { clauses, params };
}

interface TransactionRow {
  id: string;
  source_id: string;
  source_name: string;
  source_kind: 'gateway' | 'bank';
  kind: TransactionKind;
  direction: TransactionDirection;
  external_id: string | null;
  reference: string | null;
  reference_alt: string | null;
  settlement_id: string | null;
  amount_minor: string;
  currency: string;
  gross_minor: string | null;
  fee_minor: string | null;
  tax_minor: string | null;
  net_minor: string | null;
  occurred_at: Date | null;
  cursor_created_at: string | null;
  value_date: string;
  status: string | null;
  flags: string[] | null;
}

function mapTransactionRow(row: TransactionRow): TransactionListItem {
  return {
    id: row.id,
    source: {
      id: row.source_id,
      name: row.source_name,
      kind: row.source_kind,
    },
    kind: row.kind,
    direction: row.direction,
    externalId: row.external_id,
    reference: row.reference,
    referenceAlt: row.reference_alt,
    settlementId: row.settlement_id,
    amountMinor: row.amount_minor,
    currency: row.currency,
    gross: row.gross_minor,
    fee: row.fee_minor,
    tax: row.tax_minor,
    net: row.net_minor,
    occurredAt: row.occurred_at ? row.occurred_at.toISOString() : null,
    valueDate: row.value_date,
    status: row.status,
    flags: row.flags ?? [],
  };
}

export function decodeTransactionsCursor(raw: unknown): TimestampCursor | null {
  return decodeTimestampCursor(raw);
}

export async function listTransactions(
  client: PoolClient,
  orgId: string,
  options: TransactionFilterOptions & {
    limit: number;
    cursor?: TimestampCursor;
  },
): Promise<TransactionsListResponse> {
  const { clauses, params } = buildTransactionsWhereClause(orgId, options, 1);

  if (options.cursor) {
    params.push(options.cursor.createdAt);
    const tsIdx = params.length;
    params.push(options.cursor.id);
    const idIdx = params.length;
    clauses.push(`(t.occurred_at, t.id) < ($${tsIdx}::timestamptz, $${idIdx}::uuid)`);
  }

  params.push(options.limit + 1);
  const limitIdx = params.length;

  const res = await client.query<TransactionRow>(
    `SELECT
       t.id,
       t.source_id,
       ds.name AS source_name,
       ds.kind AS source_kind,
       t.kind,
       t.direction,
       t.external_id,
       t.reference,
       t.reference_alt,
       t.settlement_id,
       t.amount_minor::text AS amount_minor,
       t.currency,
       t.gross_minor::text AS gross_minor,
       t.fee_minor::text AS fee_minor,
       t.tax_minor::text AS tax_minor,
       t.net_minor::text AS net_minor,
       t.occurred_at,
       ${cursorTimestampSql('t.occurred_at')},
       to_char(t.value_date, 'YYYY-MM-DD') AS value_date,
       t.status,
       t.flags
     FROM transactions t
     JOIN data_sources ds ON ds.id = t.source_id AND ds.org_id = t.org_id
     WHERE ${clauses.join(' AND ')}
     ORDER BY t.occurred_at DESC NULLS LAST, t.id DESC
     LIMIT $${limitIdx}`,
    params,
  );

  const hasMore = res.rows.length > options.limit;
  const rows = hasMore ? res.rows.slice(0, options.limit) : res.rows;
  const last = rows[rows.length - 1];
  const nextCursor =
    hasMore && last && last.cursor_created_at
      ? encodeTimestampCursor(last.cursor_created_at, last.id)
      : null;

  return {
    items: rows.map(mapTransactionRow),
    nextCursor,
  };
}

export async function getTransactionDetail(
  client: PoolClient,
  orgId: string,
  transactionId: string,
): Promise<TransactionDetailResponse | null> {
  const res = await client.query<
    TransactionRow & {
      raw_payload: Record<string, unknown>;
      batch_id: string;
      batch_filename: string;
      row_number: string;
    }
  >(
    `SELECT
       t.id,
       t.source_id,
       ds.name AS source_name,
       ds.kind AS source_kind,
       t.kind,
       t.direction,
       t.external_id,
       t.reference,
       t.reference_alt,
       t.settlement_id,
       t.amount_minor::text AS amount_minor,
       t.currency,
       t.gross_minor::text AS gross_minor,
       t.fee_minor::text AS fee_minor,
       t.tax_minor::text AS tax_minor,
       t.net_minor::text AS net_minor,
       t.occurred_at,
       ${cursorTimestampSql('t.occurred_at')},
       to_char(t.value_date, 'YYYY-MM-DD') AS value_date,
       t.status,
       t.flags,
       rr.payload AS raw_payload,
       ib.id AS batch_id,
       ib.original_filename AS batch_filename,
       rr.row_number::text AS row_number
     FROM transactions t
     JOIN data_sources ds ON ds.id = t.source_id AND ds.org_id = t.org_id
     JOIN raw_records rr ON rr.id = t.raw_record_id AND rr.org_id = t.org_id
     JOIN import_batches ib ON ib.id = t.batch_id AND ib.org_id = t.org_id
     WHERE t.org_id = $1 AND t.id = $2
     LIMIT 1`,
    [orgId, transactionId],
  );

  const row = res.rows[0];
  if (!row) {
    return null;
  }

  const reconRes = await client.query<{
    run_id: string;
    group_id: string;
    outcome: MatchGroupOutcomeSchema;
    rule_id: string;
    stage: number;
  }>(
    `SELECT
       r.id AS run_id,
       mg.id AS group_id,
       mg.outcome,
       mg.rule_id,
       mg.stage
     FROM recon_runs r
     JOIN match_groups mg ON mg.run_id = r.id AND mg.org_id = r.org_id
     JOIN match_group_members m ON m.group_id = mg.id AND m.org_id = mg.org_id
     WHERE r.org_id = $1 AND r.status = 'succeeded' AND m.transaction_id = $2
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT 1`,
    [orgId, transactionId],
  );
  const recon = reconRes.rows[0] ?? null;

  const exRes = await client.query<{
    id: string;
    status: ExceptionStatus;
    severity: ExceptionSeverity;
  }>(
    `SELECT e.id, e.status, e.severity
     FROM exceptions e
     JOIN match_group_members m ON m.group_id = e.match_group_id AND m.org_id = e.org_id
     WHERE e.org_id = $1 AND m.transaction_id = $2 AND e.status <> 'resolved'
     ORDER BY e.created_at DESC, e.id DESC
     LIMIT 1`,
    [orgId, transactionId],
  );
  const openEx = exRes.rows[0] ?? null;

  return {
    transaction: mapTransactionRow(row),
    rawPayload: row.raw_payload,
    importBatch: {
      id: row.batch_id,
      filename: row.batch_filename,
      rowNumber: Number(row.row_number),
    },
    reconciliation: recon
      ? {
          runId: recon.run_id,
          groupId: recon.group_id,
          outcome: recon.outcome,
          rule: recon.rule_id,
          stage: recon.stage,
        }
      : null,
    openException: openEx
      ? {
          id: openEx.id,
          status: openEx.status,
          severity: openEx.severity,
        }
      : null,
  };
}

