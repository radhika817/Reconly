import {
  createSourceRequestSchema,
  dataSourceSchema,
  sourcesListResponseSchema,
} from '@reconly/shared';
import { Router, type RequestHandler } from 'express';
import type { Pool } from 'pg';
import { withTenant } from '../../db/tenant.js';
import { AppError } from '../../http/errors.js';
import { writeAuditEvent } from '../audit/audit.repo.js';
import { requirePermission } from '../auth/auth.middleware.js';
import { sourcesRepo } from './sources.repo.js';

export function createSourcesRouter(deps: {
  pool: Pool;
  csrfMiddleware: RequestHandler;
}): Router {
  const router = Router();

  router.get('/', requirePermission('data.view'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const items = await sourcesRepo.list(deps.pool, tenant);
      res.status(200).json(sourcesListResponseSchema.parse({ items }));
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/',
    deps.csrfMiddleware,
    requirePermission('mappings.edit'),
    async (req, res, next) => {
      try {
        const tenant = req.tenant!;
        const parsed = createSourceRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Request validation failed',
            errors: parsed.error.issues.map((issue) => ({
              field: issue.path.join('.') || 'body',
              message: issue.message,
            })),
          });
        }

        const created = await withTenant(deps.pool, tenant, async (client) => {
          const source = await sourcesRepo.create(client, tenant, parsed.data);
          await writeAuditEvent(client, tenant, {
            action: 'source.created',
            entityType: 'data_source',
            entityId: source.id,
            after: { kind: source.kind, name: source.name },
            requestId: req.requestId,
          });
          return source;
        });

        res.status(201).json(dataSourceSchema.parse(created));
      } catch (err) {
        const pgErr = err as { code?: string };
        if (pgErr?.code === '23505') {
          next(
            new AppError({
              status: 409,
              code: 'source_name_taken',
              title: 'Conflict',
              detail: 'A data source with this name already exists in this organization',
            }),
          );
          return;
        }
        next(err);
      }
    },
  );

  return router;
}

