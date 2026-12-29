import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeHeaderFingerprint } from '@reconly/shared';
import { parse as parseCsvSync } from 'csv-parse/sync';
import type { Express } from 'express';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Writable } from 'node:stream';
import pino from 'pino';
import { withTenant } from '../../db/tenant.js';
import { createApp } from '../../http/app.js';
import { LocalFileStore } from '../../storage/file-store.js';
import { getTestDbConfig } from '../../test/test-db.js';
import { startWorker, type WorkerHandle } from '../../worker.js';
import * as passwordService from '../auth/password.service.js';
import { createQueueClient } from '../jobs/jobs.queue.js';
import { createJobRegistry } from '../jobs/jobs.registry.js';
import { enqueueJob } from '../jobs/jobs.service.js';
import { handleImportPreviewJob } from './preview/preview-job.js';

const WEB_ORIGIN = 'http://localhost:5173';
const TEST_PASSWORD = 'TestPassword123!';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../../..');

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
  timeoutMs = 15_000,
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

describe('Import preview worker and endpoints integration (reconly_test)', () => {
  let ownerPool: Pool;
  let appPool: Pool;
  let appUrl: string;
  let boss: ReturnType<typeof createQueueClient>;
  let acmeId: string;
  let northwindId: string;
  let passwordHash: string;
  let storageDir: string;
  const userIds: Record<string, string> = {};

  beforeAll(async () => {
    const cfg = getTestDbConfig();
    ownerPool = new Pool({ connectionString: cfg.ownerTestUrl });
    appPool = new Pool({ connectionString: cfg.appTestUrl });
    appUrl = cfg.appTestUrl;
    boss = createQueueClient(cfg.appTestUrl);
    await boss.start();
    passwordHash = await passwordService.hashPassword(TEST_PASSWORD);
  });

  beforeEach(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'reconly-preview-test-'));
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

  async function cleanupStorage() {
    await rm(storageDir, { recursive: true, force: true });
  }

  afterAll(async () => {
    await boss.stop({ timeout: 2_000 }).catch(() => undefined);
    await appPool.end();
    await ownerPool.end();
  });

  function makeApp() {
    return createApp({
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
  }

  async function startTestWorker(logger?: pino.Logger): Promise<WorkerHandle> {
    return startWorker({
      pool: appPool,
      databaseUrl: appUrl,
      logger: logger ?? pino({ level: 'silent' }),
      concurrency: 1,
      shutdownSeconds: 5,
      includeSystemTestJobs: false,
      fileStore: new LocalFileStore(storageDir),
      previewMaxBytes: 1_048_576,
    });
  }

  async function createSource(
    app: Express,
    orgId: string,
    session: Awaited<ReturnType<typeof loginAs>>,
    kind: 'gateway' | 'bank',
    name: string,
  ): Promise<string> {
    const res = await request(app)
      .post(`/api/v1/orgs/${orgId}/sources`)
      .set('Cookie', session.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', session.csrfToken)
      .send({ kind, name });
    expect(res.status).toBe(201);
    return res.body.id as string;
  }

  it('h-j) previews all 3 sample CSVs accurately and verifies header rows and audit events without row content', async () => {
    const app = makeApp();
    const worker = await startTestWorker();

    try {
      const analyst = await loginAs(app, 'analyst@acme.test');
      const gwSourceId = await createSource(app, acmeId, analyst, 'gateway', 'GW A');
      const gwBSourceId = await createSource(app, acmeId, analyst, 'gateway', 'GW B');
      const bankSourceId = await createSource(app, acmeId, analyst, 'bank', 'Bank');

      const gwAPath = path.join(REPO_ROOT, 'samples/gateway-transactions.csv');
      const gwBPath = path.join(REPO_ROOT, 'samples/format-b/gateway-transactions.csv');
      const bankPath = path.join(REPO_ROOT, 'samples/bank-statement.csv');

      const gwARecords = parseCsvSync(await readFile(gwAPath, 'utf8')) as string[][];
      const gwBRecords = parseCsvSync(await readFile(gwBPath, 'utf8')) as string[][];
      const bankRecords = parseCsvSync(await readFile(bankPath, 'utf8')) as string[][];

      expect(gwARecords[0]?.[0]).toBe('txn_id');
      expect(gwBRecords[0]?.[0]).toBe('Transaction Id');
      expect(bankRecords[0]?.[0]).toBe('value_date');

      // Upload format A
      const upA = await request(app)
        .post(`/api/v1/orgs/${acmeId}/imports`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .field('sourceId', gwSourceId)
        .attach('file', gwAPath, { contentType: 'text/csv' });
      expect(upA.status).toBe(201);
      expect(upA.body.jobId).toBeTruthy();

      // Upload format B
      const upB = await request(app)
        .post(`/api/v1/orgs/${acmeId}/imports`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .field('sourceId', gwBSourceId)
        .attach('file', gwBPath, { contentType: 'text/csv' });
      expect(upB.status).toBe(201);

      // Upload bank statement
      const upBank = await request(app)
        .post(`/api/v1/orgs/${acmeId}/imports`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .field('sourceId', bankSourceId)
        .attach('file', bankPath, { contentType: 'text/csv' });
      expect(upBank.status).toBe(201);

      await pollUntil(async () => {
        const statuses = await Promise.all([
          request(app)
            .get(`/api/v1/orgs/${acmeId}/imports/${upA.body.batch.id}/preview`)
            .set('Cookie', analyst.cookie),
          request(app)
            .get(`/api/v1/orgs/${acmeId}/imports/${upB.body.batch.id}/preview`)
            .set('Cookie', analyst.cookie),
          request(app)
            .get(`/api/v1/orgs/${acmeId}/imports/${upBank.body.batch.id}/preview`)
            .set('Cookie', analyst.cookie),
        ]);
        return statuses.every((r) => r.body.status === 'previewed');
      });

      const prevA = (
        await request(app)
          .get(`/api/v1/orgs/${acmeId}/imports/${upA.body.batch.id}/preview`)
          .set('Cookie', analyst.cookie)
      ).body.preview;
      expect(prevA.encoding).toEqual({ name: 'utf-8', hasBom: false, assumed: false });
      expect(prevA.delimiter).toEqual({ name: 'comma', confidence: 'high' });
      expect(prevA.columns).toHaveLength(gwARecords[0]!.length);
      expect(prevA.previewRowCount).toBe(50);
      expect(prevA.headerFingerprint).toBe(computeHeaderFingerprint(gwARecords[0]!));

      const colsA = Object.fromEntries(prevA.columns.map((c: { name: string }) => [c.name, c]));
      expect(colsA.gross_amount.detectedType).toBe('decimal');
      expect(colsA.created_at).toMatchObject({
        detectedType: 'datetime',
        dateFormatCandidates: ['ISO-8601'],
      });
      expect(colsA.kind.detectedType).toBe('text');

      const prevB = (
        await request(app)
          .get(`/api/v1/orgs/${acmeId}/imports/${upB.body.batch.id}/preview`)
          .set('Cookie', analyst.cookie)
      ).body.preview;
      expect(prevB.headerFingerprint).not.toBe(prevA.headerFingerprint);
      expect(prevB.headerFingerprint).toBe(computeHeaderFingerprint(gwBRecords[0]!));
      const colsB = Object.fromEntries(prevB.columns.map((c: { name: string }) => [c.name, c]));
      expect(colsB.Amount.detectedType).toBe('integer');
      expect(colsB.Created).toMatchObject({
        detectedType: 'datetime',
        dateFormatCandidates: ['DD-MM-YYYY HH:mm'],
      });

      const prevBank = (
        await request(app)
          .get(`/api/v1/orgs/${acmeId}/imports/${upBank.body.batch.id}/preview`)
          .set('Cookie', analyst.cookie)
      ).body.preview;
      expect(prevBank.columns).toHaveLength(bankRecords[0]!.length);
      const bankSampleDates = bankRecords.slice(1, 51).map((r) => r[0]!);
      const allDaysLe12 = bankSampleDates.every((d) => Number.parseInt(d.slice(0, 2), 10) <= 12);
      const colsBank = Object.fromEntries(prevBank.columns.map((c: { name: string }) => [c.name, c]));
      expect(colsBank.value_date.detectedType).toBe('date');
      expect(colsBank.value_date.dateFormatCandidates).toEqual(
        allDaysLe12 ? ['DD/MM/YYYY', 'MM/DD/YYYY'] : ['DD/MM/YYYY'],
      );
      expect(colsBank.credit.detectedType).toBe('decimal');

      // Audit event import.previewed exists without row content
      const auditRes = await ownerPool.query<{ after: Record<string, unknown> }>(
        `SELECT after FROM audit_events WHERE entity_id = $1 AND action = 'import.previewed'`,
        [upA.body.batch.id],
      );
      expect(auditRes.rowCount).toBe(1);
      expect(auditRes.rows[0]!.after.headerFingerprint).toBe(prevA.headerFingerprint);
      expect(JSON.stringify(auditRes.rows[0]!.after)).not.toContain('TXN-');
    } finally {
      await worker.stop();
      await cleanupStorage();
    }
  }, 20_000);

  it('k) atomic enqueue: rolled-back upload tx leaves no batch, job, or queue row', async () => {
    const registry = createJobRegistry({ includeSystemTestJobs: false });
    const ctx = {
      userId: userIds['analyst@acme.test']!,
      orgId: acmeId,
      role: 'analyst' as const,
    };

    try {
      await expect(
        withTenant(appPool, ctx, async (client) => {
          await enqueueJob(client, ctx, {
            type: 'imports.preview',
            payload: { batchId: '00000000-0000-4000-8000-000000000001' },
            requestId: 'req-atomic-rollback',
            boss,
            registry,
          });
          throw new Error('force_rollback');
        }),
      ).rejects.toThrow('force_rollback');

      const jobsCount = await ownerPool.query('SELECT count(*)::int AS c FROM jobs');
      const queueCount = await ownerPool.query('SELECT count(*)::int AS c FROM pgboss.job');
      expect(jobsCount.rows[0]!.c).toBe(0);
      expect(queueCount.rows[0]!.c).toBe(0);
    } finally {
      await cleanupStorage();
    }
  });

  it('l) re-preview is idempotent (no duplicate audit), mapped state is a no-op, and POST /preview returns 409 on mapped', async () => {
    const app = makeApp();
    const worker = await startTestWorker();

    try {
      const analyst = await loginAs(app, 'analyst@acme.test');
      const sourceId = await createSource(app, acmeId, analyst, 'gateway', 'GW Re');
      const csvPath = path.join(REPO_ROOT, 'samples/gateway-transactions.csv');

      const up = await request(app)
        .post(`/api/v1/orgs/${acmeId}/imports`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .field('sourceId', sourceId)
        .attach('file', csvPath, { contentType: 'text/csv' });
      expect(up.status).toBe(201);
      const batchId = up.body.batch.id as string;

      await pollUntil(async () => {
        const res = await request(app)
          .get(`/api/v1/orgs/${acmeId}/imports/${batchId}/preview`)
          .set('Cookie', analyst.cookie);
        return res.body.status === 'previewed';
      });

      const firstPreview = (
        await request(app)
          .get(`/api/v1/orgs/${acmeId}/imports/${batchId}/preview`)
          .set('Cookie', analyst.cookie)
      ).body.preview;

      // Re-trigger preview on previewed batch
      const reTrigger = await request(app)
        .post(`/api/v1/orgs/${acmeId}/imports/${batchId}/preview`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken);
      expect(reTrigger.status).toBe(202);
      const secondJobId = reTrigger.body.jobId as string;

      await pollUntil(async () => {
        const j = await request(app)
          .get(`/api/v1/orgs/${acmeId}/jobs/${secondJobId}`)
          .set('Cookie', analyst.cookie);
        return j.body.status === 'succeeded';
      });

      const secondPreview = (
        await request(app)
          .get(`/api/v1/orgs/${acmeId}/imports/${batchId}/preview`)
          .set('Cookie', analyst.cookie)
      ).body.preview;
      expect(secondPreview).toEqual(firstPreview);

      const audits = await ownerPool.query(
        `SELECT count(*)::int AS c FROM audit_events WHERE entity_id = $1 AND action = 'import.previewed'`,
        [batchId],
      );
      expect(audits.rows[0]!.c).toBe(1);

      // Move status to mapped directly via owner SQL
      await ownerPool.query(`UPDATE import_batches SET status = 'mapped' WHERE id = $1`, [batchId]);

      const conflictRes = await request(app)
        .post(`/api/v1/orgs/${acmeId}/imports/${batchId}/preview`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken);
      expect(conflictRes.status).toBe(409);
      expect(conflictRes.body.code).toBe('import_state_invalid');

      // Direct handler invocation on mapped batch is a no-op
      const noOpResult = await handleImportPreviewJob(
        { pool: appPool, fileStore: new LocalFileStore(storageDir), previewMaxBytes: 1_048_576 },
        {
          job: {
            id: '00000000-0000-4000-8000-000000000001',
            orgId: acmeId,
            type: 'imports.preview',
            attempts: 1,
            requestId: 'req-noop',
            createdBy: analyst.userId,
          },
          ctx: { userId: analyst.userId, orgId: acmeId, role: 'analyst' },
          log: pino({ level: 'silent' }),
          setProgress: async () => undefined,
          isCancelled: async () => false,
        },
        { orgId: acmeId, userId: analyst.userId, batchId },
      );
      expect(noOpResult).toEqual({ skipped: true, status: 'mapped' });
    } finally {
      await worker.stop();
      await cleanupStorage();
    }
  }, 20_000);

  it('m) missing stored file marks batch failed (storage_file_missing) and restoring file + POST /preview recovers it', async () => {
    const app = makeApp();
    const analyst = await loginAs(app, 'analyst@acme.test');
    const sourceId = await createSource(app, acmeId, analyst, 'gateway', 'GW Missing');

    // Upload before starting worker so we can delete the file before the job runs
    const up = await request(app)
      .post(`/api/v1/orgs/${acmeId}/imports`)
      .set('Cookie', analyst.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', analyst.csrfToken)
      .field('sourceId', sourceId)
      .attach('file', Buffer.from('a,b\n1,2\n', 'utf8'), {
        filename: 'test.csv',
        contentType: 'text/csv',
      });
    expect(up.status).toBe(201);
    const batchId = up.body.batch.id as string;
    const jobId = up.body.jobId as string;

    const keyRes = await ownerPool.query<{ storage_key: string }>(
      `SELECT storage_key FROM import_batches WHERE id = $1`,
      [batchId],
    );
    const fullPath = path.join(storageDir, keyRes.rows[0]!.storage_key);
    await unlink(fullPath);

    const worker = await startTestWorker();
    try {
      await pollUntil(async () => {
        const j = await request(app)
          .get(`/api/v1/orgs/${acmeId}/jobs/${jobId}`)
          .set('Cookie', analyst.cookie);
        return j.body.status === 'failed';
      });

      const failedBatch = await request(app)
        .get(`/api/v1/orgs/${acmeId}/imports/${batchId}`)
        .set('Cookie', analyst.cookie);
      expect(failedBatch.body.status).toBe('failed');
      expect(failedBatch.body.failure).toEqual({
        code: 'storage_file_missing',
        message: 'Stored upload file is missing',
      });

      // Restore file and re-trigger preview
      await writeFile(fullPath, 'a,b\n1,2\n', { mode: 0o600 });
      const reTrigger = await request(app)
        .post(`/api/v1/orgs/${acmeId}/imports/${batchId}/preview`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken);
      expect(reTrigger.status).toBe(202);

      await pollUntil(async () => {
        const b = await request(app)
          .get(`/api/v1/orgs/${acmeId}/imports/${batchId}`)
          .set('Cookie', analyst.cookie);
        return b.body.status === 'previewed';
      });

      const recovered = await request(app)
        .get(`/api/v1/orgs/${acmeId}/imports/${batchId}`)
        .set('Cookie', analyst.cookie);
      expect(recovered.body.failure).toBeNull();
    } finally {
      await worker.stop();
      await cleanupStorage();
    }
  }, 20_000);

  it('n) handles ragged rows (previewed with warnings) and >200 columns (failed too_many_columns)', async () => {
    const app = makeApp();
    const worker = await startTestWorker();

    try {
      const analyst = await loginAs(app, 'analyst@acme.test');
      const sourceId = await createSource(app, acmeId, analyst, 'gateway', 'GW Edge');

      const upRagged = await request(app)
        .post(`/api/v1/orgs/${acmeId}/imports`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .field('sourceId', sourceId)
        .attach('file', Buffer.from('a,b,c\n1,2\n4,5,6\n', 'utf8'), {
          filename: 'ragged.csv',
          contentType: 'text/csv',
        });
      expect(upRagged.status).toBe(201);

      const wideHeader = Array.from({ length: 250 }, (_, i) => `col_${i}`).join(',');
      const upWide = await request(app)
        .post(`/api/v1/orgs/${acmeId}/imports`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .field('sourceId', sourceId)
        .attach('file', Buffer.from(`${wideHeader}\n1,2\n`, 'utf8'), {
          filename: 'wide.csv',
          contentType: 'text/csv',
        });
      expect(upWide.status).toBe(201);

      await pollUntil(async () => {
        const b1 = await request(app)
          .get(`/api/v1/orgs/${acmeId}/imports/${upRagged.body.batch.id}`)
          .set('Cookie', analyst.cookie);
        const b2 = await request(app)
          .get(`/api/v1/orgs/${acmeId}/imports/${upWide.body.batch.id}`)
          .set('Cookie', analyst.cookie);
        return b1.body.status === 'previewed' && b2.body.status === 'failed';
      });

      const prevRagged = await request(app)
        .get(`/api/v1/orgs/${acmeId}/imports/${upRagged.body.batch.id}/preview`)
        .set('Cookie', analyst.cookie);
      expect(
        prevRagged.body.preview.warnings.some(
          (w: { code: string }) => w.code === 'ragged_row',
        ),
      ).toBe(true);

      const wideBatch = await request(app)
        .get(`/api/v1/orgs/${acmeId}/imports/${upWide.body.batch.id}`)
        .set('Cookie', analyst.cookie);
      expect(wideBatch.body.failure.code).toBe('too_many_columns');
    } finally {
      await worker.stop();
      await cleanupStorage();
    }
  }, 20_000);

  it('o-p) enforces tenant isolation and prevents cell content leakage across jobs, pgboss, audit, and logs', async () => {
    const app = makeApp();
    const logLines: string[] = [];
    const logStream = new Writable({
      write(chunk, _enc, cb) {
        logLines.push(chunk.toString('utf8'));
        cb();
      },
    });
    const capturedLogger = pino({ level: 'debug' }, logStream);
    const worker = await startTestWorker(capturedLogger);

    try {
      const analyst = await loginAs(app, 'analyst@acme.test');
      const northwindAdmin = await loginAs(app, 'admin@northwind.test');
      const sourceId = await createSource(app, acmeId, analyst, 'gateway', 'GW Secret');
      const marker = 'LEAK_MARKER_9918273645';

      const up = await request(app)
        .post(`/api/v1/orgs/${acmeId}/imports`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .field('sourceId', sourceId)
        .attach('file', Buffer.from(`id,note\n1,${marker}\n`, 'utf8'), {
          filename: 'leak.csv',
          contentType: 'text/csv',
        });
      expect(up.status).toBe(201);
      const batchId = up.body.batch.id as string;
      const jobId = up.body.jobId as string;

      await pollUntil(async () => {
        const j = await request(app)
          .get(`/api/v1/orgs/${acmeId}/jobs/${jobId}`)
          .set('Cookie', analyst.cookie);
        return j.body.status === 'succeeded';
      });

      // Cross-org GET preview returns 404
      const crossOrgGet = await request(app)
        .get(`/api/v1/orgs/${northwindId}/imports/${batchId}/preview`)
        .set('Cookie', northwindAdmin.cookie);
      expect(crossOrgGet.status).toBe(404);

      // Tampered orgId in handler fails closed
      await expect(
        handleImportPreviewJob(
          { pool: appPool, fileStore: new LocalFileStore(storageDir), previewMaxBytes: 1_048_576 },
          {
            job: {
              id: jobId,
              orgId: northwindId,
              type: 'imports.preview',
              attempts: 1,
              requestId: 'req-tamper',
              createdBy: northwindAdmin.userId,
            },
            ctx: { userId: northwindAdmin.userId, orgId: northwindId, role: 'admin' },
            log: pino({ level: 'silent' }),
            setProgress: async () => undefined,
            isCancelled: async () => false,
          },
          { orgId: acmeId, userId: analyst.userId, batchId },
        ),
      ).rejects.toThrow(/Payload organization does not match/);

      // Assert marker never leaked into jobs, pgboss.job, audit_events, or captured logs
      const jobsRow = await ownerPool.query(
        `SELECT result, error_summary FROM jobs WHERE id = $1`,
        [jobId],
      );
      expect(JSON.stringify(jobsRow.rows)).not.toContain(marker);

      const pgbossRows = await ownerPool.query(`SELECT data, output FROM pgboss.job`);
      expect(JSON.stringify(pgbossRows.rows)).not.toContain(marker);

      const auditRows = await ownerPool.query(
        `SELECT before, after FROM audit_events WHERE entity_id = $1`,
        [batchId],
      );
      expect(JSON.stringify(auditRows.rows)).not.toContain(marker);

      expect(logLines.join('\n')).not.toContain(marker);
    } finally {
      await worker.stop();
      await cleanupStorage();
    }
  }, 20_000);
});

