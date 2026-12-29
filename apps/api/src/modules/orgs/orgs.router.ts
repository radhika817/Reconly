import {
  assigneesListResponseSchema,
  auditEventsResponseSchema,
  orgCurrentResponseSchema,
} from '@reconly/shared';
import { Router } from 'express';
import type { Pool } from 'pg';
import type { PgBoss } from 'pg-boss';
import { withTenant } from '../../db/tenant.js';
import {
  cursorTimestampSql,
  decodeTimestampCursor,
  encodeTimestampCursor,
} from '../../http/cursor.js';
import { AppError } from '../../http/errors.js';
import type { LocalFileStore } from '../../storage/file-store.js';
import {
  csrfProtection,
  requireOrgMembership,
  requirePermission,
  requireSession,
} from '../auth/auth.middleware.js';
import { createImportsRouter } from '../imports/imports.router.js';
import { createJobsRouter } from '../jobs/jobs.router.js';
import { createRuleSetsRouter } from '../rules/rule-sets.router.js';
import { createReconRunsRouter } from '../recon/recon.router.js';
import { createDashboardRouter } from '../dashboard/dashboard.router.js';
import { createExceptionsRouter } from '../exceptions/exceptions.router.js';
import { listAssignees } from '../exceptions/exception-workflow.repo.js';
import { createExportsRouter } from '../exports/exports.router.js';
import { createTransactionsRouter } from '../transactions/transactions.router.js';
import { createAiToolsRouter } from '../ai-tools/ai-tools.router.js';
import { createAiChatRouter } from '../ai-sessions/ai-chat.router.js';
import { organizationsRepo } from '../organizations/organizations.repo.js';
import { createSourcesRouter } from '../sources/sources.router.js';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

interface AuditEventRow {
  id: string;
  org_id: string;
  actor_id: string | null;
  actor_email: string | null;
  actor_display_name: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  request_id: string;
  created_at: Date;
  cursor_created_at: string;
}

function parseLimit(raw: unknown): number {
  if (raw === undefined) {
    return DEFAULT_LIMIT;
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    return DEFAULT_LIMIT;
  }
  return Math.min(n, MAX_LIMIT);
}

export function createOrgsRouter(deps: {
  pool: Pool;
  idleMinutes: number;
  webOrigin: string;
  fileStore: LocalFileStore;
  maxUploadBytes: number;
  maxUploadLinesHard: number;
  boss?: PgBoss;
  disableRateLimit?: boolean;
  aiTokenSecret: string;
  aiTokenTtlSeconds?: number;
  maxToolCallsPerMessage: number;
  aiServiceUrl?: string;
  aiServiceTimeoutSeconds?: number;
  aiRateLimitPerUserPerMinute?: number;
  aiDailyTokenBudgetPerOrg?: number;
  aiMaxPendingPerUser?: number;
  now?: () => Date;
}): Router {
  const router = Router();
  const sessionMiddleware = requireSession({
    pool: deps.pool,
    idleMinutes: deps.idleMinutes,
    now: deps.now,
  });
  const membershipMiddleware = requireOrgMembership(deps.pool);
  const csrfMiddleware = csrfProtection(deps.webOrigin);

  router.get(
    '/:orgId',
    sessionMiddleware,
    membershipMiddleware,
    requirePermission('data.view'),
    async (req, res, next) => {
      try {
        const tenant = req.tenant!;
        const org = await organizationsRepo.getCurrent(deps.pool, tenant);
        if (!org) {
          throw new AppError({
            status: 404,
            code: 'not_found',
            title: 'Not Found',
            detail: 'Organization not found',
          });
        }
        res.status(200).json(
          orgCurrentResponseSchema.parse({
            organization: {
              ...org,
              createdAt: org.createdAt.toISOString(),
            },
            role: tenant.role,
          }),
        );
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/:orgId/audit-events',
    sessionMiddleware,
    membershipMiddleware,
    requirePermission('audit.view'),
    async (req, res, next) => {
      try {
        const tenant = req.tenant!;
        const limit = parseLimit(req.query.limit);
        const cursor = decodeTimestampCursor(req.query.cursor);

        const rows = await withTenant(deps.pool, tenant, async (client) => {
          if (cursor) {
            const result = await client.query<AuditEventRow>(
              `SELECT ae.id, ae.org_id, ae.actor_id, u.email AS actor_email, u.display_name AS actor_display_name,
                      ae.action, ae.entity_type, ae.entity_id, ae.before, ae.after, ae.request_id, ae.created_at,
                      ${cursorTimestampSql('ae.created_at')}
               FROM audit_events ae
               LEFT JOIN users u ON u.id = ae.actor_id
               WHERE (ae.created_at, ae.id) < ($1::timestamptz, $2::uuid)
               ORDER BY ae.created_at DESC, ae.id DESC
               LIMIT $3`,
              [cursor.createdAt, cursor.id, limit + 1],
            );
            return result.rows;
          }

          const result = await client.query<AuditEventRow>(
            `SELECT ae.id, ae.org_id, ae.actor_id, u.email AS actor_email, u.display_name AS actor_display_name,
                    ae.action, ae.entity_type, ae.entity_id, ae.before, ae.after, ae.request_id, ae.created_at,
                    ${cursorTimestampSql('ae.created_at')}
             FROM audit_events ae
             LEFT JOIN users u ON u.id = ae.actor_id
             ORDER BY ae.created_at DESC, ae.id DESC
             LIMIT $1`,
            [limit + 1],
          );
          return result.rows;
        });

        const hasMore = rows.length > limit;
        const pageRows = hasMore ? rows.slice(0, limit) : rows;
        const lastRow = pageRows[pageRows.length - 1];
        const nextCursor =
          hasMore && lastRow ? encodeTimestampCursor(lastRow.cursor_created_at, lastRow.id) : null;

        res.status(200).json(
          auditEventsResponseSchema.parse({
            items: pageRows.map((row) => ({
              id: row.id,
              orgId: row.org_id,
              actorId: row.actor_id,
              actorEmail: row.actor_email,
              actorDisplayName: row.actor_display_name,
              action: row.action,
              entityType: row.entity_type,
              entityId: row.entity_id,
              before: row.before,
              after: row.after,
              requestId: row.request_id,
              createdAt: row.created_at.toISOString(),
            })),
            nextCursor,
          }),
        );
      } catch (err) {
        next(err);
      }
    },
  );

  router.use(
    '/:orgId/jobs',
    sessionMiddleware,
    membershipMiddleware,
    requirePermission('data.view'),
    createJobsRouter({ pool: deps.pool }),
  );

  router.use(
    '/:orgId/sources',
    sessionMiddleware,
    membershipMiddleware,
    createSourcesRouter({ pool: deps.pool, csrfMiddleware }),
  );

  router.use(
    '/:orgId/rule-sets',
    sessionMiddleware,
    membershipMiddleware,
    createRuleSetsRouter({ pool: deps.pool, csrfMiddleware }),
  );

  router.use(
    '/:orgId/recon-runs',
    sessionMiddleware,
    membershipMiddleware,
    createReconRunsRouter({ pool: deps.pool, boss: deps.boss, csrfMiddleware }),
  );

  router.get(
    '/:orgId/assignees',
    sessionMiddleware,
    membershipMiddleware,
    requirePermission('data.view'),
    async (req, res, next) => {
      try {
        const tenant = req.tenant!;
        const items = await withTenant(deps.pool, tenant, (client) =>
          listAssignees(client, tenant.orgId),
        );
        res.status(200).json(assigneesListResponseSchema.parse({ items }));
      } catch (err) {
        next(err);
      }
    },
  );

  router.use(
    '/:orgId/exceptions/:exceptionId/ai',
    sessionMiddleware,
    membershipMiddleware,
    createAiChatRouter({
      pool: deps.pool,
      csrfMiddleware,
      aiTokenSecret: deps.aiTokenSecret,
      aiTokenTtlSeconds: deps.aiTokenTtlSeconds ?? 300,
      aiServiceUrl: deps.aiServiceUrl,
      aiServiceTimeoutSeconds: deps.aiServiceTimeoutSeconds ?? 45,
      aiRateLimitPerUserPerMinute: deps.aiRateLimitPerUserPerMinute ?? 6,
      aiDailyTokenBudgetPerOrg: deps.aiDailyTokenBudgetPerOrg ?? 200_000,
      aiMaxPendingPerUser: deps.aiMaxPendingPerUser ?? 1,
      now: deps.now,
    }),
  );

  router.use(
    '/:orgId/exceptions',
    sessionMiddleware,
    membershipMiddleware,
    createExceptionsRouter({ pool: deps.pool, csrfMiddleware }),
  );

  router.use(
    '/:orgId/dashboard',
    sessionMiddleware,
    membershipMiddleware,
    createDashboardRouter({ pool: deps.pool }),
  );

  router.use(
    '/:orgId/transactions',
    sessionMiddleware,
    membershipMiddleware,
    createTransactionsRouter({ pool: deps.pool }),
  );

  router.use(
    '/:orgId/exports',
    sessionMiddleware,
    membershipMiddleware,
    createExportsRouter({
      pool: deps.pool,
      boss: deps.boss,
      fileStore: deps.fileStore,
      csrfMiddleware,
      disableRateLimit: deps.disableRateLimit,
    }),
  );

  router.use(
    '/:orgId/imports',
    sessionMiddleware,
    membershipMiddleware,
    createImportsRouter({
      pool: deps.pool,
      csrfMiddleware,
      fileStore: deps.fileStore,
      maxUploadBytes: deps.maxUploadBytes,
      maxUploadLinesHard: deps.maxUploadLinesHard,
      boss: deps.boss,
      disableRateLimit: deps.disableRateLimit,
    }),
  );

  router.use(
    '/:orgId/ai-tools',
    createAiToolsRouter({
      pool: deps.pool,
      aiTokenSecret: deps.aiTokenSecret,
      maxToolCallsPerMessage: deps.maxToolCallsPerMessage,
      disableRateLimit: deps.disableRateLimit,
      now: deps.now,
    }),
  );

  return router;
}

