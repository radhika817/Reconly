import {
  activateRuleSetRequestSchema,
  createRuleSetRequestSchema,
  createRuleSetResponseSchema,
  ruleSetResponseSchema,
  ruleSetsListResponseSchema,
} from '@reconly/shared';
import { Router, type RequestHandler } from 'express';
import type { Pool } from 'pg';
import { withTenant } from '../../db/tenant.js';
import { AppError, type FieldError } from '../../http/errors.js';
import {
  hashRequestBody,
  validateIdempotencyKey,
  withIdempotency,
} from '../../http/middleware/idempotency.js';
import { requirePermission } from '../auth/auth.middleware.js';
import {
  activateRuleSet,
  createRuleSet,
  getActiveRuleSet,
  getRuleSetById,
  listRuleSets,
} from './rule-sets.repo.js';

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

export function createRuleSetsRouter(deps: {
  pool: Pool;
  csrfMiddleware: RequestHandler;
}): Router {
  const router = Router({ mergeParams: true });

  // GET /api/v1/orgs/:orgId/rule-sets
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

      let cursorVersion: number | undefined;
      if (req.query.cursor !== undefined) {
        const parsedCursor = Number(req.query.cursor);
        if (!Number.isInteger(parsedCursor) || parsedCursor < 1) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Invalid cursor',
            errors: [{ field: 'cursor', code: 'invalid_cursor', message: 'Invalid cursor' }],
          });
        }
        cursorVersion = parsedCursor;
      }

      const result = await withTenant(deps.pool, tenant, (client) =>
        listRuleSets(client, tenant.orgId, { limit: rawLimit, cursor: cursorVersion }),
      );
      res.status(200).json(ruleSetsListResponseSchema.parse(result));
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/orgs/:orgId/rule-sets/active (registered before /:id)
  router.get('/active', requirePermission('data.view'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const active = await withTenant(deps.pool, tenant, (client) =>
        getActiveRuleSet(client, tenant.orgId),
      );
      if (!active) {
        throw new AppError({
          status: 404,
          code: 'no_active_rule_set',
          title: 'Not Found',
          detail: 'Organization has no active rule set',
        });
      }
      res.status(200).json(ruleSetResponseSchema.parse(active));
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/orgs/:orgId/rule-sets/:id
  router.get('/:id', requirePermission('data.view'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const ruleSetId = String(req.params.id ?? '');
      if (!UUID_REGEX.test(ruleSetId)) {
        throw new AppError({
          status: 404,
          code: 'not_found',
          title: 'Not Found',
          detail: 'Rule set not found',
        });
      }
      const ruleSet = await withTenant(deps.pool, tenant, (client) =>
        getRuleSetById(client, tenant.orgId, ruleSetId),
      );
      if (!ruleSet) {
        throw new AppError({
          status: 404,
          code: 'not_found',
          title: 'Not Found',
          detail: 'Rule set not found',
        });
      }
      res.status(200).json(ruleSetResponseSchema.parse(ruleSet));
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/orgs/:orgId/rule-sets
  router.post(
    '/',
    deps.csrfMiddleware,
    requirePermission('rules.manage'),
    async (req, res, next) => {
      try {
        const tenant = req.tenant!;
        const parsed = createRuleSetRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Invalid rule set configuration',
            errors: zodIssuesToFieldErrors(parsed.error.issues),
          });
        }

        const rawKey = req.header('idempotency-key');
        if (rawKey !== undefined) {
          validateIdempotencyKey(rawKey);
        }

        const result = await withTenant(deps.pool, tenant, async (client) => {
          const execute = async () => {
            const created = await createRuleSet(
              client,
              tenant,
              req.requestId ?? 'unknown',
              parsed.data,
            );
            return {
              status: created.duplicate ? 200 : 201,
              body: createRuleSetResponseSchema.parse(created),
            };
          };

          if (rawKey === undefined) {
            return { replayed: false, ...(await execute()) };
          }
          return withIdempotency(
            client,
            tenant,
            {
              route: 'POST /api/v1/orgs/:orgId/rule-sets',
              key: rawKey,
              requestHash: hashRequestBody(req.body),
            },
            execute,
          );
        });

        if (result.replayed) {
          res.setHeader('Idempotent-Replayed', 'true');
        }
        res.status(result.status).json(result.body);
      } catch (err) {
        next(err);
      }
    },
  );

  // POST /api/v1/orgs/:orgId/rule-sets/:id/activate
  router.post(
    '/:id/activate',
    deps.csrfMiddleware,
    requirePermission('rules.manage'),
    async (req, res, next) => {
      try {
        const tenant = req.tenant!;
        const ruleSetId = String(req.params.id ?? '');
        if (!UUID_REGEX.test(ruleSetId)) {
          throw new AppError({
            status: 404,
            code: 'not_found',
            title: 'Not Found',
            detail: 'Rule set not found',
          });
        }

        const parsed = activateRuleSetRequestSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Invalid activation request',
            errors: zodIssuesToFieldErrors(parsed.error.issues),
          });
        }

        const rawKey = req.header('idempotency-key');
        if (rawKey !== undefined) {
          validateIdempotencyKey(rawKey);
        }

        const result = await withTenant(deps.pool, tenant, async (client) => {
          const execute = async () => {
            const activated = await activateRuleSet(
              client,
              tenant,
              req.requestId ?? 'unknown',
              ruleSetId,
              parsed.data,
            );
            if (!activated) {
              throw new AppError({
                status: 404,
                code: 'not_found',
                title: 'Not Found',
                detail: 'Rule set not found',
              });
            }
            return {
              status: 200,
              body: ruleSetResponseSchema.parse(activated),
            };
          };

          if (rawKey === undefined) {
            return { replayed: false, ...(await execute()) };
          }
          return withIdempotency(
            client,
            tenant,
            {
              route: `POST /api/v1/orgs/:orgId/rule-sets/${ruleSetId}/activate`,
              key: rawKey,
              requestHash: hashRequestBody(req.body ?? {}),
            },
            execute,
          );
        });

        if (result.replayed) {
          res.setHeader('Idempotent-Replayed', 'true');
        }
        res.status(result.status).json(result.body);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
