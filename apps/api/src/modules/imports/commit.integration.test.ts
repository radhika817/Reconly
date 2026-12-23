import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { mappingProfileSchema, type MappingProfile } from '@reconly/shared';
import type { Express } from 'express';
import { Pool } from 'pg';
import pino from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../http/app.js';
import { LocalFileStore } from '../../storage/file-store.js';
import { getTestDbConfig } from '../../test/test-db.js';
import { startWorker, type WorkerHandle } from '../../worker.js';
import * as passwordService from '../auth/password.service.js';
import { createQueueClient } from '../jobs/jobs.queue.js';
import { handleImportCommitJob } from './commit/commit-job.js';

const WEB_ORIGIN = 'http://localhost:5173';
const TEST_PASSWORD = 'TestPassword123!';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../../..');

const FORMAT_A_PROFILE: MappingProfile = mappingProfileSchema.parse({
  schemaVersion: 1,
  sourceKind: 'gateway',
  fields: {
    externalId: { column: 'txn_id' },
    reference: { column: 'reference' },
    referenceAlt: { column: 'order_ref' },
    settlementId: { column: 'settlement_id' },
    description: { column: 'description' },
    status: { column: 'status' },
    kind: { column: 'kind' },
  },
  referenceOptions: { trim: true, uppercase: true, stripPrefixes: [] },
  amount: {
    mode: 'gross_fee_tax_net',
    grossColumn: 'gross_amount',
    feeColumn: 'fee',
    taxColumn: 'tax',
    netColumn: 'net_amount',
    unit: 'major_decimal',
    grouping: 'none',
    stripSymbols: [],
  },
  currency: { column: 'currency' },
  direction: { source: 'kind' },
  kindMap: {
    payment: 'payment',
    refund: 'refund',
    chargeback: 'chargeback',
    settlement: 'settlement',
  },
  dates: {
    timezone: 'Asia/Kolkata',
    occurredAt: { column: 'created_at', format: 'ISO8601' },
  },
});

const FORMAT_B_PROFILE: MappingProfile = mappingProfileSchema.parse({
  schemaVersion: 1,
  sourceKind: 'gateway',
  fields: {
    externalId: { column: 'Transaction Id' },
    reference: { column: 'Payment Ref' },
    settlementId: { column: 'Settlement Batch' },
    description: { column: 'Notes' },
    kind: { column: 'Type' },
  },
  referenceOptions: { trim: true, uppercase: true, stripPrefixes: [] },
  amount: {
    mode: 'gross_fee_tax_net',
    grossColumn: 'Amount',
    feeColumn: 'Fee',
    taxColumn: 'GST',
    netColumn: 'Net',
    unit: 'minor_integer',
    grouping: 'none',
    stripSymbols: [],
  },
  currency: { column: 'Currency Code' },
  direction: { source: 'kind' },
  kindMap: {
    payment: 'payment',
    refund: 'refund',
    chargeback: 'chargeback',
    settlement: 'settlement',
  },
  dates: {
    timezone: 'Asia/Kolkata',
    occurredAt: { column: 'Created', format: 'DD-MM-YYYY HH:mm' },
  },
});

const BANK_PROFILE: MappingProfile = mappingProfileSchema.parse({
  schemaVersion: 1,
  sourceKind: 'bank',
  fields: {
    externalId: { column: 'utr' },
    reference: { column: 'reference' },
    description: { column: 'narration' },
  },
  referenceOptions: { trim: true, uppercase: true, stripPrefixes: [] },
  amount: {
    mode: 'debit_credit',
    debitColumn: 'debit',
    creditColumn: 'credit',
    unit: 'major_decimal',
    grouping: 'auto',
    stripSymbols: [],
  },
  currency: { fixed: 'INR' },
  direction: { source: 'debit_credit' },
  dates: {
    timezone: 'Asia/Kolkata',
    valueDate: { column: 'value_date', format: 'DD/MM/YYYY' },
  },
});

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
  timeoutMs = 25_000,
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

describe('Idempotent import commit (raw_records & transactions) integration (reconly_test)', () => {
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
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'reconly-commit-test-'));
    await ownerPool.query(
      'TRUNCATE transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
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

    for (const email of ['analyst@acme.test', 'admin@northwind.test']) {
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
       VALUES ($1, $3, 'analyst'),
              ($2, $4, 'admin')`,
      [userIds['analyst@acme.test'], userIds['admin@northwind.test'], acmeId, northwindId],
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
      concurrency: 2,
      shutdownSeconds: 5,
      includeSystemTestJobs: false,
      fileStore: new LocalFileStore(storageDir),
      previewMaxBytes: 1_048_576,
      maxImportRows: 200_000,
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

  async function uploadThroughValidated(
    app: Express,
    session: Awaited<ReturnType<typeof loginAs>>,
    sourceId: string,
    fileArg: string | Buffer,
    profile: MappingProfile,
    filename = 'data.csv',
  ): Promise<{ batchId: string; version: number }> {
    const req = request(app)
      .post(`/api/v1/orgs/${acmeId}/imports`)
      .set('Cookie', session.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', session.csrfToken)
      .field('sourceId', sourceId);
    const up =
      typeof fileArg === 'string'
        ? await req.attach('file', fileArg, { contentType: 'text/csv' })
        : await req.attach('file', fileArg, { filename, contentType: 'text/csv' });
    expect(up.status).toBe(201);
    const batchId = up.body.batch.id as string;

    await pollUntil(async () => {
      const b = await request(app)
        .get(`/api/v1/orgs/${acmeId}/imports/${batchId}`)
        .set('Cookie', session.cookie);
      return b.body.status === 'previewed';
    });

    const bInfo = await request(app)
      .get(`/api/v1/orgs/${acmeId}/imports/${batchId}`)
      .set('Cookie', session.cookie);

    const putMap = await request(app)
      .put(`/api/v1/orgs/${acmeId}/imports/${batchId}/mapping`)
      .set('Cookie', session.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', session.csrfToken)
      .set('If-Match', String(bInfo.body.version))
      .send({ profile, saveAsProfile: true });
    expect(putMap.status).toBe(200);

    const valTrigger = await request(app)
      .post(`/api/v1/orgs/${acmeId}/imports/${batchId}/validate`)
      .set('Cookie', session.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', session.csrfToken);
    expect(valTrigger.status).toBe(202);

    await pollUntil(async () => {
      const b = await request(app)
        .get(`/api/v1/orgs/${acmeId}/imports/${batchId}`)
        .set('Cookie', session.cookie);
      return b.body.status === 'validated';
    });

    const finalInfo = await request(app)
      .get(`/api/v1/orgs/${acmeId}/imports/${batchId}`)
      .set('Cookie', session.cookie);
    return { batchId, version: finalInfo.body.version as number };
  }

  async function commitBatch(
    app: Express,
    session: Awaited<ReturnType<typeof loginAs>>,
    batchId: string,
    version: number,
  ) {
    const trig = await request(app)
      .post(`/api/v1/orgs/${acmeId}/imports/${batchId}/commit`)
      .set('Cookie', session.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', session.csrfToken)
      .set('If-Match', String(version));
    expect(trig.status).toBe(202);
    const jobId = trig.body.jobId as string;

    await pollUntil(async () => {
      const j = await request(app)
        .get(`/api/v1/orgs/${acmeId}/jobs/${jobId}`)
        .set('Cookie', session.cookie);
      return j.body.status === 'succeeded' || j.body.status === 'failed';
    });

    const b = await request(app)
      .get(`/api/v1/orgs/${acmeId}/imports/${batchId}`)
      .set('Cookie', session.cookie);
    const j = await request(app)
      .get(`/api/v1/orgs/${acmeId}/jobs/${jobId}`)
      .set('Cookie', session.cookie);
    return { batch: b.body, job: j.body };
  }

  it('commits all 3 sample files matching ground truth, Format A = Format B, and settlement/payment balances', async () => {
    const app = makeApp();
    const worker = await startTestWorker();

    try {
      const analyst = await loginAs(app, 'analyst@acme.test');
      const srcA = await createSource(app, acmeId, analyst, 'gateway', 'Commit GW A');
      const srcB = await createSource(app, acmeId, analyst, 'gateway', 'Commit GW B');
      const srcBank = await createSource(app, acmeId, analyst, 'bank', 'Commit Bank');

      const vA = await uploadThroughValidated(
        app,
        analyst,
        srcA,
        path.join(REPO_ROOT, 'samples/gateway-transactions.csv'),
        FORMAT_A_PROFILE,
      );
      const vB = await uploadThroughValidated(
        app,
        analyst,
        srcB,
        path.join(REPO_ROOT, 'samples/format-b/gateway-transactions.csv'),
        FORMAT_B_PROFILE,
      );
      const vBank = await uploadThroughValidated(
        app,
        analyst,
        srcBank,
        path.join(REPO_ROOT, 'samples/bank-statement.csv'),
        BANK_PROFILE,
      );

      const cA = await commitBatch(app, analyst, vA.batchId, vA.version);
      const cB = await commitBatch(app, analyst, vB.batchId, vB.version);
      const cBank = await commitBatch(app, analyst, vBank.batchId, vBank.version);

      expect(cA.batch.status).toBe('committed');
      expect(cA.batch.committedRowCount).toBe(315);
      expect(cA.batch.skippedRejectedCount).toBe(5);
      expect(cA.batch.skippedExistingCount).toBe(0);

      expect(cB.batch.status).toBe('committed');
      expect(cB.batch.committedRowCount).toBe(315);
      expect(cB.batch.skippedRejectedCount).toBe(5);

      expect(cBank.batch.status).toBe('committed');
      expect(cBank.batch.committedRowCount).toBe(277);
      expect(cBank.batch.skippedRejectedCount).toBe(0);

      // Format A and Format B produce identical transactions per external_id
      const txA = await ownerPool.query<{
        external_id: string;
        kind: string;
        direction: string;
        reference: string | null;
        settlement_id: string | null;
        amount_minor: string;
        gross_minor: string | null;
        fee_minor: string | null;
        tax_minor: string | null;
        net_minor: string | null;
        occurred_at: Date;
      }>(
        `SELECT external_id, kind, direction, reference, settlement_id,
                amount_minor::text, gross_minor::text, fee_minor::text, tax_minor::text, net_minor::text, occurred_at
         FROM transactions WHERE batch_id = $1 ORDER BY external_id`,
        [vA.batchId],
      );
      const txB = await ownerPool.query<typeof txA.rows[number]>(
        `SELECT external_id, kind, direction, reference, settlement_id,
                amount_minor::text, gross_minor::text, fee_minor::text, tax_minor::text, net_minor::text, occurred_at
         FROM transactions WHERE batch_id = $1 ORDER BY external_id`,
        [vB.batchId],
      );

      expect(txA.rows).toHaveLength(315);
      expect(txB.rows).toHaveLength(315);
      for (let i = 0; i < txA.rows.length; i++) {
        const a = txA.rows[i]!;
        const b = txB.rows[i]!;
        expect(b.external_id).toBe(a.external_id);
        expect(b.kind).toBe(a.kind);
        expect(b.direction).toBe(a.direction);
        expect(b.reference).toBe(a.reference);
        expect(b.amount_minor).toBe(a.amount_minor);
        expect(b.occurred_at.toISOString()).toBe(a.occurred_at.toISOString());
        expect(BigInt(a.amount_minor) > 0n).toBe(true);
        if (a.kind === 'payment') {
          expect(BigInt(a.net_minor!)).toBe(
            BigInt(a.gross_minor!) - BigInt(a.fee_minor!) - BigInt(a.tax_minor!),
          );
        }
      }

      // Check batch_settlement nets equal sum of member payments' nets
      const gt = JSON.parse(
        await readFile(path.join(REPO_ROOT, 'samples/ground-truth.json'), 'utf8'),
      ) as Array<{ scenario: string; gatewayRowIds: string[] }>;
      const byExt = new Map(txA.rows.map((r) => [r.external_id, r]));
      for (const entry of gt) {
        if (entry.scenario === 'batch_settlement') {
          let sumPay = 0n;
          let setNet = 0n;
          for (const id of entry.gatewayRowIds) {
            const row = byExt.get(id)!;
            if (row.kind === 'settlement') setNet = BigInt(row.net_minor!);
            else sumPay += BigInt(row.net_minor!);
          }
          expect(setNet).toBe(sumPay);
        }
      }
    } finally {
      await worker.stop();
      await cleanupStorage();
    }
  }, 45_000);

  it('row-level idempotency: overlapping file skips 10 existing rows; concurrent overlapping commits store each row once', async () => {
    const app = makeApp();
    const worker = await startTestWorker();

    try {
      const analyst = await loginAs(app, 'analyst@acme.test');
      const src = await createSource(app, acmeId, analyst, 'bank', 'Bank Overlap');

      const header = 'value_date,utr,reference,narration,debit,credit';
      const rows1 = Array.from({ length: 15 }, (_, i) =>
        `10/03/2026,UTR-${i + 1},REF-${i + 1},Desc ${i + 1},,${(i + 1) * 10}.00`,
      );
      const rows2 = [
        ...rows1.slice(0, 10),
        ...Array.from({ length: 5 }, (_, i) =>
          `11/03/2026,UTR-NEW-${i + 1},REF-NEW-${i + 1},New ${i + 1},,${(i + 1) * 20}.00`,
        ),
      ];

      const v1 = await uploadThroughValidated(
        app,
        analyst,
        src,
        Buffer.from([header, ...rows1].join('\n'), 'utf8'),
        BANK_PROFILE,
        'f1.csv',
      );
      const c1 = await commitBatch(app, analyst, v1.batchId, v1.version);
      expect(c1.batch.committedRowCount).toBe(15);

      // Re-running direct handler on committed batch is a no-op
      const noOp = await handleImportCommitJob(
        { pool: appPool, fileStore: new LocalFileStore(storageDir) },
        {
          job: {
            id: '00000000-0000-4000-8000-000000000001',
            orgId: acmeId,
            type: 'imports.commit',
            attempts: 1,
            requestId: 'req-noop',
            createdBy: analyst.userId,
          },
          ctx: { userId: analyst.userId, orgId: acmeId, role: 'analyst' },
          log: pino({ level: 'silent' }),
          setProgress: async () => undefined,
          isCancelled: async () => false,
        },
        { orgId: acmeId, userId: analyst.userId, batchId: v1.batchId },
      );
      expect(noOp).toEqual({ skipped: true, status: 'committed' });

      const v2 = await uploadThroughValidated(
        app,
        analyst,
        src,
        Buffer.from([header, ...rows2].join('\n'), 'utf8'),
        BANK_PROFILE,
        'f2.csv',
      );
      const c2 = await commitBatch(app, analyst, v2.batchId, v2.version);
      expect(c2.batch.committedRowCount).toBe(5);
      expect(c2.batch.skippedExistingCount).toBe(10);

      // Concurrent overlapping commits on another source
      const srcConc = await createSource(app, acmeId, analyst, 'bank', 'Bank Concurrent');
      const concA = Array.from({ length: 10 }, (_, i) =>
        `12/03/2026,CUTR-${i + 1},CREF-${i + 1},C ${i + 1},,${(i + 1) * 15}.00`,
      );
      const concB = [
        ...concA.slice(0, 6),
        ...Array.from({ length: 4 }, (_, i) =>
          `12/03/2026,CUTR-B-${i + 1},CREF-B-${i + 1},CB ${i + 1},,${(i + 1) * 25}.00`,
        ),
      ];
      const va = await uploadThroughValidated(app, analyst, srcConc, Buffer.from([header, ...concA].join('\n'), 'utf8'), BANK_PROFILE, 'ca.csv');
      const vb = await uploadThroughValidated(app, analyst, srcConc, Buffer.from([header, ...concB].join('\n'), 'utf8'), BANK_PROFILE, 'cb.csv');

      const [ca, cb] = await Promise.all([
        commitBatch(app, analyst, va.batchId, va.version),
        commitBatch(app, analyst, vb.batchId, vb.version),
      ]);
      expect(ca.batch.status).toBe('committed');
      expect(cb.batch.status).toBe('committed');
      expect((ca.batch.committedRowCount as number) + (cb.batch.committedRowCount as number)).toBe(14);

      const txCount = await ownerPool.query(
        `SELECT count(*)::int AS c FROM transactions WHERE source_id = $1`,
        [srcConc],
      );
      expect(txCount.rows[0]!.c).toBe(14);
    } finally {
      await worker.stop();
      await cleanupStorage();
    }
  }, 40_000);

  it('atomicity, RLS/append-only enforcement, and zero leakage', async () => {
    const app = makeApp();
    const logLines: string[] = [];
    const logStream = new Writable({
      write(chunk, _enc, cb) {
        logLines.push(chunk.toString('utf8'));
        cb();
      },
    });
    const worker = await startTestWorker(pino({ level: 'debug' }, logStream));

    try {
      const analyst = await loginAs(app, 'analyst@acme.test');
      const northwindAdmin = await loginAs(app, 'admin@northwind.test');
      const src = await createSource(app, acmeId, analyst, 'bank', 'Bank Atomicity');

      const marker = 'COMMIT_SECRET_MARKER_554433';
      const header = 'value_date,utr,reference,narration,debit,credit';
      const rows = Array.from({ length: 1100 }, (_, i) =>
        `10/03/2026,AUTR-${i + 1},AREF-${i + 1},${marker}-${i + 1},,${(i + 1) * 10}.00`,
      );

      const v = await uploadThroughValidated(
        app,
        analyst,
        src,
        Buffer.from([header, ...rows].join('\n'), 'utf8'),
        BANK_PROFILE,
        'atom.csv',
      );

      // Force failure after chunk 1 (1000 rows) is flushed -> rolls back everything
      await expect(
        handleImportCommitJob(
          {
            pool: appPool,
            fileStore: new LocalFileStore(storageDir),
            onChunkFlushed: (chunkNum) => {
              if (chunkNum === 1) {
                throw new Error('simulated_mid_commit_failure');
              }
            },
          },
          {
            job: {
              id: '00000000-0000-4000-8000-000000000002',
              orgId: acmeId,
              type: 'imports.commit',
              attempts: 1,
              requestId: 'req-atom-fail',
              createdBy: analyst.userId,
            },
            ctx: { userId: analyst.userId, orgId: acmeId, role: 'analyst' },
            log: pino({ level: 'silent' }),
            setProgress: async () => undefined,
            isCancelled: async () => false,
          },
          { orgId: acmeId, userId: analyst.userId, batchId: v.batchId },
        ),
      ).rejects.toThrow('simulated_mid_commit_failure');

      const rawCountAfterFail = await ownerPool.query(`SELECT count(*)::int AS c FROM raw_records`);
      const txCountAfterFail = await ownerPool.query(`SELECT count(*)::int AS c FROM transactions`);
      expect(rawCountAfterFail.rows[0]!.c).toBe(0);
      expect(txCountAfterFail.rows[0]!.c).toBe(0);

      // Retry succeeds
      const committed = await commitBatch(app, analyst, v.batchId, v.version);
      expect(committed.batch.status).toBe('committed');
      expect(committed.batch.committedRowCount).toBe(1100);

      // RLS fail-closed & append-only for reconly_app
      expect((await appPool.query(`SELECT id FROM raw_records`)).rowCount).toBe(0);
      expect((await appPool.query(`SELECT id FROM transactions`)).rowCount).toBe(0);
      await expect(appPool.query(`UPDATE raw_records SET row_number = 9`)).rejects.toThrow(/permission denied/i);
      await expect(appPool.query(`DELETE FROM raw_records`)).rejects.toThrow(/permission denied/i);
      await expect(appPool.query(`TRUNCATE raw_records`)).rejects.toThrow(/permission denied/i);
      await expect(appPool.query(`UPDATE transactions SET status = 'x'`)).rejects.toThrow(/permission denied/i);
      await expect(appPool.query(`DELETE FROM transactions`)).rejects.toThrow(/permission denied/i);
      await expect(appPool.query(`TRUNCATE transactions`)).rejects.toThrow(/permission denied/i);

      // Cross-org POST /commit returns 404
      const crossCommit = await request(app)
        .post(`/api/v1/orgs/${northwindId}/imports/${v.batchId}/commit`)
        .set('Cookie', northwindAdmin.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', northwindAdmin.csrfToken)
        .set('If-Match', String(v.version));
      expect(crossCommit.status).toBe(404);

      // Leakage check
      expect(logLines.join('\n')).not.toContain(marker);
      const audits = await ownerPool.query(`SELECT before, after FROM audit_events`);
      expect(JSON.stringify(audits.rows)).not.toContain(marker);
      const jobs = await ownerPool.query(`SELECT result, error_summary FROM jobs`);
      expect(JSON.stringify(jobs.rows)).not.toContain(marker);
      const pgboss = await ownerPool.query(`SELECT data, output FROM pgboss.job`);
      expect(JSON.stringify(pgboss.rows)).not.toContain(marker);
    } finally {
      await worker.stop();
      await cleanupStorage();
    }
  }, 30_000);
});

