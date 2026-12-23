import {
  createSourceRequestSchema,
  dataSourceSchema,
  mappingProfileSummaryItemSchema,
  mappingProfileVersionSchema,
  sourcesListResponseSchema,
} from '@reconly/shared';
import { Router, type RequestHandler } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenant } from '../../db/tenant.js';
import { AppError } from '../../http/errors.js';
import { writeAuditEvent } from '../audit/audit.repo.js';
import { requirePermission } from '../auth/auth.middleware.js';
import { mappingRepo } from '../imports/mapping/mapping.repo.js';
import { sourcesRepo } from './sources.repo.js';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FINGERPRINT_REGEX = /^[0-9a-f]{64}$/;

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

  router.get(
    '/:sourceId/mapping-profiles',
    requirePermission('data.view'),
    async (req, res, next) => {
      try {
        const tenant = req.tenant!;
        const sourceId = typeof req.params.sourceId === 'string' ? req.params.sourceId : '';
        if (!UUID_REGEX.test(sourceId)) {
          throw new AppError({
            status: 404,
            code: 'not_found',
            title: 'Not Found',
            detail: 'Data source not found',
          });
        }
        const items = await mappingRepo.listSummariesBySource(deps.pool, tenant, sourceId);
        if (!items) {
          throw new AppError({
            status: 404,
            code: 'not_found',
            title: 'Not Found',
            detail: 'Data source not found',
          });
        }
        res.status(200).json(z.object({ items: z.array(mappingProfileSummaryItemSchema) }).parse({ items }));
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/:sourceId/mapping-profiles/:fingerprint',
    requirePermission('data.view'),
    async (req, res, next) => {
      try {
        const tenant = req.tenant!;
        const sourceId = typeof req.params.sourceId === 'string' ? req.params.sourceId : '';
        const fingerprint = typeof req.params.fingerprint === 'string' ? req.params.fingerprint : '';
        if (!UUID_REGEX.test(sourceId) || !FINGERPRINT_REGEX.test(fingerprint)) {
          throw new AppError({
            status: 404,
            code: 'not_found',
            title: 'Not Found',
            detail: 'Mapping profile not found',
          });
        }
        const items = await mappingRepo.listVersionsByFingerprint(
          deps.pool,
          tenant,
          sourceId,
          fingerprint,
        );
        if (!items) {
          throw new AppError({
            status: 404,
            code: 'not_found',
            title: 'Not Found',
            detail: 'Data source not found',
          });
        }
        res.status(200).json(z.object({ items: z.array(mappingProfileVersionSchema) }).parse({ items }));
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}

