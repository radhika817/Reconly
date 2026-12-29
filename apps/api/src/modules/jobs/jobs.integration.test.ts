import type { Express } from 'express';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withTenant } from '../../db/tenant.js';
import { createApp } from '../../http/app.js';
import { createLogger } from '../../http/logger.js';
import { idempotent } from '../../http/middleware/idempotency.js';
import { getTestDbConfig } from '../../test/test-db.js';
import { startWorker } from '../../worker.js';
import {
  csrfProtection,
  requireOrgMembership,
  requireSession,
} from '../auth/auth.middleware.js';
import * as passwordService from '../auth/password.service.js';
import { createQueueClient } from './jobs.queue.js';
import { createJobRegistry } from './jobs.registry.js';
import { enqueueJob } from './jobs.service.js';

const WEB_ORIGIN = 'http://localhost:5173';
const TEST_PASSWORD = 'TestPassword123!';

async function loginAs(app: Express, email: string) {
  const res = await request(app)
    .post('/api/v1/auth/login')
    .set('Origin', WEB_ORIGIN)
    .send({ email, password: TEST_PASSWORD });
  expect(res.status).toBe(200);
  return {
    cookie: res.headers['set-cookie'] as unknown as string[],
    csrfToken: res.body.csrfToken as string,
    userId: res.body.user.id as string,
  };
}

async function pollUntil(
  fn: () => Promise<boolean>,
  timeoutMs = 10_000,
  intervalMs = 50,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) {
      return;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

describe('Jobs, pg-boss worker, and Idempotency-Key integration (reconly_test)', () => {
  let ownerPool: Pool;
  let appPool: Pool;
  let appUrl: string;
  let acmeId: string;
  let northwindId: string;
  let passwordHash: string;
  const userIds: Record<string, string> = {};

  beforeAll(async () => {
    const cfg = getTestDbConfig();
    ownerPool = new Pool({ connectionString: cfg.ownerTestUrl });
    appPool = new Pool({ connectionString: cfg.appTestUrl });
    appUrl = cfg.appTestUrl;
    passwordHash = await passwordService.hashPassword(TEST_PASSWORD);
  });

  beforeEach(async () => {
    await ownerPool.query(
      'TRUNCATE ai_tool_calls, ai_messages, ai_sessions, exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
    );
    await ownerPool.query('DELETE FROM pgboss.job');
    await ownerPool.query('DELETE FROM pgboss.instance');
    await ownerPool.query(
      'UPDATE pgboss.queue SET monitor_claim_on = NULL, monitor_on = NULL, maintain_on = NULL',
    );

    acmeId = '10000000-0000-4000-8000-000000000001';
    northwindId = '10000000-0000-4000-8000-000000000002';

    await ownerPool.query(
      `INSERT INTO organizations (id, name, default_currency, timezone)
       VALUES ($1, 'Acme Payments Pvt Ltd', 'INR', 'Asia/Kolkata'),
              ($2, 'Northwind Retail', 'INR', 'Asia/Kolkata')`,
      [acmeId, northwindId],
    );

    for (const email of ['analyst@acme.test', 'reviewer@acme.test', 'admin@northwind.test']) {
      const res = await ownerPool.query<{ id: string }>(
        `INSERT INTO users (email, display_name, password_hash, is_active)
         VALUES ($1, $2, $3, true)
         RETURNING id`,
        [email, email.split('@')[0] ?? email, passwordHash],
      );
      userIds[email] = res.rows[0]!.id;
    }

    await ownerPool.query(
      `INSERT INTO memberships (user_id, org_id, role)
       VALUES ($1, $4, 'analyst'),
              ($2, $4, 'reviewer'),
              ($3, $5, 'admin')`,
      [
        userIds['analyst@acme.test'],
        userIds['reviewer@acme.test'],
        userIds['admin@northwind.test'],
        acmeId,
        northwindId,
      ],
    );
  });

  afterAll(async () => {
    await appPool.end();
    await ownerPool.end();
  });

  it('a) transactional enqueue: rolled-back tx leaves no jobs row and no queued job; committed tx produces both', async () => {
    const boss = createQueueClient(appUrl);
    await boss.start();
    const registry = createJobRegistry({ includeSystemTestJobs: true });
    const ctx = {
      userId: userIds['analyst@acme.test']!,
      orgId: acmeId,
      role: 'analyst' as const,
    };

    try {
      await expect(
        withTenant(appPool, ctx, async (client) => {
          await enqueueJob(client, ctx, {
            type: 'system.echo',
            payload: { durationMs: 10, steps: 1 },
            requestId: 'req-rollback',
            boss,
            registry,
          });
          throw new Error('force_rollback');
        }),
      ).rejects.toThrow('force_rollback');

      const afterRollbackJobs = await ownerPool.query('SELECT count(*)::int AS c FROM jobs');
      const afterRollbackQueue = await ownerPool.query('SELECT count(*)::int AS c FROM pgboss.job');
      expect(afterRollbackJobs.rows[0]!.c).toBe(0);
      expect(afterRollbackQueue.rows[0]!.c).toBe(0);

      const committed = await withTenant(appPool, ctx, async (client) => {
        return enqueueJob(client, ctx, {
          type: 'system.echo',
          payload: { durationMs: 10, steps: 1 },
          requestId: 'req-commit',
          boss,
          registry,
        });
      });

      const afterCommitJobs = await ownerPool.query('SELECT count(*)::int AS c FROM jobs');
      const afterCommitQueue = await ownerPool.query('SELECT count(*)::int AS c FROM pgboss.job');
      const auditRes = await ownerPool.query(
        `SELECT action, entity_id FROM audit_events WHERE entity_id = $1`,
        [committed.id],
      );
      expect(afterCommitJobs.rows[0]!.c).toBe(1);
      expect(afterCommitQueue.rows[0]!.c).toBe(1);
      expect(auditRes.rows[0]?.action).toBe('job.enqueued');
    } finally {
      await boss.stop({ graceful: false });
    }
  });

  it('b) system.echo transitions queued -> running -> succeeded with progress and result via GET /jobs/:id', async () => {
    const boss = createQueueClient(appUrl);
    await boss.start();
    const registry = createJobRegistry({ includeSystemTestJobs: true });
    const app = createApp({
      checkDb: async () => true,
      pool: appPool,
      disableIpRateLimit: true,
    });
    const session = await loginAs(app, 'analyst@acme.test');
    const ctx = { userId: session.userId, orgId: acmeId, role: 'analyst' as const };

    const enqueued = await withTenant(appPool, ctx, async (client) => {
      return enqueueJob(client, ctx, {
        type: 'system.echo',
        payload: { durationMs: 120, steps: 3, message: 'hello' },
        requestId: 'req-echo',
        boss,
        registry,
        progressTotal: 3,
      });
    });

    const initialRes = await request(app)
      .get(`/api/v1/orgs/${acmeId}/jobs/${enqueued.id}`)
      .set('Cookie', session.cookie);
    expect(initialRes.status).toBe(200);
    expect(initialRes.body.status).toBe('queued');

    const worker = await startWorker({
      pool: appPool,
      databaseUrl: appUrl,
      logger: createLogger('silent'),
      concurrency: 2,
      shutdownSeconds: 5,
      includeSystemTestJobs: true,
    });

    try {
      let finalBody: Record<string, unknown> | null = null;
      await pollUntil(async () => {
        const res = await request(app)
          .get(`/api/v1/orgs/${acmeId}/jobs/${enqueued.id}`)
          .set('Cookie', session.cookie);
        if (res.body.status === 'succeeded') {
          finalBody = res.body;
          return true;
        }
        return false;
      });

      expect(finalBody).toMatchObject({
        id: enqueued.id,
        type: 'system.echo',
        status: 'succeeded',
        progress: { done: 3, total: 3 },
        error: null,
        result: { echoed: 'hello' },
      });
    } finally {
      await worker.stop();
      await boss.stop({ graceful: false });
    }
  });

  it('c) system.fail handles retryable recovery and non-retryable immediate failure without stack traces', async () => {
    const boss = createQueueClient(appUrl);
    await boss.start();
    const registry = createJobRegistry({ includeSystemTestJobs: true });
    const app = createApp({
      checkDb: async () => true,
      pool: appPool,
      disableIpRateLimit: true,
    });
    const session = await loginAs(app, 'analyst@acme.test');
    const ctx = { userId: session.userId, orgId: acmeId, role: 'analyst' as const };

    const retryJob = await withTenant(appPool, ctx, async (client) => {
      return enqueueJob(client, ctx, {
        type: 'system.fail',
        payload: { mode: 'retryable', failTimes: 1 },
        requestId: 'req-retry',
        boss,
        registry,
      });
    });

    const nonRetryJob = await withTenant(appPool, ctx, async (client) => {
      return enqueueJob(client, ctx, {
        type: 'system.fail',
        payload: { mode: 'non_retryable' },
        requestId: 'req-nonretry',
        boss,
        registry,
      });
    });

    const worker = await startWorker({
      pool: appPool,
      databaseUrl: appUrl,
      logger: createLogger('silent'),
      concurrency: 2,
      shutdownSeconds: 5,
      includeSystemTestJobs: true,
    });

    try {
      await pollUntil(async () => {
        const r1 = await request(app)
          .get(`/api/v1/orgs/${acmeId}/jobs/${retryJob.id}`)
          .set('Cookie', session.cookie);
        const r2 = await request(app)
          .get(`/api/v1/orgs/${acmeId}/jobs/${nonRetryJob.id}`)
          .set('Cookie', session.cookie);
        return r1.body.status === 'succeeded' && r2.body.status === 'failed';
      }, 15_000);

      const retryRes = await request(app)
        .get(`/api/v1/orgs/${acmeId}/jobs/${retryJob.id}`)
        .set('Cookie', session.cookie);
      expect(retryRes.body.status).toBe('succeeded');
      expect(retryRes.body.result).toEqual({ recoveredOnAttempt: 2 });

      const nonRetryRes = await request(app)
        .get(`/api/v1/orgs/${acmeId}/jobs/${nonRetryJob.id}`)
        .set('Cookie', session.cookie);
      expect(nonRetryRes.body.status).toBe('failed');
      expect(nonRetryRes.body.error).toEqual({
        code: 'non_retryable_test_error',
        summary: 'Non-retryable test failure',
      });
      expect(JSON.stringify(nonRetryRes.body)).not.toContain('at ');
    } finally {
      await worker.stop();
      await boss.stop({ graceful: false });
    }
  }, 20_000);

  it('d) recovers a job left running by a crashed worker so it completes consistently', async () => {
    const boss = createQueueClient(appUrl);
    await boss.start();
    const ctx = {
      userId: userIds['analyst@acme.test']!,
      orgId: acmeId,
      role: 'analyst' as const,
    };
    const registry = createJobRegistry({ includeSystemTestJobs: true });

    const job = await withTenant(appPool, ctx, async (client) => {
      return enqueueJob(client, ctx, {
        type: 'system.echo',
        payload: { durationMs: 250, steps: 2, message: 'recovered' },
        requestId: 'req-crash',
        boss,
        registry,
      });
    });

    // Stop the enqueue client so worker2 is the sole supervisor.
    await boss.stop({ graceful: false });

    // Simulate a crashed worker that claimed the job, marked it running, and vanished
    // before completing, with its pgboss lease already expired.
    await ownerPool.query(
      `UPDATE jobs SET status = 'running', attempts = 1, started_at = now() WHERE id = $1`,
      [job.id],
    );
    await ownerPool.query(
      `UPDATE pgboss.job
       SET state = 'active',
           started_on = now() - interval '5 minutes',
           expire_seconds = 1
       WHERE name = 'system.echo'`,
    );

    const worker2 = await startWorker({
      pool: appPool,
      databaseUrl: appUrl,
      logger: createLogger('silent'),
      concurrency: 1,
      shutdownSeconds: 5,
      includeSystemTestJobs: true,
    });

    try {
      await pollUntil(async () => {
        const res = await ownerPool.query<{ status: string; attempts: number }>(
          'SELECT status, attempts FROM jobs WHERE id = $1',
          [job.id],
        );
        return res.rows[0]?.status === 'succeeded';
      }, 20_000);

      const finalRow = await ownerPool.query<{
        status: string;
        attempts: number;
        result: Record<string, unknown>;
      }>('SELECT status, attempts, result FROM jobs WHERE id = $1', [job.id]);
      expect(finalRow.rows[0]!.status).toBe('succeeded');
      expect(finalRow.rows[0]!.attempts).toBeGreaterThanOrEqual(2);
      expect(finalRow.rows[0]!.result).toMatchObject({ echoed: 'recovered' });
    } finally {
      await worker2.stop();
    }
  }, 25_000);

  it('e) graceful shutdown waits for the running job to finish', async () => {
    const boss = createQueueClient(appUrl);
    await boss.start();
    const registry = createJobRegistry({ includeSystemTestJobs: true });
    const ctx = {
      userId: userIds['analyst@acme.test']!,
      orgId: acmeId,
      role: 'analyst' as const,
    };

    const job = await withTenant(appPool, ctx, async (client) => {
      return enqueueJob(client, ctx, {
        type: 'system.echo',
        payload: { durationMs: 350, steps: 2, message: 'graceful' },
        requestId: 'req-graceful',
        boss,
        registry,
      });
    });

    const worker = await startWorker({
      pool: appPool,
      databaseUrl: appUrl,
      logger: createLogger('silent'),
      concurrency: 1,
      shutdownSeconds: 10,
      includeSystemTestJobs: true,
    });

    try {
      await pollUntil(async () => {
        const res = await ownerPool.query<{ status: string }>(
          'SELECT status FROM jobs WHERE id = $1',
          [job.id],
        );
        return res.rows[0]?.status === 'running';
      });

      await worker.stop();

      const afterStop = await ownerPool.query<{ status: string }>(
        'SELECT status FROM jobs WHERE id = $1',
        [job.id],
      );
      expect(afterStop.rows[0]?.status).toBe('succeeded');
    } finally {
      await boss.stop({ graceful: false });
    }
  });

  it('f) tenant isolation: cross-org GET returns 404, listJobs is scoped, and worker rejects tampered targetOrgId', async () => {
    const boss = createQueueClient(appUrl);
    await boss.start();
    const registry = createJobRegistry({ includeSystemTestJobs: true });

    const app = createApp({
      checkDb: async () => true,
      pool: appPool,
      disableIpRateLimit: true,
    });
    const acmeSession = await loginAs(app, 'analyst@acme.test');
    const northwindSession = await loginAs(app, 'admin@northwind.test');

    const acmeCtx = { userId: acmeSession.userId, orgId: acmeId, role: 'analyst' as const };
    const acmeJob = await withTenant(appPool, acmeCtx, async (client) => {
      return enqueueJob(client, acmeCtx, {
        type: 'system.echo',
        payload: { durationMs: 10, steps: 1, targetOrgId: northwindId },
        requestId: 'req-tamper',
        boss,
        registry,
      });
    });

    // Northwind user cannot GET Acme job
    const crossGet = await request(app)
      .get(`/api/v1/orgs/${northwindId}/jobs/${acmeJob.id}`)
      .set('Cookie', northwindSession.cookie);
    expect(crossGet.status).toBe(404);

    // Northwind listJobs never returns Acme job
    const crossList = await request(app)
      .get(`/api/v1/orgs/${northwindId}/jobs`)
      .set('Cookie', northwindSession.cookie);
    expect(crossList.status).toBe(200);
    expect(crossList.body.items).toEqual([]);

    // Worker re-enters Acme context and rejects tampered targetOrgId
    const worker = await startWorker({
      pool: appPool,
      databaseUrl: appUrl,
      logger: createLogger('silent'),
      concurrency: 1,
      shutdownSeconds: 5,
      includeSystemTestJobs: true,
    });

    try {
      await pollUntil(async () => {
        const res = await request(app)
          .get(`/api/v1/orgs/${acmeId}/jobs/${acmeJob.id}`)
          .set('Cookie', acmeSession.cookie);
        return res.body.status === 'failed';
      });

      const failedRes = await request(app)
        .get(`/api/v1/orgs/${acmeId}/jobs/${acmeJob.id}`)
        .set('Cookie', acmeSession.cookie);
      expect(failedRes.body.error.code).toBe('tenant_mismatch');
    } finally {
      await worker.stop();
      await boss.stop({ graceful: false });
    }
  });

  it('h) Idempotency-Key: replays same key+body, rejects key reuse with 422, deduplicates concurrent requests, isolates by user/org, skips 5xx', async () => {
    const boss = createQueueClient(appUrl);
    await boss.start();
    const registry = createJobRegistry({ includeSystemTestJobs: true });
    let executionCount = 0;

    const app = createApp({
      checkDb: async () => true,
      pool: appPool,
      disableIpRateLimit: true,
      mountTestRoutes: (expressApp) => {
        expressApp.post(
          '/api/v1/orgs/:orgId/test-jobs',
          requireSession({ pool: appPool, idleMinutes: 30 }),
          requireOrgMembership(appPool),
          csrfProtection(WEB_ORIGIN),
          idempotent(appPool, 'POST /api/v1/orgs/:orgId/test-jobs'),
          async (req, res, next) => {
            try {
              const body = (req.body ?? {}) as { fail500?: boolean; message?: string };
              if (body.fail500) {
                throw new Error('boom_500');
              }
              executionCount += 1;
              const tenant = req.tenant!;
              const run = async (client: Parameters<typeof enqueueJob>[0]) =>
                enqueueJob(client, tenant, {
                  type: 'system.echo',
                  payload: { durationMs: 10, steps: 1, message: body.message ?? 'ok' },
                  requestId: req.requestId,
                  boss,
                  registry,
                });
              const created = req.txClient
                ? await run(req.txClient)
                : await withTenant(appPool, tenant, run);
              res.status(201).json(created);
            } catch (err) {
              next(err);
            }
          },
        );
      },
    });

    try {
      const analyst = await loginAs(app, 'analyst@acme.test');
      const reviewer = await loginAs(app, 'reviewer@acme.test');
      const northwind = await loginAs(app, 'admin@northwind.test');

      // 1. First request
      const first = await request(app)
        .post(`/api/v1/orgs/${acmeId}/test-jobs`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .set('Idempotency-Key', 'key-1')
        .send({ message: 'alpha' });
      expect(first.status).toBe(201);
      expect(first.headers['idempotent-replayed']).toBeUndefined();
      expect(executionCount).toBe(1);

      // 2. Replay with same key & body (even different key order)
      const replay = await request(app)
        .post(`/api/v1/orgs/${acmeId}/test-jobs`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .set('Idempotency-Key', 'key-1')
        .send({ message: 'alpha' });
      expect(replay.status).toBe(201);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body.id).toBe(first.body.id);
      expect(executionCount).toBe(1);

      // 3. Same key with different body -> 422 idempotency_key_reuse
      const reuse = await request(app)
        .post(`/api/v1/orgs/${acmeId}/test-jobs`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .set('Idempotency-Key', 'key-1')
        .send({ message: 'beta' });
      expect(reuse.status).toBe(422);
      expect(reuse.body.code).toBe('idempotency_key_reuse');

      // 4. Different user or different org with same key are independent
      const otherUser = await request(app)
        .post(`/api/v1/orgs/${acmeId}/test-jobs`)
        .set('Cookie', reviewer.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', reviewer.csrfToken)
        .set('Idempotency-Key', 'key-1')
        .send({ message: 'alpha' });
      expect(otherUser.status).toBe(201);
      expect(otherUser.body.id).not.toBe(first.body.id);

      const otherOrg = await request(app)
        .post(`/api/v1/orgs/${northwindId}/test-jobs`)
        .set('Cookie', northwind.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', northwind.csrfToken)
        .set('Idempotency-Key', 'key-1')
        .send({ message: 'alpha' });
      expect(otherOrg.status).toBe(201);
      expect(otherOrg.body.id).not.toBe(first.body.id);

      // 5. Concurrent identical requests -> exactly one committed job
      const beforeConcurrent = executionCount;
      const [c1, c2] = await Promise.all([
        request(app)
          .post(`/api/v1/orgs/${acmeId}/test-jobs`)
          .set('Cookie', analyst.cookie)
          .set('Origin', WEB_ORIGIN)
          .set('X-CSRF-Token', analyst.csrfToken)
          .set('Idempotency-Key', 'key-concurrent')
          .send({ message: 'race' }),
        request(app)
          .post(`/api/v1/orgs/${acmeId}/test-jobs`)
          .set('Cookie', analyst.cookie)
          .set('Origin', WEB_ORIGIN)
          .set('X-CSRF-Token', analyst.csrfToken)
          .set('Idempotency-Key', 'key-concurrent')
          .send({ message: 'race' }),
      ]);
      expect(c1.status).toBe(201);
      expect(c2.status).toBe(201);
      expect(c1.body.id).toBe(c2.body.id);
      const jobsForRace = await ownerPool.query(
        `SELECT count(*)::int AS c FROM jobs WHERE org_id = $1 AND id = $2`,
        [acmeId, c1.body.id],
      );
      expect(jobsForRace.rows[0]!.c).toBe(1);
      expect(executionCount).toBeGreaterThanOrEqual(beforeConcurrent + 1);

      // 6. 5xx is not stored and can be retried with the same key
      const fail500 = await request(app)
        .post(`/api/v1/orgs/${acmeId}/test-jobs`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .set('Idempotency-Key', 'key-500')
        .send({ fail500: true });
      expect(fail500.status).toBe(500);

      const retryAfter500 = await request(app)
        .post(`/api/v1/orgs/${acmeId}/test-jobs`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .set('Idempotency-Key', 'key-500')
        .send({ fail500: false, message: 'recovered' });
      expect(retryAfter500.status).toBe(201);
      expect(retryAfter500.headers['idempotent-replayed']).toBeUndefined();
    } finally {
      await boss.stop({ graceful: false });
    }
  });

  it('i) reconly_app cannot DELETE or TRUNCATE jobs/idempotency_keys and RLS fails closed without app.org_id', async () => {
    await expect(appPool.query('DELETE FROM jobs')).rejects.toThrow(/permission denied/i);
    await expect(appPool.query('TRUNCATE jobs')).rejects.toThrow(/permission denied/i);
    await expect(appPool.query('DELETE FROM idempotency_keys')).rejects.toThrow(
      /permission denied/i,
    );
    await expect(appPool.query('TRUNCATE idempotency_keys')).rejects.toThrow(
      /permission denied/i,
    );

    const noOrgJobs = await appPool.query('SELECT id FROM jobs');
    const noOrgKeys = await appPool.query('SELECT id FROM idempotency_keys');
    expect(noOrgJobs.rows).toEqual([]);
    expect(noOrgKeys.rows).toEqual([]);
  });
});

