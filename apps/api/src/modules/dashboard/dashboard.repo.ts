import {
  MATCH_GROUP_OUTCOMES,
  type CurrencyMinorAmount,
  type DashboardSummaryResponse,
  type DashboardTrendsPoint,
  type DashboardTrendsResponse,
  type ExceptionStatus,
  type MatchGroupOutcomeSchema,
  type ReconRunStatus,
} from '@reconly/shared';
import type { PoolClient } from 'pg';
import { AppError } from '../../http/errors.js';

function sortCurrencyAmounts(map: Map<string, bigint>): CurrencyMinorAmount[] {
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, minor]) => ({ currency, minor: minor.toString() }));
}

function addCurrencyAmount(map: Map<string, bigint>, currency: string, delta: bigint): void {
  map.set(currency, (map.get(currency) ?? 0n) + delta);
}

/**
 * Dashboard summary query plan notes:
 * - Run selection uses (org_id, created_at DESC, id) index on recon_runs.
 * - Transaction gateway/bank counts use an index-only scan on idx_transactions_org_kind_occurred.
 * - Match-group currency aggregation joins match_groups (idx_match_groups_run_outcome) ->
 *   match_group_members (PK group_id, transaction_id) -> transactions (PK id) once per run.
 * - Exceptions aggregation scans only the org's exceptions rows via idx_exceptions_org_status_severity.
 */
export async function getDashboardSummary(
  client: PoolClient,
  orgId: string,
  runId?: string,
): Promise<DashboardSummaryResponse> {
  const runQuery = runId
    ? `SELECT r.id, to_char(r.as_of, 'YYYY-MM-DD') AS as_of, rs.version AS rule_set_version, r.finished_at, r.transaction_count
       FROM recon_runs r
       JOIN rule_sets rs ON rs.id = r.rule_set_id AND rs.org_id = r.org_id
       WHERE r.org_id = $1 AND r.id = $2 AND r.status = 'succeeded'
       LIMIT 1`
    : `SELECT r.id, to_char(r.as_of, 'YYYY-MM-DD') AS as_of, rs.version AS rule_set_version, r.finished_at, r.transaction_count
       FROM recon_runs r
       JOIN rule_sets rs ON rs.id = r.rule_set_id AND rs.org_id = r.org_id
       WHERE r.org_id = $1 AND r.status = 'succeeded'
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT 1`;

  const runRes = await client.query<{
    id: string;
    as_of: string;
    rule_set_version: number;
    finished_at: Date;
    transaction_count: string | null;
  }>(runQuery, runId ? [orgId, runId] : [orgId]);

  const runRow = runRes.rows[0] ?? null;
  if (runId && !runRow) {
    throw new AppError({
      status: 404,
      code: 'recon_run_not_found',
      title: 'Not Found',
      detail: 'Succeeded reconciliation run not found',
    });
  }

  const txCountsRes = await client.query<{
    gateway_count: number;
    bank_count: number;
  }>(
    `SELECT
       count(*) FILTER (WHERE kind IN ('payment', 'refund', 'chargeback', 'settlement'))::int AS gateway_count,
       count(*) FILTER (WHERE kind IN ('bank_credit', 'bank_debit'))::int AS bank_count
     FROM transactions
     WHERE org_id = $1`,
    [orgId],
  );
  const txCounts = txCountsRes.rows[0] ?? { gateway_count: 0, bank_count: 0 };

  const lastImportRes = await client.query<{
    id: string;
    original_filename: string;
    committed_at: Date;
  }>(
    `SELECT id, original_filename, committed_at
     FROM import_batches
     WHERE org_id = $1 AND status = 'committed' AND committed_at IS NOT NULL
     ORDER BY committed_at DESC, id DESC
     LIMIT 1`,
    [orgId],
  );
  const lastImportRow = lastImportRes.rows[0] ?? null;

  let totalGroups = 0;
  let matchedCount = 0;
  const matchedByCurrency = new Map<string, bigint>();
  const outcomeAcc = new Map<
    MatchGroupOutcomeSchema,
    {
      count: number;
      expected: Map<string, bigint>;
      observed: Map<string, bigint>;
      diff: Map<string, bigint>;
    }
  >();

  if (runRow) {
    const groupsRes = await client.query<{
      outcome: MatchGroupOutcomeSchema;
      currency: string;
      cnt: number;
      expected_sum: string;
      observed_sum: string;
      diff_sum: string;
    }>(
      `WITH group_currency AS (
         SELECT DISTINCT ON (m.group_id) m.group_id, t.currency
         FROM match_groups mg
         JOIN match_group_members m ON m.org_id = mg.org_id AND m.group_id = mg.id
         JOIN transactions t ON t.id = m.transaction_id AND t.org_id = m.org_id
         WHERE mg.org_id = $1 AND mg.run_id = $2
         ORDER BY m.group_id, m.transaction_id
       )
       SELECT
         mg.outcome,
         gc.currency,
         count(*)::int AS cnt,
         COALESCE(sum(mg.expected_minor), 0)::text AS expected_sum,
         COALESCE(sum(mg.observed_minor), 0)::text AS observed_sum,
         COALESCE(sum(mg.diff_minor), 0)::text AS diff_sum
       FROM match_groups mg
       JOIN group_currency gc ON gc.group_id = mg.id
       WHERE mg.org_id = $1 AND mg.run_id = $2
       GROUP BY mg.outcome, gc.currency`,
      [orgId, runRow.id],
    );

    for (const row of groupsRes.rows) {
      totalGroups += row.cnt;
      const exp = BigInt(row.expected_sum);
      const obs = BigInt(row.observed_sum);
      const diff = BigInt(row.diff_sum);

      if (row.outcome === 'MATCHED') {
        matchedCount += row.cnt;
        addCurrencyAmount(matchedByCurrency, row.currency, obs);
      }

      let entry = outcomeAcc.get(row.outcome);
      if (!entry) {
        entry = {
          count: 0,
          expected: new Map(),
          observed: new Map(),
          diff: new Map(),
        };
        outcomeAcc.set(row.outcome, entry);
      }
      entry.count += row.cnt;
      addCurrencyAmount(entry.expected, row.currency, exp);
      addCurrencyAmount(entry.observed, row.currency, obs);
      addCurrencyAmount(entry.diff, row.currency, diff);
    }
  }

  const byOutcome = [...outcomeAcc.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([outcome, entry]) => ({
      outcome,
      count: entry.count,
      expectedMinor: sortCurrencyAmounts(entry.expected),
      observedMinor: sortCurrencyAmounts(entry.observed),
      diffMinor: sortCurrencyAmounts(entry.diff),
    }));

  const exRes = await client.query<{
    status: ExceptionStatus;
    severity: 'low' | 'medium' | 'high';
    cnt: number;
  }>(
    `SELECT status, severity, count(*)::int AS cnt
     FROM exceptions
     WHERE org_id = $1
     GROUP BY status, severity`,
    [orgId],
  );

  let openTotal = 0;
  const bySeverity = { low: 0, medium: 0, high: 0 };
  const byStatus: Record<string, number> = {};

  for (const row of exRes.rows) {
    byStatus[row.status] = (byStatus[row.status] ?? 0) + row.cnt;
    if (row.status !== 'resolved') {
      openTotal += row.cnt;
      bySeverity[row.severity] += row.cnt;
    }
  }

  let resolvedLast7Days = 0;
  if (runRow) {
    const resolvedRes = await client.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt
       FROM exceptions
       WHERE org_id = $1
         AND status = 'resolved'
         AND resolved_at >= ($2::date - 7)
         AND resolved_at < ($2::date + 1)`,
      [orgId, runRow.as_of],
    );
    resolvedLast7Days = resolvedRes.rows[0]?.cnt ?? 0;
  }

  const recentImportsRes = await client.query<{
    id: string;
    original_filename: string;
    source_name: string;
    status: string;
    row_count: string | null;
    created_at: Date;
  }>(
    `SELECT ib.id, ib.original_filename, ds.name AS source_name, ib.status, ib.row_count::text, ib.created_at
     FROM import_batches ib
     JOIN data_sources ds ON ds.id = ib.source_id AND ds.org_id = ib.org_id
     WHERE ib.org_id = $1
     ORDER BY ib.created_at DESC, ib.id DESC
     LIMIT 5`,
    [orgId],
  );

  const recentRunsRes = await client.query<{
    id: string;
    as_of: string;
    status: ReconRunStatus;
    transaction_count: string | null;
    created_at: Date;
    finished_at: Date | null;
  }>(
    `SELECT id, to_char(as_of, 'YYYY-MM-DD') AS as_of, status, transaction_count::text, created_at, finished_at
     FROM recon_runs
     WHERE org_id = $1
     ORDER BY created_at DESC, id DESC
     LIMIT 5`,
    [orgId],
  );

  return {
    run: runRow
      ? {
          id: runRow.id,
          asOf: runRow.as_of,
          ruleSetVersion: runRow.rule_set_version,
          finishedAt: runRow.finished_at.toISOString(),
        }
      : null,
    imports: {
      gatewayTransactions: txCounts.gateway_count,
      bankTransactions: txCounts.bank_count,
      lastImport: lastImportRow
        ? {
            id: lastImportRow.id,
            filename: lastImportRow.original_filename,
            committedAt: lastImportRow.committed_at.toISOString(),
          }
        : null,
    },
    reconciliation: {
      transactions: runRow ? Number(runRow.transaction_count ?? 0) : 0,
      groups: totalGroups,
      matched: {
        count: matchedCount,
        amountMinor: sortCurrencyAmounts(matchedByCurrency),
      },
      byOutcome,
    },
    exceptions: {
      openTotal,
      bySeverity,
      byStatus,
      awaitingApproval: byStatus.pending_approval ?? 0,
      resolvedLast7Days,
    },
    recent: {
      imports: recentImportsRes.rows.map((r) => ({
        id: r.id,
        filename: r.original_filename,
        sourceName: r.source_name,
        status: r.status,
        rowCount: r.row_count !== null ? Number(r.row_count) : null,
        createdAt: r.created_at.toISOString(),
      })),
      runs: recentRunsRes.rows.map((r) => ({
        id: r.id,
        asOf: r.as_of,
        status: r.status,
        transactionCount: r.transaction_count !== null ? Number(r.transaction_count) : null,
        createdAt: r.created_at.toISOString(),
        finishedAt: r.finished_at ? r.finished_at.toISOString() : null,
      })),
    },
  };
}

export async function getDashboardTrends(
  client: PoolClient,
  orgId: string,
  options: {
    from?: string;
    to?: string;
    limit: number;
  },
): Promise<DashboardTrendsResponse> {
  const clauses: string[] = [`org_id = $1`, `status = 'succeeded'`];
  const params: unknown[] = [orgId];

  if (options.from) {
    params.push(options.from);
    clauses.push(`as_of >= $${params.length}::date`);
  }
  if (options.to) {
    params.push(options.to);
    clauses.push(`as_of <= $${params.length}::date`);
  }
  params.push(options.limit);
  const limitIdx = params.length;

  const res = await client.query<{
    id: string;
    as_of: string;
    transaction_count: string | null;
    summary: Record<string, unknown> | null;
  }>(
    `SELECT
       id,
       to_char(as_of, 'YYYY-MM-DD') AS as_of,
       transaction_count::text,
       summary
     FROM recon_runs
     WHERE ${clauses.join(' AND ')}
     ORDER BY as_of ASC, created_at ASC, id ASC
     LIMIT $${limitIdx}`,
    params,
  );

  const points: DashboardTrendsPoint[] = res.rows.map((row) => {
    const rawSummary = row.summary ?? {};
    const byOutcome: Record<string, number> = {};
    let matched = 0;
    let exceptionsOpened = 0;

    for (const outcome of MATCH_GROUP_OUTCOMES) {
      const val = typeof rawSummary[outcome] === 'number' ? (rawSummary[outcome] as number) : 0;
      if (val > 0 || outcome in rawSummary) {
        byOutcome[outcome] = val;
      }
      if (outcome === 'MATCHED') {
        matched = val;
      } else {
        exceptionsOpened += val;
      }
    }

    return {
      runId: row.id,
      asOf: row.as_of,
      transactions: row.transaction_count !== null ? Number(row.transaction_count) : 0,
      matched,
      exceptionsOpened,
      byOutcome,
    };
  });

  return { points };
}

