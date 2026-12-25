import {
  exceptionDetailResponseSchema,
  exceptionSeveritySchema,
  exceptionStatusSchema,
  exceptionsListResponseSchema,
  exceptionsSummaryResponseSchema,
  matchGroupOutcomeSchema,
} from '@reconly/shared';
import { Router } from 'express';
import type { Pool } from 'pg';
import { withTenant } from '../../db/tenant.js';
import { AppError } from '../../http/errors.js';
import { requirePermission } from '../auth/auth.middleware.js';
import {
  decodeExceptionsCursor,
  getExceptionDetail,
  getExceptionsSummary,
  listExceptions,
} from './exceptions.repo.js';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createExceptionsRouter(deps: { pool: Pool }): Router {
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
        if (!UUID_REGEX.test(val)) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Invalid assigneeId',
            errors: [{ field: 'assigneeId', code: 'invalid_uuid', message: 'Must be UUID' }],
          });
        }
        assigneeId = val;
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
        getExceptionDetail(client, tenant.orgId, exceptionId),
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

  return router;
}

