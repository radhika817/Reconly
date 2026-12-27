import { createHash } from 'node:crypto';
import {
  addExceptionNoteRequestSchema,
  approveDecisionRequestSchema,
  assignExceptionRequestSchema,
  exceptionDetailResponseSchema,
  exceptionSeveritySchema,
  exceptionStatusSchema,
  exceptionsListResponseSchema,
  exceptionsSummaryResponseSchema,
  matchGroupOutcomeSchema,
  proposeDecisionRequestSchema,
  rejectDecisionRequestSchema,
  reopenExceptionRequestSchema,
} from '@reconly/shared';
import { Router, type Request, type RequestHandler } from 'express';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenant } from '../../db/tenant.js';
import { AppError } from '../../http/errors.js';
import {
  ConcurrentIdempotencyConflictError,
  resolveConcurrentIdempotencyReplay,
  validateIdempotencyKey,
  withIdempotency,
} from '../../http/middleware/idempotency.js';
import { requirePermission } from '../auth/auth.middleware.js';
import {
  addExceptionNote,
  approveExceptionDecision,
  assignException,
  proposeExceptionDecision,
  rejectExceptionDecision,
  reopenException,
  startException,
} from './exception-workflow.repo.js';
import {
  decodeExceptionsCursor,
  getExceptionDetail,
  getExceptionsSummary,
  listExceptions,
} from './exceptions.repo.js';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseIfMatchVersion(req: Request): number {
  const rawIfMatch = req.header('if-match');
  if (rawIfMatch === undefined || rawIfMatch.trim().length === 0) {
    throw new AppError({
      status: 428,
      code: 'precondition_required',
      title: 'Precondition Required',
      detail: 'If-Match header with exception version is required',
    });
  }

  const cleaned = rawIfMatch.trim().replace(/^W\//i, '').replace(/^"(.*)"$/, '$1');
  if (!/^[1-9]\d*$/.test(cleaned)) {
    throw new AppError({
      status: 422,
      code: 'validation_failed',
      title: 'Validation Failed',
      detail: 'If-Match header must be a positive integer exception version',
      errors: [{ field: 'If-Match', code: 'invalid_version', message: 'Must be positive integer' }],
    });
  }

  return Number.parseInt(cleaned, 10);
}

function zodIssuesToFieldErrors(issues: z.ZodIssue[]) {
  return issues.map((issue) => ({
    field: issue.path.join('.') || 'body',
    code: issue.code,
    message: issue.message,
  }));
}

export function createExceptionsRouter(deps: {
  pool: Pool;
  csrfMiddleware: RequestHandler;
}): Router {
  const router = Router({ mergeParams: true });

  // GET /api/v1/orgs/:orgId/exceptions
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

      let cursor: NonNullable<ReturnType<typeof decodeExceptionsCursor>> | undefined;
      if (req.query.cursor !== undefined) {
        const decoded = decodeExceptionsCursor(String(req.query.cursor));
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

      let status: ReturnType<typeof exceptionStatusSchema.parse> | undefined;
      if (req.query.status !== undefined) {
        const p = exceptionStatusSchema.safeParse(req.query.status);
        if (!p.success) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Invalid status filter',
            errors: [{ field: 'status', code: 'invalid_enum', message: 'Invalid status' }],
          });
        }
        status = p.data;
      }

      let outcome: ReturnType<typeof matchGroupOutcomeSchema.parse> | undefined;
      if (req.query.outcome !== undefined) {
        const p = matchGroupOutcomeSchema.safeParse(req.query.outcome);
        if (!p.success) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Invalid outcome filter',
            errors: [{ field: 'outcome', code: 'invalid_enum', message: 'Invalid outcome' }],
          });
        }
        outcome = p.data;
      }

      let severity: ReturnType<typeof exceptionSeveritySchema.parse> | undefined;
      if (req.query.severity !== undefined) {
        const p = exceptionSeveritySchema.safeParse(req.query.severity);
        if (!p.success) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Invalid severity filter',
            errors: [{ field: 'severity', code: 'invalid_enum', message: 'Invalid severity' }],
          });
        }
        severity = p.data;
      }

      let assigneeId: string | undefined;
      if (req.query.assigneeId !== undefined) {
        const val = String(req.query.assigneeId);
        if (val === 'me') {
          assigneeId = tenant.userId;
        } else if (UUID_REGEX.test(val)) {
          assigneeId = val;
        } else {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Invalid assigneeId',
            errors: [{ field: 'assigneeId', code: 'invalid_uuid', message: 'Must be UUID or "me"' }],
          });
        }
      }

      let pending: 'approval' | undefined;
      if (req.query.pending !== undefined) {
        const val = String(req.query.pending);
        if (val !== 'approval') {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Invalid pending filter',
            errors: [{ field: 'pending', code: 'invalid_enum', message: 'Must be "approval"' }],
          });
        }
        pending = 'approval';
      }

      let runId: string | undefined;
      if (req.query.runId !== undefined) {
        const val = String(req.query.runId);
        if (!UUID_REGEX.test(val)) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Invalid runId',
            errors: [{ field: 'runId', code: 'invalid_uuid', message: 'Must be UUID' }],
          });
        }
        runId = val;
      }

      const result = await withTenant(deps.pool, tenant, (client) =>
        listExceptions(client, tenant.orgId, {
          limit: rawLimit,
          cursor,
          status,
          outcome,
          severity,
          assigneeId,
          runId,
          pending,
        }),
      );
      res.status(200).json(exceptionsListResponseSchema.parse(result));
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/orgs/:orgId/exceptions/summary (registered before /:id)
  router.get('/summary', requirePermission('data.view'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const summary = await withTenant(deps.pool, tenant, (client) =>
        getExceptionsSummary(client, tenant.orgId),
      );
      res.status(200).json(exceptionsSummaryResponseSchema.parse(summary));
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/orgs/:orgId/exceptions/:id
  router.get('/:id', requirePermission('data.view'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const exceptionId = String(req.params.id ?? '');
      if (!UUID_REGEX.test(exceptionId)) {
        throw new AppError({
          status: 404,
          code: 'exception_not_found',
          title: 'Not Found',
          detail: 'Exception not found',
        });
      }

      const detail = await withTenant(deps.pool, tenant, (client) =>
        getExceptionDetail(client, tenant.orgId, exceptionId, {
          userId: tenant.userId,
          role: tenant.role,
        }),
      );
      if (!detail) {
        throw new AppError({
          status: 404,
          code: 'exception_not_found',
          title: 'Not Found',
          detail: 'Exception not found',
        });
      }

      res.status(200).json(exceptionDetailResponseSchema.parse(detail));
    } catch (err) {
      next(err);
    }
  });

  function registerWorkflowPost<TBody>(options: {
    path: string;
    routeName: string;
    permission: 'exceptions.work' | 'exceptions.decide';
    schema: z.ZodType<TBody>;
    handler: (
      client: PoolClient,
      ctx: {
        orgId: string;
        userId: string;
        exceptionId: string;
        expectedVersion: number;
        body: TBody;
        requestId: string;
      },
    ) => Promise<void>;
  }) {
    router.post(
      options.path,
      requirePermission(options.permission),
      deps.csrfMiddleware,
      async (req, res, next) => {
        try {
          const tenant = req.tenant!;
          const exceptionId = String(req.params.id ?? '');
          if (!UUID_REGEX.test(exceptionId)) {
            throw new AppError({
              status: 404,
              code: 'exception_not_found',
              title: 'Not Found',
              detail: 'Exception not found',
            });
          }

          const expectedVersion = parseIfMatchVersion(req);

          const rawIdempotencyKey = req.header('idempotency-key')?.trim();
          if (rawIdempotencyKey !== undefined) {
            validateIdempotencyKey(rawIdempotencyKey);
          }

          const parsedBody = options.schema.safeParse(req.body ?? {});
          if (!parsedBody.success) {
            throw new AppError({
              status: 422,
              code: 'validation_failed',
              title: 'Validation Failed',
              detail: 'Request body failed validation',
              errors: zodIssuesToFieldErrors(parsedBody.error.issues),
            });
          }

          const requestHash = createHash('sha256')
            .update(
              JSON.stringify({
                exceptionId,
                expectedVersion,
                body: parsedBody.data,
              }),
              'utf8',
            )
            .digest('hex');

          const runAction = () =>
            withTenant(deps.pool, tenant, async (client) => {
              const execute = async () => {
                await options.handler(client, {
                  orgId: tenant.orgId,
                  userId: tenant.userId,
                  exceptionId,
                  expectedVersion,
                  body: parsedBody.data,
                  requestId: req.requestId,
                });

                const detail = await getExceptionDetail(client, tenant.orgId, exceptionId, {
                  userId: tenant.userId,
                  role: tenant.role,
                });
                if (!detail) {
                  throw new AppError({
                    status: 404,
                    code: 'exception_not_found',
                    title: 'Not Found',
                    detail: 'Exception not found',
                  });
                }

                return {
                  status: 200,
                  body: exceptionDetailResponseSchema.parse(detail),
                };
              };

              if (rawIdempotencyKey !== undefined) {
                return withIdempotency(
                  client,
                  tenant,
                  {
                    route: options.routeName,
                    key: rawIdempotencyKey,
                    requestHash,
                  },
                  execute,
                );
              }

              const result = await execute();
              return { ...result, replayed: false };
            });

          let outcome: Awaited<ReturnType<typeof runAction>>;
          try {
            outcome = await runAction();
          } catch (err) {
            if (err instanceof ConcurrentIdempotencyConflictError) {
              const replay = await resolveConcurrentIdempotencyReplay(deps.pool, tenant, err);
              if (replay) {
                res.setHeader('Idempotent-Replayed', 'true');
                res.status(replay.status).json(replay.body);
                return;
              }
            }
            throw err;
          }

          if (outcome.replayed) {
            res.setHeader('Idempotent-Replayed', 'true');
          }
          res.status(outcome.status).json(outcome.body);
        } catch (err) {
          next(err);
        }
      },
    );
  }

  registerWorkflowPost({
    path: '/:id/assign',
    routeName: 'POST /api/v1/orgs/:orgId/exceptions/:id/assign',
    permission: 'exceptions.work',
    schema: assignExceptionRequestSchema,
    handler: (client, ctx) =>
      assignException(client, {
        orgId: ctx.orgId,
        exceptionId: ctx.exceptionId,
        actorId: ctx.userId,
        expectedVersion: ctx.expectedVersion,
        assigneeId: ctx.body.assigneeId,
        requestId: ctx.requestId,
      }),
  });

  registerWorkflowPost({
    path: '/:id/start',
    routeName: 'POST /api/v1/orgs/:orgId/exceptions/:id/start',
    permission: 'exceptions.work',
    schema: z.object({}).strict(),
    handler: (client, ctx) =>
      startException(client, {
        orgId: ctx.orgId,
        exceptionId: ctx.exceptionId,
        actorId: ctx.userId,
        expectedVersion: ctx.expectedVersion,
        requestId: ctx.requestId,
      }),
  });

  registerWorkflowPost({
    path: '/:id/notes',
    routeName: 'POST /api/v1/orgs/:orgId/exceptions/:id/notes',
    permission: 'exceptions.work',
    schema: addExceptionNoteRequestSchema,
    handler: (client, ctx) =>
      addExceptionNote(client, {
        orgId: ctx.orgId,
        exceptionId: ctx.exceptionId,
        actorId: ctx.userId,
        expectedVersion: ctx.expectedVersion,
        note: ctx.body.note,
        requestId: ctx.requestId,
      }),
  });

  registerWorkflowPost({
    path: '/:id/propose',
    routeName: 'POST /api/v1/orgs/:orgId/exceptions/:id/propose',
    permission: 'exceptions.work',
    schema: proposeDecisionRequestSchema,
    handler: (client, ctx) =>
      proposeExceptionDecision(client, {
        orgId: ctx.orgId,
        exceptionId: ctx.exceptionId,
        actorId: ctx.userId,
        expectedVersion: ctx.expectedVersion,
        action: ctx.body.action,
        reasonCode: ctx.body.reasonCode,
        note: ctx.body.note,
        requestId: ctx.requestId,
      }),
  });

  registerWorkflowPost({
    path: '/:id/approve',
    routeName: 'POST /api/v1/orgs/:orgId/exceptions/:id/approve',
    permission: 'exceptions.decide',
    schema: approveDecisionRequestSchema,
    handler: (client, ctx) =>
      approveExceptionDecision(client, {
        orgId: ctx.orgId,
        exceptionId: ctx.exceptionId,
        actorId: ctx.userId,
        expectedVersion: ctx.expectedVersion,
        note: ctx.body.note,
        requestId: ctx.requestId,
      }),
  });

  registerWorkflowPost({
    path: '/:id/reject',
    routeName: 'POST /api/v1/orgs/:orgId/exceptions/:id/reject',
    permission: 'exceptions.decide',
    schema: rejectDecisionRequestSchema,
    handler: (client, ctx) =>
      rejectExceptionDecision(client, {
        orgId: ctx.orgId,
        exceptionId: ctx.exceptionId,
        actorId: ctx.userId,
        expectedVersion: ctx.expectedVersion,
        reason: ctx.body.reason,
        requestId: ctx.requestId,
      }),
  });

  registerWorkflowPost({
    path: '/:id/reopen',
    routeName: 'POST /api/v1/orgs/:orgId/exceptions/:id/reopen',
    permission: 'exceptions.work',
    schema: reopenExceptionRequestSchema,
    handler: (client, ctx) =>
      reopenException(client, {
        orgId: ctx.orgId,
        exceptionId: ctx.exceptionId,
        actorId: ctx.userId,
        expectedVersion: ctx.expectedVersion,
        reason: ctx.body.reason,
        requestId: ctx.requestId,
      }),
  });

  return router;
}
