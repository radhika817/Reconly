import {
  ENGINE_VERSION,
  runEngine,
  type EngineTransaction,
  type MatchGroup,
  type MatchGroupOutcome,
} from '@reconly/engine';
import {
  reconRunScopeSchema,
  ruleSetSchema,
  type ReconRunSummary,
} from '@reconly/shared';
import type { Pool } from 'pg';
import { withTenant } from '../../db/tenant.js';
import { NonRetryableError } from '../jobs/jobs.errors.js';
import type { JobHandlerContext } from '../jobs/jobs.registry.js';
import {
  findSucceededRunByFingerprint,
  loadTransactionsInScope,
  persistSucceededRunResults,
} from './recon.repo.js';

export interface ReconRunJobPayload {
  orgId: string;
  userId: string;
  runId: string;
}

function emptySummary(): ReconRunSummary {
  return {
    MATCHED: 0,
    FEE_OR_TAX_DIFFERENCE: 0,
    AMOUNT_MISMATCH: 0,
    AMBIGUOUS: 0,
    REQUIRES_REVIEW: 0,
    MISSING_IN_BANK: 0,
    MISSING_IN_GATEWAY: 0,
    PENDING_OR_DELAYED: 0,
    DUPLICATE: 0,
  };
}

function sanitizeFailureMessage(message: string): string {
  const singleLine = message.replace(/\s+/g, ' ').trim();
  return singleLine.slice(0, 300);
}

function isUniqueViolationOnFingerprint(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const pgErr = err as { code?: string; constraint?: string };
  return (
    pgErr.code === '23505' &&
    pgErr.constraint === 'uq_recon_runs_org_fingerprint_succeeded'
  );
}

async function markRunFailed(
  pool: Pool,
  jobCtx: JobHandlerContext,
  runId: string,
  code: string,
  message: string,
): Promise<void> {
  await withTenant(pool, jobCtx.ctx, async (client) => {
    await client.query(
      `UPDATE recon_runs
       SET status = 'failed',
           failure_code = $3,
           failure_message = $4,
           finished_at = now()
       WHERE org_id = $1 AND id = $2 AND status IN ('queued', 'running')`,
      [jobCtx.ctx.orgId, runId, code, sanitizeFailureMessage(message)],
    );
  });
}

export async function handleReconRunJob(
  deps: { pool: Pool },
  jobCtx: JobHandlerContext,
  payload: ReconRunJobPayload,
): Promise<Record<string, unknown>> {
  const { ctx } = jobCtx;
  if (payload.orgId !== ctx.orgId) {
    throw new NonRetryableError('tenant_mismatch', 'Payload orgId does not match tenant context');
  }

  const runState = await withTenant(deps.pool, ctx, async (client) => {
    const res = await client.query<{
      id: string;
      status: string;
      rule_set_id: string;
      rule_set_version: number;
      rule_set_config: unknown;
      rule_set_config_hash: string;
      engine_version: string;
      scope: unknown;
      as_of: string;
    }>(
      `SELECT
         r.id,
         r.status,
         r.rule_set_id,
         rs.version AS rule_set_version,
         rs.config AS rule_set_config,
         rs.config_hash AS rule_set_config_hash,
         r.engine_version,
         r.scope,
         to_char(r.as_of, 'YYYY-MM-DD') AS as_of
       FROM recon_runs r
       JOIN rule_sets rs ON rs.id = r.rule_set_id AND rs.org_id = r.org_id
       WHERE r.org_id = $1 AND r.id = $2
       FOR UPDATE OF r`,
      [ctx.orgId, payload.runId],
    );

    const row = res.rows[0];
    if (!row) {
      throw new NonRetryableError('recon_run_not_found', 'Reconciliation run not found');
    }
    if (row.status === 'succeeded') {
      return { action: 'noop' as const };
    }
    if (row.status === 'failed') {
      throw new NonRetryableError(
        'recon_state_invalid',
        'Reconciliation run has already failed; start a new run instead',
      );
    }

    await client.query(
      `UPDATE recon_runs
       SET status = 'running',
           started_at = COALESCE(started_at, now())
       WHERE org_id = $1 AND id = $2`,
      [ctx.orgId, payload.runId],
    );

    return {
      action: 'run' as const,
      ruleSetId: row.rule_set_id,
      ruleSetVersion: row.rule_set_version,
      ruleSetConfig: row.rule_set_config,
      ruleSetConfigHash: row.rule_set_config_hash,
      engineVersion: row.engine_version,
      scope: row.scope,
      asOf: row.as_of,
    };
  });

  if (runState.action === 'noop') {
    return { skipped: true, reason: 'already_succeeded' };
  }

  try {
    const validatedRuleSet = ruleSetSchema.parse(runState.ruleSetConfig);
    const validatedScope = reconRunScopeSchema.parse(runState.scope);

    await jobCtx.setProgress(0, 3);

    const { transactions, inputFingerprint } = await loadTransactionsInScope(
      deps.pool,
      ctx,
      validatedScope,
      {
        ruleSetConfigHash: runState.ruleSetConfigHash,
        engineVersion: ENGINE_VERSION,
        asOf: runState.asOf,
      },
    );

    await jobCtx.setProgress(1, 3);

    // Race check: if an identical run succeeded while this one was queued, fail cleanly.
    const existing = await withTenant(deps.pool, ctx, (client) =>
      findSucceededRunByFingerprint(client, ctx.orgId, inputFingerprint),
    );
    if (existing && existing.id !== payload.runId) {
      await markRunFailed(
        deps.pool,
        jobCtx,
        payload.runId,
        'duplicate_of_existing_run',
        'An identical reconciliation run has already succeeded',
      );
      return {
        skipped: true,
        reason: 'duplicate_of_existing_run',
        existingRunId: existing.id,
      };
    }

    // Partition by currency in deterministic sorted order.
    const byCurrency = new Map<string, EngineTransaction[]>();
    for (const tx of transactions) {
      const list = byCurrency.get(tx.currency);
      if (list) {
        list.push(tx);
      } else {
        byCurrency.set(tx.currency, [tx]);
      }
    }

    const txCurrencyById = new Map<string, string>();
    for (const tx of transactions) {
      txCurrencyById.set(tx.id, tx.currency);
    }

    const currencies = [...byCurrency.keys()].sort();
    const allGroups: Array<MatchGroup & { currency: string }> = [];
    const totalSummary = emptySummary();

    for (const currency of currencies) {
      const currencyTxs = byCurrency.get(currency)!;
      const result = runEngine(currencyTxs, validatedRuleSet, runState.asOf);
      for (const g of result.groups) {
        for (const m of g.members) {
          if (txCurrencyById.get(m.transactionId) !== currency) {
            await markRunFailed(
              deps.pool,
              jobCtx,
              payload.runId,
              'group_currency_mismatch',
              'Group member currency does not match partition currency',
            );
            throw new NonRetryableError(
              'group_currency_mismatch',
              'Group member currency does not match partition currency',
            );
          }
        }
        allGroups.push({ ...g, currency });
      }
      for (const key of Object.keys(result.summary) as MatchGroupOutcome[]) {
        totalSummary[key] = (totalSummary[key] ?? 0) + result.summary[key];
      }
    }

    await jobCtx.setProgress(2, 3);

    try {
      await withTenant(deps.pool, ctx, (client) =>
        persistSucceededRunResults(client, {
          ctx,
          runId: payload.runId,
          ruleSetId: runState.ruleSetId,
          ruleSetVersion: runState.ruleSetVersion,
          engineVersion: ENGINE_VERSION,
          asOf: runState.asOf,
          inputFingerprint,
          transactionCount: transactions.length,
          summary: totalSummary,
          groups: allGroups,
          inScopeTxIds: new Set(transactions.map((t) => t.id)),
          requestId: jobCtx.job.requestId,
        }),
      );
    } catch (persistErr) {
      if (isUniqueViolationOnFingerprint(persistErr)) {
        await markRunFailed(
          deps.pool,
          jobCtx,
          payload.runId,
          'duplicate_of_existing_run',
          'An identical reconciliation run has already succeeded',
        );
        return {
          skipped: true,
          reason: 'duplicate_of_existing_run',
        };
      }
      throw persistErr;
    }

    await jobCtx.setProgress(3, 3);

    return {
      runId: payload.runId,
      transactionCount: transactions.length,
      groupCount: allGroups.length,
      summary: totalSummary,
    };
  } catch (err) {
    if (err instanceof NonRetryableError) {
      await markRunFailed(deps.pool, jobCtx, payload.runId, err.code, err.message);
      throw err;
    }
    if (jobCtx.job.attempts >= 3) {
      await markRunFailed(
        deps.pool,
        jobCtx,
        payload.runId,
        'recon_execution_failed',
        err instanceof Error ? err.message : 'Reconciliation execution failed',
      );
    }
    throw err;
  }
}
