import type { TenantContext } from '@reconly/shared';
import type { Pool } from 'pg';
import type { Logger } from 'pino';
import { z, type ZodType } from 'zod';
import type { FileStore, LocalFileStore } from '../../storage/file-store.js';
import { handleExportsGenerateJob } from '../exports/exports.job.js';
import { handleImportCommitJob } from '../imports/commit/commit-job.js';
import { handleImportPreviewJob } from '../imports/preview/preview-job.js';
import { handleImportValidateJob } from '../imports/validate/validate-job.js';
import { handleReconRunJob } from '../recon/recon.job.js';
import { NonRetryableError } from './jobs.errors.js';

export interface JobMetadata {
  id: string;
  orgId: string;
  type: string;
  attempts: number;
  requestId: string;
  createdBy: string | null;
}

export interface JobHandlerContext {
  job: JobMetadata;
  /**
   * Verified tenant context re-entered from the job payload's orgId and userId.
   * Handlers must always use this ctx (never raw payload IDs) for DB queries.
   */
  ctx: TenantContext;
  log: Logger;
  setProgress(done: number, total?: number | null): Promise<void>;
  isCancelled(): Promise<boolean>;
}

/**
 * Every registered job handler MUST be safe to re-run (idempotent) across
 * retries and worker crash recoveries.
 */
export interface JobDefinition<TPayload = unknown> {
  type: string;
  payloadSchema: ZodType<TPayload>;
  retryLimit: number;
  retryDelaySeconds: number;
  expireInSeconds: number;
  handler: (jobCtx: JobHandlerContext, payload: TPayload) => Promise<Record<string, unknown> | void>;
}

export const baseJobPayloadSchema = z.object({
  orgId: z.string().uuid(),
  userId: z.string().uuid(),
});

export const systemEchoPayloadSchema = baseJobPayloadSchema.extend({
  durationMs: z.number().int().min(0).max(10_000).default(100),
  steps: z.number().int().min(1).max(20).default(3),
  message: z.string().max(200).optional(),
  /** Optional tampered orgId for tenant-isolation tests only. */
  targetOrgId: z.string().uuid().optional(),
});

export const systemFailPayloadSchema = baseJobPayloadSchema.extend({
  mode: z.enum(['retryable', 'non_retryable']),
  failTimes: z.number().int().min(1).max(5).default(1),
});

export const importsPreviewPayloadSchema = baseJobPayloadSchema.extend({
  batchId: z.string().uuid(),
});

export const importsValidatePayloadSchema = baseJobPayloadSchema.extend({
  batchId: z.string().uuid(),
});

export const importsCommitPayloadSchema = baseJobPayloadSchema.extend({
  batchId: z.string().uuid(),
});

export const reconRunPayloadSchema = baseJobPayloadSchema.extend({
  runId: z.string().uuid(),
});

export const exportsGeneratePayloadSchema = baseJobPayloadSchema.extend({
  exportId: z.string().uuid(),
});

export function assertSameTenant(ctx: TenantContext, targetOrgId: string): void {
  if (targetOrgId !== ctx.orgId) {
    throw new NonRetryableError(
      'tenant_mismatch',
      'Payload organization does not match active tenant context',
    );
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createJobRegistry(options: {
  includeSystemTestJobs: boolean;
  pool?: Pool;
  fileStore?: FileStore;
  previewMaxBytes?: number;
  maxImportRows?: number;
  exportTtlHours?: number;
  exportMaxRows?: number;
}): Map<string, JobDefinition<never>> {
  const registry = new Map<string, JobDefinition<never>>();

  function register<TPayload>(def: JobDefinition<TPayload>): void {
    registry.set(def.type, def as unknown as JobDefinition<never>);
  }

  register({
    type: 'imports.preview',
    payloadSchema: importsPreviewPayloadSchema,
    retryLimit: 3,
    retryDelaySeconds: 1,
    expireInSeconds: 60,
    handler: async (jobCtx, payload) => {
      if (!options.pool || !options.fileStore) {
        throw new Error('imports.preview handler requires pool and fileStore');
      }
      return handleImportPreviewJob(
        {
          pool: options.pool,
          fileStore: options.fileStore,
          previewMaxBytes: options.previewMaxBytes ?? 1_048_576,
        },
        jobCtx,
        payload,
      );
    },
  });

  register({
    type: 'imports.validate',
    payloadSchema: importsValidatePayloadSchema,
    retryLimit: 3,
    retryDelaySeconds: 1,
    expireInSeconds: 600,
    handler: async (jobCtx, payload) => {
      if (!options.pool || !options.fileStore) {
        throw new Error('imports.validate handler requires pool and fileStore');
      }
      return handleImportValidateJob(
        {
          pool: options.pool,
          fileStore: options.fileStore,
          maxImportRows: options.maxImportRows ?? 200_000,
        },
        jobCtx,
        payload,
      );
    },
  });

  register({
    type: 'imports.commit',
    payloadSchema: importsCommitPayloadSchema,
    retryLimit: 3,
    retryDelaySeconds: 1,
    expireInSeconds: 900,
    handler: async (jobCtx, payload) => {
      if (!options.pool || !options.fileStore) {
        throw new Error('imports.commit handler requires pool and fileStore');
      }
      return handleImportCommitJob(
        {
          pool: options.pool,
          fileStore: options.fileStore,
        },
        jobCtx,
        payload,
      );
    },
  });

  register({
    type: 'recon.run',
    payloadSchema: reconRunPayloadSchema,
    retryLimit: 3,
    retryDelaySeconds: 1,
    expireInSeconds: 900,
    handler: async (jobCtx, payload) => {
      if (!options.pool) {
        throw new Error('recon.run handler requires pool');
      }
      return handleReconRunJob({ pool: options.pool }, jobCtx, payload);
    },
  });

  if (options.includeSystemTestJobs) {
    register({
      type: 'system.echo',
      payloadSchema: systemEchoPayloadSchema,
      retryLimit: 3,
      retryDelaySeconds: 1,
      expireInSeconds: 60,
      handler: async (jobCtx, payload) => {
        if (payload.targetOrgId) {
          assertSameTenant(jobCtx.ctx, payload.targetOrgId);
        }
        const durationMs = payload.durationMs ?? 100;
        const steps = payload.steps ?? 3;
        const stepMs = Math.floor(durationMs / steps);
        for (let step = 1; step <= steps; step++) {
          if (await jobCtx.isCancelled()) {
            return { cancelled: true, completedSteps: step - 1 };
          }
          if (stepMs > 0) {
            await sleep(stepMs);
          }
          await jobCtx.setProgress(step, steps);
        }
        return {
          payloadBytes: Buffer.byteLength(JSON.stringify(payload), 'utf8'),
          echoed: payload.message ?? 'ok',
        };
      },
    });

    register({
      type: 'system.fail',
      payloadSchema: systemFailPayloadSchema,
      retryLimit: 3,
      retryDelaySeconds: 1,
      expireInSeconds: 60,
      handler: async (jobCtx, payload) => {
        if (payload.mode === 'non_retryable') {
          throw new NonRetryableError(
            'non_retryable_test_error',
            'Non-retryable test failure',
          );
        }
        const failTimes = payload.failTimes ?? 1;
        if (jobCtx.job.attempts <= failTimes) {
          throw new Error(`Retryable failure on attempt ${jobCtx.job.attempts}`);
        }
        return {
          recoveredOnAttempt: jobCtx.job.attempts,
        };
      },
    });
  }

  if (options.pool && options.fileStore) {
    const pool = options.pool;
    const fileStore = options.fileStore as LocalFileStore;
    const exportTtlHours = options.exportTtlHours ?? 24;
    const exportMaxRows = options.exportMaxRows ?? 1_000_000;

    register({
      type: 'exports.generate',
      payloadSchema: exportsGeneratePayloadSchema,
      retryLimit: 3,
      retryDelaySeconds: 5,
      expireInSeconds: 900,
      handler: (jobCtx, payload) =>
        handleExportsGenerateJob(jobCtx, payload, {
          pool,
          fileStore,
          exportTtlHours,
          exportMaxRows,
        }),
    });
  }

  return registry;
}

