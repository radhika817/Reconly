import type { TenantContext } from '@reconly/shared';
import type { Pool } from 'pg';
import { withTenant } from '../../db/tenant.js';

export interface ProgressWriter {
  setProgress(done: number, total?: number | null): Promise<void>;
  flush(): Promise<void>;
}

/**
 * Rate-limited progress writer for a single job: writes at most once per
 * intervalMs (default 1000ms) plus a final flush() write.
 */
export function createProgressTracker(deps: {
  write: (done: number, total: number | null) => Promise<void>;
  intervalMs?: number;
  now?: () => number;
}): ProgressWriter {
  const intervalMs = deps.intervalMs ?? 1000;
  const now = deps.now ?? (() => Date.now());

  let lastWriteAt = -Infinity;
  let pending: { done: number; total: number | null } | null = null;
  let lastWritten: { done: number; total: number | null } | null = null;

  async function setProgress(done: number, total?: number | null): Promise<void> {
    const normalizedTotal = total === undefined ? (pending?.total ?? lastWritten?.total ?? null) : total;
    pending = { done, total: normalizedTotal };

    const ts = now();
    if (ts - lastWriteAt >= intervalMs) {
      lastWriteAt = ts;
      const toWrite = pending;
      pending = null;
      lastWritten = toWrite;
      await deps.write(toWrite.done, toWrite.total);
    }
  }

  async function flush(): Promise<void> {
    if (!pending) {
      return;
    }
    const toWrite = pending;
    pending = null;
    lastWriteAt = now();
    lastWritten = toWrite;
    await deps.write(toWrite.done, toWrite.total);
  }

  return { setProgress, flush };
}

export function createDbProgressTracker(
  pool: Pool,
  ctx: TenantContext,
  jobId: string,
  options?: { intervalMs?: number; now?: () => number },
): ProgressWriter {
  return createProgressTracker({
    intervalMs: options?.intervalMs ?? 1000,
    now: options?.now,
    write: async (done, total) => {
      await withTenant(pool, ctx, async (client) => {
        await client.query(
          `UPDATE jobs
           SET progress_done = $1,
               progress_total = $2
           WHERE id = $3`,
          [done, total, jobId],
        );
      });
    },
  });
}

