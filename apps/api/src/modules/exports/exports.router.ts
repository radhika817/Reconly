import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import {
  createExportRequestSchema,
  createExportResponseSchema,
  exportResponseSchema,
  exportsListResponseSchema,
} from '@reconly/shared';
import { Router, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Pool } from 'pg';
import type { PgBoss } from 'pg-boss';
import { withTenant } from '../../db/tenant.js';
import { AppError } from '../../http/errors.js';
import {
  ConcurrentIdempotencyConflictError,
  canonicalJson,
  resolveConcurrentIdempotencyReplay,
  validateIdempotencyKey,
  withIdempotency,
} from '../../http/middleware/idempotency.js';
import type { LocalFileStore } from '../../storage/file-store.js';
import { writeAuditEvent } from '../audit/audit.repo.js';
import { requirePermission } from '../auth/auth.middleware.js';
import {
  createExportRecord,
  decodeExportsCursor,
  getExportRowForAccess,
  isExportExpired,
  listExports,
  mapExportRow,
} from './exports.repo.js';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createExportsRouter(deps: {
  pool: Pool;
  boss?: PgBoss;
  fileStore: LocalFileStore;
  csrfMiddleware: RequestHandler;
  disableRateLimit?: boolean;
}): Router {
  const router = Router({ mergeParams: true });

  const createRateLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.tenant?.userId ?? 'anonymous',
    skip: () => deps.disableRateLimit === true,
    handler: (_req, _res, next) => {
      next(
        new AppError({
          status: 429,
          code: 'rate_limited',
          title: 'Too Many Requests',
          detail: 'Export rate limit exceeded (max 20 per hour)',
        }),
      );
    },
  });

  // POST /api/v1/orgs/:orgId/exports
  router.post(
    '/',
    requirePermission('exports.create'),
    deps.csrfMiddleware,
    createRateLimiter,
    async (req, res, next) => {
      try {
        if (!deps.boss) {
          throw new AppError({
            status: 503,
            code: 'queue_unavailable',
            title: 'Service Unavailable',
            detail: 'Background job queue is unavailable',
          });
        }

        const tenant = req.tenant!;
        const rawIdempotencyKey = req.header('idempotency-key')?.trim();
        if (rawIdempotencyKey !== undefined) {
          validateIdempotencyKey(rawIdempotencyKey);
        }

        const parsedBody = createExportRequestSchema.safeParse(req.body);
        if (!parsedBody.success) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Export request failed validation',
            errors: parsedBody.error.issues.map((i) => ({
              field: i.path.join('.') || 'body',
              code: i.code,
              message: i.message,
            })),
          });
        }

        const input = parsedBody.data;
        const requestHash = createHash('sha256')
          .update(canonicalJson(input), 'utf8')
          .digest('hex');

        const runCreate = () =>
          withTenant(deps.pool, tenant, async (client) => {
            const execute = async () => {
              const created = await createExportRecord(client, deps.boss!, tenant, {
                input,
                requestId: req.requestId,
              });
              return {
                status: 202,
                body: createExportResponseSchema.parse(created),
              };
            };

            if (rawIdempotencyKey !== undefined) {
              return withIdempotency(
                client,
                tenant,
                {
                  route: 'POST /api/v1/orgs/:orgId/exports',
                  key: rawIdempotencyKey,
                  requestHash,
                },
                execute,
              );
            }

            const result = await execute();
            return { ...result, replayed: false };
          });

        let outcome: Awaited<ReturnType<typeof runCreate>>;
        try {
          outcome = await runCreate();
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

  // GET /api/v1/orgs/:orgId/exports
  router.get('/', requirePermission('exports.create'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 50;
      if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) {
        throw new AppError({
          status: 422,
          code: 'validation_failed',
          title: 'Validation Failed',
          detail: 'limit must be an integer between 1 and 200',
          errors: [{ field: 'limit', code: 'invalid_range', message: 'Must be 1..200' }],
        });
      }

      let cursor: ReturnType<typeof decodeExportsCursor> = null;
      if (req.query.cursor !== undefined) {
        cursor = decodeExportsCursor(String(req.query.cursor));
        if (!cursor) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Invalid cursor',
            errors: [{ field: 'cursor', code: 'invalid_cursor', message: 'Invalid cursor' }],
          });
        }
      }

      const result = await withTenant(deps.pool, tenant, (client) =>
        listExports(client, tenant.orgId, tenant.userId, tenant.role, {
          limit: rawLimit,
          cursor: cursor ?? undefined,
        }),
      );
      res.status(200).json(exportsListResponseSchema.parse(result));
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/orgs/:orgId/exports/:id
  router.get('/:id', requirePermission('exports.create'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const exportId = String(req.params.id ?? '');
      if (!UUID_REGEX.test(exportId)) {
        throw new AppError({
          status: 404,
          code: 'export_not_found',
          title: 'Not Found',
          detail: 'Export not found',
        });
      }

      const row = await withTenant(deps.pool, tenant, (client) =>
        getExportRowForAccess(client, tenant.orgId, exportId, tenant.userId, tenant.role),
      );
      if (!row) {
        throw new AppError({
          status: 404,
          code: 'export_not_found',
          title: 'Not Found',
          detail: 'Export not found',
        });
      }

      res.status(200).json(exportResponseSchema.parse(mapExportRow(row)));
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/orgs/:orgId/exports/:id/download
  router.get('/:id/download', requirePermission('exports.create'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const exportId = String(req.params.id ?? '');
      if (!UUID_REGEX.test(exportId)) {
        throw new AppError({
          status: 404,
          code: 'export_not_found',
          title: 'Not Found',
          detail: 'Export not found',
        });
      }

      const row = await withTenant(deps.pool, tenant, async (client) => {
        const found = await getExportRowForAccess(
          client,
          tenant.orgId,
          exportId,
          tenant.userId,
          tenant.role,
        );
        if (!found) {
          return null;
        }
        if (found.status === 'succeeded' && !isExportExpired(found) && found.storage_key) {
          await writeAuditEvent(client, tenant, {
            action: 'export.downloaded',
            entityType: 'export',
            entityId: exportId,
            after: {
              kind: found.kind,
              filename: found.filename,
              rowCount: found.row_count !== null ? Number(found.row_count) : null,
            },
            requestId: req.requestId,
          });
        }
        return found;
      });

      if (!row) {
        throw new AppError({
          status: 404,
          code: 'export_not_found',
          title: 'Not Found',
          detail: 'Export not found',
        });
      }

      if (isExportExpired(row)) {
        throw new AppError({
          status: 410,
          code: 'export_expired',
          title: 'Gone',
          detail: 'This export has expired',
        });
      }

      if (row.status !== 'succeeded' || !row.storage_key) {
        throw new AppError({
          status: 409,
          code: 'export_not_ready',
          title: 'Conflict',
          detail: `Export is currently ${row.status}`,
        });
      }

      const exists = await deps.fileStore.exists(row.storage_key);
      if (!exists) {
        throw new AppError({
          status: 410,
          code: 'export_expired',
          title: 'Gone',
          detail: 'Export file is no longer available',
        });
      }

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${row.filename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      if (row.size_bytes !== null) {
        res.setHeader('Content-Length', row.size_bytes);
      }

      await pipeline(deps.fileStore.getStream(row.storage_key), res);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
