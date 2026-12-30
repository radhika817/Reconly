import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { Pool } from 'pg';
import pino from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LocalFileStore } from '../../storage/file-store.js';
import { getTestDbConfig } from '../../test/test-db.js';
import { startWorker, type WorkerHandle } from '../../worker.js';
import { runMaintenanceCleanup } from './cleanup.job.js';

describe('maintenance.cleanup integration', () => {
  const cfg = getTestDbConfig();
  let ownerPool: Pool;
  let appPool: Pool;
  let storageRoot: string;
  let fileStore: LocalFileStore;
  const silentLogger = pino({ level: 'silent' }, new Writable({ write(_c, _e, cb) { cb(); } }));

  beforeAll(async () => {
    ownerPool = new Pool({ connectionString: cfg.ownerTestUrl });
    appPool = new Pool({ connectionString: cfg.appTestUrl });
    storageRoot = await mkdtemp(path.join(os.tmpdir(), 'reconly-cleanup-test-'));
    fileStore = new LocalFileStore(storageRoot);
    await fileStore.ensureInitialized();
  });

  afterAll(async () => {
    await appPool.end();
    await ownerPool.end();
    await rm(storageRoot, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await ownerPool.query(
      'TRUNCATE ai_tool_calls, ai_messages, ai_sessions, exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
    );
  });

  it('enumerates owner-owned SECURITY DEFINER functions in public and verifies exact expected list', async () => {
    const res = await ownerPool.query<{ proname: string }>(
      `SELECT p.proname
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.prosecdef = true
         AND p.proowner = (SELECT usesysid FROM pg_user WHERE usename = current_user)
         AND NOT EXISTS (
           SELECT 1 FROM pg_depend d
           WHERE d.objid = p.oid AND d.deptype = 'e'
         )
       ORDER BY p.proname ASC`,
    );
    expect(res.rows.map((r) => r.proname)).toEqual([
      'cleanup_idempotency_keys',
      'list_expired_exports',
    ]);
  });

  it('rejects invalid / SQL-injection-style arguments to SECURITY DEFINER cleanup functions', async () => {
    await expect(
      appPool.query("SELECT public.cleanup_idempotency_keys('1 day; DROP TABLE users;--'::interval, 10)"),
    ).rejects.toThrow();
    await expect(
      appPool.query("SELECT public.cleanup_idempotency_keys('-1 hour'::interval, 10)"),
    ).rejects.toThrow();
    await expect(
      appPool.query('SELECT public.cleanup_idempotency_keys(\'1 day\'::interval, 5001)'),
    ).rejects.toThrow();
    await expect(
      appPool.query('SELECT * FROM public.list_expired_exports(0)'),
    ).rejects.toThrow();
    await expect(
      appPool.query('SELECT * FROM public.list_expired_exports(5001)'),
    ).rejects.toThrow();
  });

  it('cleans expired exports, old idempotency keys, old sessions, tmp and orphan export files while preserving young files, imports, and committed data', async () => {
    const orgId = randomUUID();
    const userId = randomUUID();
    const sourceId = randomUUID();
    const batchId = randomUUID();
    const rawId = randomUUID();
    const txId = randomUUID();

    await ownerPool.query(
      `INSERT INTO organizations (id, name, default_currency, timezone) VALUES ($1, 'Cleanup Org', 'INR', 'Asia/Kolkata')`,
      [orgId],
    );
    await ownerPool.query(
      `INSERT INTO users (id, email, display_name, password_hash, is_active) VALUES ($1, 'clean@test.local', 'Cleaner', 'hash', true)`,
      [userId],
    );
    await ownerPool.query(
      `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'admin')`,
      [orgId, userId],
    );
    await ownerPool.query(
      `INSERT INTO data_sources (id, org_id, kind, name, created_by) VALUES ($1, $2, 'gateway', 'GW', $3)`,
      [sourceId, orgId, userId],
    );
    await ownerPool.query(
      `INSERT INTO import_batches (id, org_id, source_id, original_filename, storage_key, size_bytes, file_sha256, status, uploaded_by)
       VALUES ($1, $2, $3, 'gw.csv', 'imports/gw.csv', 100, $4, 'committed', $5)`,
      [batchId, orgId, sourceId, 'a'.repeat(64), userId],
    );
    await ownerPool.query(
      `INSERT INTO raw_records (id, org_id, source_id, batch_id, row_number, payload, row_hash)
       VALUES ($1, $2, $3, $4, 2, '{}'::jsonb, $5)`,
      [rawId, orgId, sourceId, batchId, 'b'.repeat(64)],
    );
    await ownerPool.query(
      `INSERT INTO transactions (id, org_id, source_id, batch_id, raw_record_id, kind, direction, reference, amount_minor, currency, occurred_at, occurred_at_precision, value_date, status)
       VALUES ($1, $2, $3, $4, $5, 'payment', 'credit', 'PAY-KEEP-1', 1000, 'INR', now(), 'datetime', '2026-03-20', 'captured')`,
      [txId, orgId, sourceId, batchId, rawId],
    );

    // 1. Exports: 1 expired, 1 active
    const expExpiredId = randomUUID();
    const expActiveId = randomUUID();
    const expExpiredKey = `exports/${orgId}/${expExpiredId}`;
    const expActiveKey = `exports/${orgId}/${expActiveId}`;
    await mkdir(path.join(storageRoot, 'exports', orgId), { recursive: true });
    await writeFile(path.join(storageRoot, expExpiredKey), 'expired-csv');
    await writeFile(path.join(storageRoot, expActiveKey), 'active-csv');
    const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000);
    await utimes(path.join(storageRoot, expActiveKey), oldTime, oldTime);

    await ownerPool.query(
      `INSERT INTO exports (id, org_id, kind, params, status, storage_key, filename, created_by, expires_at)
       VALUES
         ($1, $2, 'transactions', '{}'::jsonb, 'succeeded', $3, 'exp1.csv', $4, now() - interval '1 hour'),
         ($5, $2, 'transactions', '{}'::jsonb, 'succeeded', $6, 'exp2.csv', $4, now() + interval '12 hours')`,
      [expExpiredId, orgId, expExpiredKey, userId, expActiveId, expActiveKey],
    );

    // 2. Idempotency keys: 1 old (25h), 1 young (23h)
    await ownerPool.query(
      `INSERT INTO idempotency_keys (org_id, user_id, route, key, request_hash, response_status, response_body, created_at)
       VALUES
         ($1, $2, 'POST /test', 'old-key', 'h1', 200, '{}'::jsonb, now() - interval '25 hours'),
         ($1, $2, 'POST /test', 'young-key', 'h2', 200, '{}'::jsonb, now() - interval '23 hours')`,
      [orgId, userId],
    );

    // 3. Sessions: 1 revoked > 7d, 1 expired > 7d, 1 active, 1 revoked < 7d
    await ownerPool.query(
      `INSERT INTO sessions (user_id, token_hash, csrf_token, expires_at, revoked_at)
       VALUES
         ($1, 'tok-rev-old', 'c1', now() + interval '1 hour', now() - interval '8 days'),
         ($1, 'tok-exp-old', 'c2', now() - interval '8 days', NULL),
         ($1, 'tok-active', 'c3', now() + interval '5 hours', NULL),
         ($1, 'tok-rev-young', 'c4', now() + interval '1 hour', now() - interval '6 days')`,
      [userId],
    );

    // 4. Files: tmp old/young, orphan export old/young, and imports/ old
    const tmpOld = path.join(storageRoot, 'tmp', 'old.tmp');
    const tmpYoung = path.join(storageRoot, 'tmp', 'young.tmp');
    await writeFile(tmpOld, 'old');
    await writeFile(tmpYoung, 'young');
    await utimes(tmpOld, oldTime, oldTime);

    const orphanOld = path.join(storageRoot, 'exports', orgId, randomUUID());
    const orphanYoung = path.join(storageRoot, 'exports', orgId, randomUUID());
    await writeFile(orphanOld, 'orphan-old');
    await writeFile(orphanYoung, 'orphan-young');
    await utimes(orphanOld, oldTime, oldTime);

    await mkdir(path.join(storageRoot, 'imports', orgId), { recursive: true });
    const importFile = path.join(storageRoot, 'imports', orgId, 'immutable.csv');
    await writeFile(importFile, 'immutable');
    await utimes(importFile, oldTime, oldTime);

    const summary1 = await runMaintenanceCleanup({
      pool: appPool,
      fileStore,
      logger: silentLogger,
    });
    expect(summary1).toEqual({
      expiredExports: 1,
      deletedIdempotencyKeys: 1,
      deletedSessions: 2,
      deletedTmpFiles: 1,
      deletedOrphanExportFiles: 1,
    });

    // Idempotent second run does nothing
    const summary2 = await runMaintenanceCleanup({
      pool: appPool,
      fileStore,
      logger: silentLogger,
    });
    expect(summary2).toEqual({
      expiredExports: 0,
      deletedIdempotencyKeys: 0,
      deletedSessions: 0,
      deletedTmpFiles: 0,
      deletedOrphanExportFiles: 0,
    });

    // Verify kept records & files
    expect(await fileStore.exists(expExpiredKey)).toBe(false);
    expect(await fileStore.exists(expActiveKey)).toBe(true);
    expect(await fileStore.exists(`imports/${orgId}/immutable.csv`)).toBe(true);
    expect(await fileStore.exists(`tmp/young.tmp`)).toBe(true);
    expect(await fileStore.exists(`tmp/old.tmp`)).toBe(false);

    const expRow = await ownerPool.query<{ status: string; storage_key: string | null }>(
      'SELECT status, storage_key FROM exports WHERE id = $1',
      [expExpiredId],
    );
    expect(expRow.rows[0]).toEqual({ status: 'expired', storage_key: null });

    const auditRes = await ownerPool.query<{ action: string; entity_id: string }>(
      "SELECT action, entity_id FROM audit_events WHERE action = 'export.expired'",
    );
    expect(auditRes.rows).toEqual([{ action: 'export.expired', entity_id: expExpiredId }]);

    const idemRes = await ownerPool.query<{ key: string }>('SELECT key FROM idempotency_keys');
    expect(idemRes.rows.map((r) => r.key)).toEqual(['young-key']);

    const sessRes = await ownerPool.query<{ token_hash: string }>(
      'SELECT token_hash FROM sessions ORDER BY token_hash ASC',
    );
    expect(sessRes.rows.map((r) => r.token_hash)).toEqual(['tok-active', 'tok-rev-young']);

    const txRes = await ownerPool.query<{ id: string }>('SELECT id FROM transactions');
    expect(txRes.rows).toHaveLength(1);
  });

  it('schedules maintenance.cleanup once even when two workers start', async () => {
    const w1: WorkerHandle = await startWorker({
      pool: appPool,
      databaseUrl: cfg.appTestUrl,
      logger: silentLogger,
      concurrency: 1,
      shutdownSeconds: 2,
      includeSystemTestJobs: false,
      fileStore,
    });
    const w2: WorkerHandle = await startWorker({
      pool: appPool,
      databaseUrl: cfg.appTestUrl,
      logger: silentLogger,
      concurrency: 1,
      shutdownSeconds: 2,
      includeSystemTestJobs: false,
      fileStore,
    });
    try {
      const sched = await ownerPool.query<{ name: string; cron: string }>(
        "SELECT name, cron FROM pgboss.schedule WHERE name = 'maintenance.cleanup'",
      );
      expect(sched.rows).toEqual([{ name: 'maintenance.cleanup', cron: '15 3 * * *' }]);
    } finally {
      await w1.stop();
      await w2.stop();
    }
  });
});

