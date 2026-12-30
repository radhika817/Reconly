import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { Pool } from 'pg';
import pino from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import * as passwordService from '../modules/auth/password.service.js';
import { createQueueClient } from '../modules/jobs/jobs.queue.js';
import { LocalFileStore } from '../storage/file-store.js';
import { getTestDbConfig } from '../test/test-db.js';
import { startWorker, type WorkerHandle } from '../worker.js';

const WEB_ORIGIN = 'http://localhost:5173';
const TEST_PASSWORD = 'TestPassword123!';

describe('Dependency advisory regression tests (zod GHSA-mrhx-c7xc-m3w5 & csv-parse GHSA-8cw4-87c7-c6xx)', () => {
  const cfg = getTestDbConfig();
  let ownerPool: Pool;
  let appPool: Pool;
  let workerPool: Pool;
  let storageDir: string;
  let fileStore: LocalFileStore;
  let boss: ReturnType<typeof createQueueClient>;
  let worker: WorkerHandle;
  let orgId: string;
  let userId: string;
  let sourceId: string;

  beforeAll(async () => {
    ownerPool = new Pool({ connectionString: cfg.ownerTestUrl });
    appPool = new Pool({ connectionString: cfg.appTestUrl });
    workerPool = new Pool({ connectionString: cfg.appTestUrl });
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'reconly-adv-'));
    fileStore = new LocalFileStore(storageDir);
    boss = createQueueClient(cfg.appTestUrl);
    await boss.start();
    const silent = pino({ level: 'silent' }, new Writable({ write(_c, _e, cb) { cb(); } }));
    worker = await startWorker({
      pool: workerPool,
      databaseUrl: cfg.appTestUrl,
      fileStore,
      logger: silent,
      concurrency: 1,
      shutdownSeconds: 2,
      includeSystemTestJobs: false,
    });
  });

  afterAll(async () => {
    await worker.stop();
    await boss.stop();
    await appPool.end();
    await workerPool.end();
    await ownerPool.end();
    await rm(storageDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await ownerPool.query(
      'TRUNCATE ai_tool_calls, ai_messages, ai_sessions, exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
    );
    orgId = randomUUID();
    userId = randomUUID();
    sourceId = randomUUID();
    const pw = await passwordService.hashPassword(TEST_PASSWORD);
    await ownerPool.query(
      `INSERT INTO organizations (id, name, default_currency, timezone) VALUES ($1, 'Adv Org', 'INR', 'Asia/Kolkata')`,
      [orgId],
    );
    await ownerPool.query(
      `INSERT INTO users (id, email, display_name, password_hash, is_active) VALUES ($1, 'adv@test.local', 'Adv User', $2, true)`,
      [userId, pw],
    );
    await ownerPool.query(
      `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'admin')`,
      [orgId, userId],
    );
    await ownerPool.query(
      `INSERT INTO data_sources (id, org_id, kind, name, created_by) VALUES ($1, $2, 'gateway', 'Adv GW', $3)`,
      [sourceId, orgId, userId],
    );
  });

  it('zod GHSA-mrhx-c7xc-m3w5: rejects oversized collection request body with 413 in bounded time and memory', async () => {
    const app = createApp({
      checkDb: async () => true,
      pool: appPool,
      boss,
      disableIpRateLimit: true,
      env: {
        NODE_ENV: 'test',
        WEB_ORIGIN,
        SESSION_IDLE_MINUTES: 30,
        SESSION_ABSOLUTE_HOURS: 12,
        TRUST_PROXY: false,
        STORAGE_DIR: storageDir,
        MAX_UPLOAD_BYTES: 52_428_800,
        MAX_UPLOAD_LINES_HARD: 400_000,
      },
    });

    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', WEB_ORIGIN)
      .send({ email: 'adv@test.local', password: TEST_PASSWORD });
    const cookie = loginRes.headers['set-cookie'] as unknown as string[];
    const csrf = loginRes.body.csrfToken as string;

    // 50,000-item array (~350 KB > 100 KB express.json limit)
    const oversizedPayload = {
      config: {
        exactReference: { fields: Array.from({ length: 50_000 }, () => 'reference') },
      },
    };
    const heapBefore = process.memoryUsage().heapUsed;
    const t0 = performance.now();
    const res = await request(app)
      .post(`/api/v1/orgs/${orgId}/rule-sets`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .send(oversizedPayload);
    const elapsedMs = performance.now() - t0;
    const heapDeltaMb = (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);

    expect(res.status).toBe(413);
    expect(elapsedMs).toBeLessThan(1000);
    expect(heapDeltaMb).toBeLessThan(50);
  });

  it('csv-parse GHSA-8cw4-87c7-c6xx: previewing CSV with __proto__/constructor/prototype headers does not pollute Object.prototype', async () => {
    const app = createApp({
      checkDb: async () => true,
      pool: appPool,
      boss,
      disableIpRateLimit: true,
      env: {
        NODE_ENV: 'test',
        WEB_ORIGIN,
        SESSION_IDLE_MINUTES: 30,
        SESSION_ABSOLUTE_HOURS: 12,
        TRUST_PROXY: false,
        STORAGE_DIR: storageDir,
        MAX_UPLOAD_BYTES: 52_428_800,
        MAX_UPLOAD_LINES_HARD: 400_000,
      },
    });

    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', WEB_ORIGIN)
      .send({ email: 'adv@test.local', password: TEST_PASSWORD });
    const cookie = loginRes.headers['set-cookie'] as unknown as string[];
    const csrf = loginRes.body.csrfToken as string;

    const evilCsv = '__proto__,constructor,prototype,amount\npolluted,x,y,100.00\n';
    const up = await request(app)
      .post(`/api/v1/orgs/${orgId}/imports`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .field('sourceId', sourceId)
      .attach('file', Buffer.from(evilCsv, 'utf8'), 'proto.csv');
    expect(up.status).toBe(201);
    const batchId = up.body.batch.id as string;

    const deadline = Date.now() + 30_000;
    let status = 'uploaded';
    while (Date.now() < deadline) {
      const b = await request(app)
        .get(`/api/v1/orgs/${orgId}/imports/${batchId}`)
        .set('Cookie', cookie);
      status = b.body.status as string;
      if (status === 'previewed' || status === 'failed') break;
      await new Promise((r) => setTimeout(r, 50));
    }

    expect(status).toBe('previewed');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined();
  }, 30_000);
});

