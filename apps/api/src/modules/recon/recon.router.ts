import { randomUUID } from 'node:crypto';
import { ENGINE_VERSION } from '@reconly/engine';
import {
  createReconRunRequestSchema,
  createReconRunResponseSchema,
  matchGroupOutcomeSchema,
  matchGroupsListResponseSchema,
  reconRunResponseSchema,
  reconRunStatusSchema,
  reconRunsListResponseSchema,
  type ReconRunScope,
} from '@reconly/shared';
import { Router, type RequestHandler } from 'express';
import type { Pool } from 'pg';
import type { PgBoss } from 'pg-boss';
import { withTenant } from '../../db/tenant.js';
import { AppError, type FieldError } from '../../http/errors.js';
import {
  hashRequestBody,
  validateIdempotencyKey,
  withIdempotency,
} from '../../http/middleware/idempotency.js';
import { writeAuditEvent } from '../audit/audit.repo.js';
import { requirePermission } from '../auth/auth.middleware.js';
import { createJobRegistry } from '../jobs/jobs.registry.js';
import { enqueueJob } from '../jobs/jobs.service.js';
import {
  computeScopeInputFingerprint,
  createQueuedReconRun,
  decodeReconRunsCursor,
  findSucceededRunByFingerprint,
  getReconRunById,
  listMatchGroups,
  listReconRuns,
  resolveRuleSetForRun,
  validateSourcesInOrg,
} from './recon.repo.js';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function zodIssuesToFieldErrors(
  issues: Array<{ path: (string | number)[]; code: string; message: string }>,
): FieldError[] {
  return issues.map((issue) => ({
    field: issue.path.length > 0 ? issue.path.join('.') : 'body',
    code: issue.code,
    message: issue.message,
  }));
}

export function createReconRunsRouter(deps: {
  pool: Pool;
  boss?: PgBoss;
  csrfMiddleware: RequestHandler;
}): Router {
  const router = Router({ mergeParams: true });
  const registry = createJobRegistry({
    includeSystemTestJobs: false,
    pool: deps.pool,
  });

  // POST /api/v1/orgs/:orgId/recon-runs
  router.post(
    '/',
    requirePermission('recon.run'),
    deps.csrfMiddleware,
    async (req, res, next) => {
      try {
        const tenant = req.tenant!;
        const rawKey = req.header('idempotency-key')?.trim();
        if (rawKey !== undefined) {
          validateIdempotencyKey(rawKey);
        }

        const parsedBody = createReconRunRequestSchema.safeParse(req.body);
        if (!parsedBody.success) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Request body failed validation',
            errors: zodIssuesToFieldErrors(parsedBody.error.issues),
          });
        }

        const input = parsedBody.data;
        const normalizedScope: ReconRunScope = {
          dateFrom: input.dateFrom ?? null,
          dateTo: input.dateTo ?? null,
          gatewaySourceIds: input.gatewaySourceIds
            ? [...new Set(input.gatewaySourceIds)].sort()
            : null,
          bankSourceIds: input.bankSourceIds
            ? [...new Set(input.bankSourceIds)].sort()
            : null,
        };

        const bodyHash = hashRequestBody({
          asOf: input.asOf,
          scope: normalizedScope,
          ruleSetId: input.ruleSetId ?? null,
        });

        const executeWithClient = async (client: import('pg').PoolClient) => {
          const ruleSet = await resolveRuleSetForRun(
            client,
            tenant.orgId,
            input.ruleSetId,
          );
          if (!ruleSet) {
            throw new AppError({
              status: 404,
              code: input.ruleSetId ? 'rule_set_not_found' : 'no_active_rule_set',
              title: 'Not Found',
              detail: input.ruleSetId
                ? 'Rule set not found'
                : 'No active rule set configured for this organization',
            });
          }

          const sourcesCheck = await validateSourcesInOrg(
            client,
            tenant.orgId,
            normalizedScope.gatewaySourceIds,
            normalizedScope.bankSourceIds,
          );
          if (!sourcesCheck.ok) {
            throw new AppError({
              status: 422,
              code: 'validation_failed',
              title: 'Validation Failed',
              detail: sourcesCheck.message,
              errors: [
                {
                  field: sourcesCheck.field,
                  code: 'invalid_source',
                  message: sourcesCheck.message,
                },
              ],
            });
          }

          const inputFingerprint = await computeScopeInputFingerprint(
            client,
            tenant.orgId,
            normalizedScope,
            {
              ruleSetConfigHash: ruleSet.configHash,
              engineVersion: ENGINE_VERSION,
              asOf: input.asOf,
            },
          );

          const existing = await findSucceededRunByFingerprint(
            client,
            tenant.orgId,
            inputFingerprint,
          );
          if (existing) {
            return {
              status: 200,
              body: createReconRunResponseSchema.parse({
                run: existing,
                jobId: null,
                reused: true,
              }),
            };
          }

          if (!deps.boss) {
            throw new AppError({
              status: 503,
              code: 'job_queue_unavailable',
              title: 'Service Unavailable',
              detail: 'Background job queue is not configured',
            });
          }

          const runId = randomUUID();
          const job = await enqueueJob(client, tenant, {
            type: 'recon.run',
            payload: {
              orgId: tenant.orgId,
              userId: tenant.userId,
              runId,
            },
            requestId: req.requestId,
            boss: deps.boss,
            registry,
            progressTotal: 3,
            actorId: tenant.userId,
          });

          const run = await createQueuedReconRun(client, {
            id: runId,
            orgId: tenant.orgId,
            ruleSetId: ruleSet.id,
            engineVersion: ENGINE_VERSION,
            scope: normalizedScope,
            asOf: input.asOf,
            inputFingerprint,
            jobId: job.id,
            createdBy: tenant.userId,
          });

          await writeAuditEvent(client, tenant, {
            action: 'recon_run.queued',
            entityType: 'recon_run',
            entityId: run.id,
            requestId: req.requestId,
            after: {
              runId: run.id,
              ruleSetId: ruleSet.id,
              ruleSetVersion: ruleSet.version,
              engineVersion: ENGINE_VERSION,
              asOf: input.asOf,
              scope: normalizedScope,
              jobId: job.id,
            },
          });

          return {
            status: 202,
            body: createReconRunResponseSchema.parse({
              run,
              jobId: job.id,
              reused: false,
            }),
          };
        };

        const out = await withTenant(deps.pool, tenant, async (client) => {
          if (rawKey) {
            return withIdempotency(
              client,
              tenant,
              {
                route: 'POST /orgs/:orgId/recon-runs',
                key: rawKey,
                requestHash: bodyHash,
              },
              () => executeWithClient(client),
            );
          }
          return executeWithClient(client);
        });
        res.status(out.status).json(out.body);
      } catch (err) {
        next(err);
      }
    },
  );

  // GET /api/v1/orgs/:orgId/recon-runs
  router.get('/', requirePermission('data.view'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const rawLimit = req.query.limit ? Number(req.query.limit) : 50;
      if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) {
        throw new AppError({
          status: 422,
          code: 'validation_failed',
          title: 'Validation Failed',
          detail: 'limit must be an integer between 1 and 200',
          errors: [{ field: 'limit', code: 'invalid_range', message: 'Must be 1..200' }],
        });
      }

      let statusFilter: ReturnType<typeof reconRunStatusSchema.parse> | undefined;
      if (req.query.status !== undefined) {
        const parsedStatus = reconRunStatusSchema.safeParse(req.query.status);
        if (!parsedStatus.success) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Invalid status filter',
            errors: [{ field: 'status', code: 'invalid_enum', message: 'Invalid status' }],
          });
        }
        statusFilter = parsedStatus.data;
      }

      let cursor: NonNullable<ReturnType<typeof decodeReconRunsCursor>> | undefined;
      if (req.query.cursor !== undefined) {
        const decoded = decodeReconRunsCursor(String(req.query.cursor));
        if (!decoded) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Invalid cursor',
            errors: [{ field: 'cursor', code: 'invalid_cursor', message: 'Invalid cursor' }],
          });
        }
        cursor = decoded;
      }

      const result = await withTenant(deps.pool, tenant, (client) =>
        listReconRuns(client, tenant.orgId, {
          limit: rawLimit,
          cursor,
          status: statusFilter,
        }),
      );
      res.status(200).json(reconRunsListResponseSchema.parse(result));
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/orgs/:orgId/recon-runs/:id
  router.get('/:id', requirePermission('data.view'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const runId = String(req.params.id ?? '');
      if (!UUID_REGEX.test(runId)) {
        throw new AppError({
          status: 404,
          code: 'recon_run_not_found',
          title: 'Not Found',
          detail: 'Reconciliation run not found',
        });
      }

      const run = await withTenant(deps.pool, tenant, (client) =>
        getReconRunById(client, tenant.orgId, runId),
      );
      if (!run) {
        throw new AppError({
          status: 404,
          code: 'recon_run_not_found',
          title: 'Not Found',
          detail: 'Reconciliation run not found',
        });
      }

      res.status(200).json(reconRunResponseSchema.parse(run));
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/orgs/:orgId/recon-runs/:id/groups
  router.get('/:id/groups', requirePermission('data.view'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const runId = String(req.params.id ?? '');
      if (!UUID_REGEX.test(runId)) {
        throw new AppError({
          status: 404,
          code: 'recon_run_not_found',
          title: 'Not Found',
          detail: 'Reconciliation run not found',
        });
      }

      const rawLimit = req.query.limit ? Number(req.query.limit) : 50;
      if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) {
        throw new AppError({
          status: 422,
          code: 'validation_failed',
          title: 'Validation Failed',
          detail: 'limit must be an integer between 1 and 200',
          errors: [{ field: 'limit', code: 'invalid_range', message: 'Must be 1..200' }],
        });
      }

      let cursorGroupIndex: number | undefined;
      if (req.query.cursor !== undefined) {
        const parsedCursor = Number(req.query.cursor);
        if (!Number.isInteger(parsedCursor) || parsedCursor < 0) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Invalid cursor',
            errors: [{ field: 'cursor', code: 'invalid_cursor', message: 'Invalid cursor' }],
          });
        }
        cursorGroupIndex = parsedCursor;
      }

      let outcomeFilter: ReturnType<typeof matchGroupOutcomeSchema.parse> | undefined;
      if (req.query.outcome !== undefined) {
        const parsedOutcome = matchGroupOutcomeSchema.safeParse(req.query.outcome);
        if (!parsedOutcome.success) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Invalid outcome filter',
            errors: [{ field: 'outcome', code: 'invalid_enum', message: 'Invalid outcome' }],
          });
        }
        outcomeFilter = parsedOutcome.data;
      }

      let stageFilter: number | undefined;
      if (req.query.stage !== undefined) {
        const parsedStage = Number(req.query.stage);
        if (!Number.isInteger(parsedStage) || parsedStage < 1 || parsedStage > 5) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'stage must be an integer between 1 and 5',
            errors: [{ field: 'stage', code: 'invalid_range', message: 'Must be 1..5' }],
          });
        }
        stageFilter = parsedStage;
      }

      const result = await withTenant(deps.pool, tenant, async (client) => {
        const run = await getReconRunById(client, tenant.orgId, runId);
        if (!run) {
          throw new AppError({
            status: 404,
            code: 'recon_run_not_found',
            title: 'Not Found',
            detail: 'Reconciliation run not found',
          });
        }
        return listMatchGroups(client, tenant.orgId, runId, {
          limit: rawLimit,
          cursorGroupIndex,
          outcome: outcomeFilter,
          stage: stageFilter,
        });
      });

      res.status(200).json(matchGroupsListResponseSchema.parse(result));
    } catch (err) {
      next(err);
    }
  });

  return router;
}
