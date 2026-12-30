import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import type { Pool } from 'pg';
import type { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import { loadEnv } from './config/env.js';
import { createPool } from './db/pool.js';
import { withTenant } from './db/tenant.js';
import { createLogger } from './http/logger.js';
import { runMaintenanceCleanup } from './modules/jobs/cleanup.job.js';
import { sanitizeJobError } from './modules/jobs/jobs.errors.js';
import { createDbProgressTracker } from './modules/jobs/jobs.progress.js';
import { assertQueueSchemaMigrated, createQueueClient } from './modules/jobs/jobs.queue.js';
import {
  baseJobPayloadSchema,
  createJobRegistry,
  type JobDefinition,
} from './modules/jobs/jobs.registry.js';
import { LocalFileStore, type FileStore } from './storage/file-store.js';

export interface WorkerHandle {
  boss: PgBoss;
  stop: () => Promise<void>;
}

export async function startWorker(deps: {
  pool: Pool;
  databaseUrl: string;
  logger: Logger;
  concurrency: number;
  shutdownSeconds: number;
  includeSystemTestJobs: boolean;
  fileStore?: FileStore;
  previewMaxBytes?: number;
  maxImportRows?: number;
  exportTtlHours?: number;
  exportMaxRows?: number;
}): Promise<WorkerHandle> {
  await assertQueueSchemaMigrated(deps.pool);

  const fileStore = deps.fileStore ?? new LocalFileStore('./.storage');
  const registry = createJobRegistry({
    includeSystemTestJobs: deps.includeSystemTestJobs,
    pool: deps.pool,
    fileStore,
    previewMaxBytes: deps.previewMaxBytes ?? 1_048_576,
    maxImportRows: deps.maxImportRows ?? 200_000,
    exportTtlHours: deps.exportTtlHours ?? 24,
    exportMaxRows: deps.exportMaxRows ?? 1_000_000,
  });

  const boss = createQueueClient(deps.databaseUrl);
  boss.on('error', (err) => {
    deps.logger.error({ err }, 'pg-boss error');
  });

  await boss.start();

  for (const [type, def] of registry.entries()) {
    await registerJobWorker(boss, deps.pool, deps.logger, type, def, deps.concurrency);
  }

  await boss.work(
    'maintenance.cleanup',
    { localConcurrency: 1, batchSize: 1 },
    async () => {
      await runMaintenanceCleanup({
        pool: deps.pool,
        fileStore: fileStore instanceof LocalFileStore ? fileStore : new LocalFileStore('./.storage'),
        logger: deps.logger,
      });
    },
  );
  await boss.schedule(
    'maintenance.cleanup',
    '15 3 * * *',
    {},
    { tz: 'UTC', singletonKey: 'maintenance.cleanup.daily' },
  );

  let stopped = false;
  async function stop(): Promise<void> {
    if (stopped) return;
    stopped = true;
    await boss.stop({ timeout: deps.shutdownSeconds * 1000 });
  }

  return { boss, stop };
}

async function registerJobWorker(
  boss: PgBoss,
  pool: Pool,
  logger: Logger,
  type: string,
  def: JobDefinition<never>,
  concurrency: number,
): Promise<void> {
  await boss.work(
    type,
    { localConcurrency: concurrency, batchSize: 1 },
    async ([queueJob]) => {
      if (!queueJob) {
        return;
      }

      const rawData = (queueJob.data ?? {}) as Record<string, unknown>;
      const baseParsed = baseJobPayloadSchema.safeParse(rawData);
      const jobId = typeof rawData.jobId === 'string' ? rawData.jobId : null;
      const requestId = typeof rawData.requestId === 'string' ? rawData.requestId : 'worker';

      if (!baseParsed.success || !jobId) {
        logger.error(
          { queue_job_id: queueJob.id, type },
          'Dropping job with invalid base tenant payload',
        );
        return;
      }

      const ctx = {
        userId: baseParsed.data.userId,
        orgId: baseParsed.data.orgId,
        role: 'analyst' as const,
      };

      const jobLog = logger.child({
        job_id: jobId,
        org_id: ctx.orgId,
        request_id: requestId,
        type,
      });

      const attemptRow = await withTenant(pool, ctx, async (client) => {
        const res = await client.query<{
          attempts: number;
          status: string;
          created_by: string | null;
        }>(
          `UPDATE jobs
           SET status = 'running',
               attempts = attempts + 1,
               started_at = COALESCE(started_at, now())
           WHERE id = $1
           RETURNING attempts, status, created_by`,
          [jobId],
        );
        return res.rows[0] ?? null;
      });

      if (!attemptRow) {
        jobLog.error('Job row not found in tenant context');
        return;
      }

      const parsedPayload = def.payloadSchema.safeParse(rawData);
      if (!parsedPayload.success) {
        await withTenant(pool, ctx, async (client) => {
          await client.query(
            `UPDATE jobs
             SET status = 'failed',
                 error_code = 'invalid_payload',
                 error_summary = 'Job payload failed schema validation',
                 finished_at = now()
             WHERE id = $1`,
            [jobId],
          );
        });
        await boss.fail(type, queueJob.id, { code: 'invalid_payload' });
        return;
      }

      const progressTracker = createDbProgressTracker(pool, ctx, jobId);

      try {
        jobLog.info({ attempt: attemptRow.attempts }, 'Job started');

        const result = await def.handler(
          {
            job: {
              id: jobId,
              orgId: ctx.orgId,
              type,
              attempts: attemptRow.attempts,
              requestId,
              createdBy: attemptRow.created_by,
            },
            ctx,
            log: jobLog,
            setProgress: (done, total) => progressTracker.setProgress(done, total),
            isCancelled: async () => {
              const row = await withTenant(pool, ctx, async (client) => {
                const r = await client.query<{ status: string }>(
                  `SELECT status FROM jobs WHERE id = $1`,
                  [jobId],
                );
                return r.rows[0];
              });
              return row?.status === 'cancelled';
            },
          },
          parsedPayload.data,
        );

        await progressTracker.flush();

        await withTenant(pool, ctx, async (client) => {
          await client.query(
            `UPDATE jobs
             SET status = 'succeeded',
                 result = $2,
                 error_code = NULL,
                 error_summary = NULL,
                 finished_at = now()
             WHERE id = $1`,
            [jobId, result ? JSON.stringify(result) : null],
          );
        });

        jobLog.info({ attempt: attemptRow.attempts }, 'Job succeeded');
      } catch (err) {
        const sanitized = sanitizeJobError(err);
        const maxAttempts = def.retryLimit + 1;
        const exhausted = !sanitized.retryable || attemptRow.attempts >= maxAttempts;

        await withTenant(pool, ctx, async (client) => {
          await client.query(
            `UPDATE jobs
             SET status = $2,
                 error_code = $3,
                 error_summary = $4,
                 finished_at = CASE WHEN $2 = 'failed' THEN now() ELSE NULL END
             WHERE id = $1`,
            [jobId, exhausted ? 'failed' : 'queued', sanitized.code, sanitized.summary],
          );
        });

        jobLog.warn(
          { attempt: attemptRow.attempts, exhausted, error_code: sanitized.code },
          'Job attempt failed',
        );

        if (!sanitized.retryable) {
          await boss.fail(type, queueJob.id, { code: sanitized.code });
          return;
        }
        throw err;
      }
    },
  );
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  dotenv.config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), override: true });
  const env = loadEnv();
  const logger = createLogger(env.LOG_LEVEL);
  const pool = createPool(env.DATABASE_URL);

  const fileStore = new LocalFileStore(env.STORAGE_DIR);

  startWorker({
    pool,
    databaseUrl: env.DATABASE_URL,
    logger,
    concurrency: env.WORKER_CONCURRENCY,
    shutdownSeconds: env.WORKER_SHUTDOWN_SECONDS,
    includeSystemTestJobs: env.NODE_ENV === 'test' || env.ENABLE_SYSTEM_TEST_JOBS,
    fileStore,
    previewMaxBytes: env.PREVIEW_MAX_BYTES,
    maxImportRows: env.MAX_IMPORT_ROWS,
    exportTtlHours: env.EXPORT_TTL_HOURS,
    exportMaxRows: env.EXPORT_MAX_ROWS,
  })
    .then((handle) => {
      logger.info(
        { concurrency: env.WORKER_CONCURRENCY, shutdownSeconds: env.WORKER_SHUTDOWN_SECONDS },
        'Reconly worker listening',
      );

      const shutdown = async (signal: string) => {
        logger.info({ signal }, 'Worker shutting down gracefully');
        await handle.stop();
        await pool.end();
        process.exit(0);
      };

      process.on('SIGTERM', () => void shutdown('SIGTERM'));
      process.on('SIGINT', () => void shutdown('SIGINT'));
    })
    .catch((err) => {
      logger.error({ err }, 'Worker failed to start');
      process.exit(1);
    });
}

