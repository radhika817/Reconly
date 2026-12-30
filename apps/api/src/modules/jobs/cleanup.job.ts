import { randomUUID } from 'node:crypto';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Pool } from 'pg';
import type { Logger } from 'pino';
import { z } from 'zod';
import { withTenant } from '../../db/tenant.js';
import type { LocalFileStore } from '../../storage/file-store.js';
import { writeAuditEvent } from '../audit/audit.repo.js';

const STEP_ROW_CAP = 5_000;
const SYSTEM_ACTOR_PLACEHOLDER = '00000000-0000-4000-8000-000000000000';
const UUID_SCHEMA = z.string().uuid();

export interface CleanupSummary {
  expiredExports: number;
  deletedIdempotencyKeys: number;
  deletedSessions: number;
  deletedTmpFiles: number;
  deletedOrphanExportFiles: number;
}

export interface CleanupOptions {
  pool: Pool;
  fileStore: LocalFileStore;
  logger: Logger;
  now?: () => Date;
}

async function expireOldExports(
  pool: Pool,
  fileStore: LocalFileStore,
  requestId: string,
): Promise<number> {
  let total = 0;
  while (true) {
    const res = await pool.query<{
      id: string;
      org_id: string;
      storage_key: string | null;
    }>('SELECT id, org_id, storage_key FROM public.list_expired_exports($1)', [STEP_ROW_CAP]);

    if (res.rows.length === 0) {
      break;
    }

    let progressedInBatch = 0;
    for (const row of res.rows) {
      const updated = await withTenant(
        pool,
        { orgId: row.org_id, userId: SYSTEM_ACTOR_PLACEHOLDER, role: 'admin' },
        async (client) => {
          const upd = await client.query<{ id: string }>(
            `UPDATE exports
             SET status = 'expired', storage_key = NULL
             WHERE org_id = $1 AND id = $2 AND status = 'succeeded'
             RETURNING id`,
            [row.org_id, row.id],
          );
          if (upd.rows.length === 0) {
            return false;
          }
          await writeAuditEvent(client, { orgId: row.org_id, userId: SYSTEM_ACTOR_PLACEHOLDER, role: 'admin' }, {
            action: 'export.expired',
            entityType: 'export',
            entityId: row.id,
            actorId: null,
            after: { exportId: row.id },
            requestId,
          });
          return true;
        },
      );

      if (updated) {
        progressedInBatch++;
        total++;
        if (row.storage_key) {
          await fileStore.delete(row.storage_key).catch(() => undefined);
        }
      }
    }

    if (progressedInBatch === 0) {
      break;
    }
  }
  return total;
}

async function cleanupOldIdempotencyKeys(pool: Pool): Promise<number> {
  let total = 0;
  while (true) {
    const res = await pool.query<{ deleted: number }>(
      "SELECT public.cleanup_idempotency_keys('24 hours'::interval, $1) AS deleted",
      [STEP_ROW_CAP],
    );
    const deleted = res.rows[0]?.deleted ?? 0;
    total += deleted;
    if (deleted < STEP_ROW_CAP) {
      break;
    }
  }
  return total;
}

async function cleanupOldSessions(pool: Pool): Promise<number> {
  let total = 0;
  while (true) {
    const client = await pool.connect();
    let deleted = 0;
    try {
      await client.query('BEGIN');
      const res = await client.query(
        `WITH target AS (
           SELECT id
           FROM sessions
           WHERE (revoked_at IS NOT NULL AND revoked_at < now() - interval '7 days')
              OR (expires_at < now() - interval '7 days')
           ORDER BY id ASC
           LIMIT $1
         )
         DELETE FROM sessions s
         USING target t
         WHERE s.id = t.id`,
        [STEP_ROW_CAP],
      );
      deleted = res.rowCount ?? 0;
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
    total += deleted;
    if (deleted < STEP_ROW_CAP) {
      break;
    }
  }
  return total;
}

async function cleanupTmpFiles(fileStore: LocalFileStore, cutoffMs: number): Promise<number> {
  let deleted = 0;
  const entries = await readdir(fileStore.tmpDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const fullPath = path.join(fileStore.tmpDir, entry.name);
    const info = await stat(fullPath).catch(() => null);
    if (!info || info.mtimeMs >= cutoffMs) continue;
    await fileStore.deletePath(fullPath).catch(() => undefined);
    deleted++;
  }
  return deleted;
}

async function cleanupOrphanExportFiles(
  pool: Pool,
  fileStore: LocalFileStore,
  cutoffMs: number,
): Promise<number> {
  let deleted = 0;
  const exportsRoot = path.join(fileStore.baseDir, 'exports');
  const orgEntries = await readdir(exportsRoot, { withFileTypes: true }).catch(() => []);

  for (const orgEntry of orgEntries) {
    if (!orgEntry.isDirectory()) continue;
    if (!UUID_SCHEMA.safeParse(orgEntry.name).success) continue;
    const orgId = orgEntry.name;
    const orgDir = path.join(exportsRoot, orgId);
    const fileEntries = await readdir(orgDir, { withFileTypes: true }).catch(() => []);

    const candidates: Array<{ name: string; storageKey: string }> = [];
    for (const fileEntry of fileEntries) {
      if (!fileEntry.isFile()) continue;
      const fullPath = path.join(orgDir, fileEntry.name);
      const info = await stat(fullPath).catch(() => null);
      if (!info || info.mtimeMs >= cutoffMs) continue;
      candidates.push({
        name: fileEntry.name,
        storageKey: `exports/${orgId}/${fileEntry.name}`,
      });
    }

    if (candidates.length === 0) continue;

    // Check active (non-expired) export references inside tenant RLS context.
    const activeKeys = await withTenant(
      pool,
      { orgId, userId: SYSTEM_ACTOR_PLACEHOLDER, role: 'admin' },
      async (client) => {
        const res = await client.query<{ storage_key: string }>(
          `SELECT storage_key
           FROM exports
           WHERE org_id = $1
             AND status <> 'expired'
             AND storage_key = ANY($2::text[])`,
          [orgId, candidates.map((c) => c.storageKey)],
        );
        return new Set(res.rows.map((r) => r.storage_key));
      },
    );

    for (const cand of candidates) {
      if (!activeKeys.has(cand.storageKey)) {
        await fileStore.delete(cand.storageKey).catch(() => undefined);
        deleted++;
      }
    }
  }

  return deleted;
}

export async function runMaintenanceCleanup(opts: CleanupOptions): Promise<CleanupSummary> {
  const nowFn = opts.now ?? (() => new Date());
  const cutoffMs = nowFn().getTime() - 24 * 60 * 60 * 1000;
  const requestId = `cleanup-${randomUUID()}`;

  const expiredExports = await expireOldExports(opts.pool, opts.fileStore, requestId);
  const deletedIdempotencyKeys = await cleanupOldIdempotencyKeys(opts.pool);
  const deletedSessions = await cleanupOldSessions(opts.pool);
  const deletedTmpFiles = await cleanupTmpFiles(opts.fileStore, cutoffMs);
  const deletedOrphanExportFiles = await cleanupOrphanExportFiles(opts.pool, opts.fileStore, cutoffMs);

  const summary: CleanupSummary = {
    expiredExports,
    deletedIdempotencyKeys,
    deletedSessions,
    deletedTmpFiles,
    deletedOrphanExportFiles,
  };

  opts.logger.info(summary, 'maintenance.cleanup completed');
  return summary;
}

