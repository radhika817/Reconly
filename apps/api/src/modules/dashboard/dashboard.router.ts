import {
  dashboardSummaryResponseSchema,
  dashboardTrendsResponseSchema,
  isoDateSchema,
} from '@reconly/shared';
import { Router } from 'express';
import type { Pool } from 'pg';
import { withTenant } from '../../db/tenant.js';
import { AppError } from '../../http/errors.js';
import { requirePermission } from '../auth/auth.middleware.js';
import { getDashboardSummary, getDashboardTrends } from './dashboard.repo.js';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createDashboardRouter(deps: { pool: Pool }): Router {
  const router = Router({ mergeParams: true });

  // GET /api/v1/orgs/:orgId/dashboard/summary?runId=
  router.get('/summary', requirePermission('data.view'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      let runId: string | undefined;
      if (req.query.runId !== undefined && String(req.query.runId).trim() !== '') {
        const val = String(req.query.runId).trim();
        if (!UUID_REGEX.test(val)) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Invalid runId',
            errors: [{ field: 'runId', code: 'invalid_uuid', message: 'Must be a valid UUID' }],
          });
        }
        runId = val;
      }

      const summary = await withTenant(deps.pool, tenant, (client) =>
        getDashboardSummary(client, tenant.orgId, runId),
      );
      res.status(200).json(dashboardSummaryResponseSchema.parse(summary));
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/orgs/:orgId/dashboard/trends?from=&to=&limit=
  router.get('/trends', requirePermission('data.view'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 30;
      if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) {
        throw new AppError({
          status: 422,
          code: 'validation_failed',
          title: 'Validation Failed',
          detail: 'limit must be an integer between 1 and 100',
          errors: [{ field: 'limit', code: 'invalid_range', message: 'Must be 1..100' }],
        });
      }

      let from: string | undefined;
      if (req.query.from !== undefined && String(req.query.from).trim() !== '') {
        const parsed = isoDateSchema.safeParse(String(req.query.from).trim());
        if (!parsed.success) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'from must be a valid YYYY-MM-DD date',
            errors: [{ field: 'from', code: 'invalid_date', message: 'Expected YYYY-MM-DD' }],
          });
        }
        from = parsed.data;
      }

      let to: string | undefined;
      if (req.query.to !== undefined && String(req.query.to).trim() !== '') {
        const parsed = isoDateSchema.safeParse(String(req.query.to).trim());
        if (!parsed.success) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'to must be a valid YYYY-MM-DD date',
            errors: [{ field: 'to', code: 'invalid_date', message: 'Expected YYYY-MM-DD' }],
          });
        }
        to = parsed.data;
      }

      if (from && to && from > to) {
        throw new AppError({
          status: 422,
          code: 'validation_failed',
          title: 'Validation Failed',
          detail: 'from must not be after to',
          errors: [{ field: 'from', code: 'invalid_range', message: 'from must not be after to' }],
        });
      }

      const trends = await withTenant(deps.pool, tenant, (client) =>
        getDashboardTrends(client, tenant.orgId, { from, to, limit: rawLimit }),
      );
      res.status(200).json(dashboardTrendsResponseSchema.parse(trends));
    } catch (err) {
      next(err);
    }
  });

  return router;
}

