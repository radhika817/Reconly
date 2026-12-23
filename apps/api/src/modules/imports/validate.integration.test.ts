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
import { handleImportValidateJob } from './validate/validate-job.js';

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
  timeoutMs = 20_000,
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

describe('Whole-file import validation integration (reconly_test)', () => {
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
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'reconly-validate-test-'));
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

  async function startTestWorker(opts?: {
    logger?: pino.Logger;
    maxImportRows?: number;
  }): Promise<WorkerHandle> {
    return startWorker({
      pool: appPool,
      databaseUrl: appUrl,
      logger: opts?.logger ?? pino({ level: 'silent' }),
      concurrency: 1,
      shutdownSeconds: 5,
      includeSystemTestJobs: false,
      fileStore: new LocalFileStore(storageDir),
      previewMaxBytes: 1_048_576,
      maxImportRows: opts?.maxImportRows ?? 200_000,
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

  async function uploadPreviewMapValidate(
    app: Express,
    session: Awaited<ReturnType<typeof loginAs>>,
    sourceId: string,
    fileArg: string | Buffer,
    profile: MappingProfile,
    filename = 'data.csv',
  ) {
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
      return b.body.status === 'validated' || b.body.status === 'failed';
    });

    const finalBatch = await request(app)
      .get(`/api/v1/orgs/${acmeId}/imports/${batchId}`)
      .set('Cookie', session.cookie);
    const valGet = await request(app)
      .get(`/api/v1/orgs/${acmeId}/imports/${batchId}/validation`)
      .set('Cookie', session.cookie);
    return {
      batchId,
      batch: finalBatch.body,
      validation: valGet.body,
      jobId: valTrigger.body.jobId as string,
    };
  }

  it('validates all 3 sample files against ground-truth.json with matching counts and zero bank rejections', async () => {
    const app = makeApp();
    const worker = await startTestWorker();

    try {
      const analyst = await loginAs(app, 'analyst@acme.test');
      const srcA = await createSource(app, acmeId, analyst, 'gateway', 'Sample GW A');
      const srcB = await createSource(app, acmeId, analyst, 'gateway', 'Sample GW B');
      const srcBank = await createSource(app, acmeId, analyst, 'bank', 'Sample Bank');

      const gt = JSON.parse(
        await readFile(path.join(REPO_ROOT, 'samples/ground-truth.json'), 'utf8'),
      ) as Array<{
        gatewayRowIds: string[];
        bankRowIds: string[];
        expectedValidation: string | null;
      }>;
      const expectedInvalidCount = gt.filter(
        (e) => e.expectedValidation && e.expectedValidation !== 'valid',
      ).length;

      const resA = await uploadPreviewMapValidate(
        app,
        analyst,
        srcA,
        path.join(REPO_ROOT, 'samples/gateway-transactions.csv'),
        FORMAT_A_PROFILE,
      );
      const resB = await uploadPreviewMapValidate(
        app,
        analyst,
        srcB,
        path.join(REPO_ROOT, 'samples/format-b/gateway-transactions.csv'),
        FORMAT_B_PROFILE,
      );
      const resBank = await uploadPreviewMapValidate(
        app,
        analyst,
        srcBank,
        path.join(REPO_ROOT, 'samples/bank-statement.csv'),
        BANK_PROFILE,
      );

      expect(resA.batch.status).toBe('validated');
      expect(resA.validation.report.totalRecords).toBe(320);
      expect(resA.validation.report.rejectedRecords).toBe(expectedInvalidCount);
      expect(resA.validation.report.validRecords).toBe(320 - expectedInvalidCount);
      expect(resA.batch.validationReport).toEqual(resA.validation.report);
      expect(resA.batch.storageKey).toBeUndefined();
      expect(resA.validation.report.issueCounts.map((c: { code: string }) => c.code)).toEqual(
        expect.arrayContaining([
          'amount_precision_loss',
          'invalid_amount',
          'invalid_currency',
          'invalid_date',
          'missing_required_field',
        ]),
      );

      expect(resB.batch.status).toBe('validated');
      expect(resB.validation.report.totalRecords).toBe(resA.validation.report.totalRecords);
      expect(resB.validation.report.validRecords).toBe(resA.validation.report.validRecords);
      expect(resB.validation.report.rejectedRecords).toBe(resA.validation.report.rejectedRecords);
      expect(resB.validation.report.warningRecords).toBe(resA.validation.report.warningRecords);
      expect(resB.validation.report.duplicateRecords).toBe(resA.validation.report.duplicateRecords);

      expect(resBank.batch.status).toBe('validated');
      expect(resBank.validation.report.totalRecords).toBe(277);
      expect(resBank.validation.report.rejectedRecords).toBe(0);
      expect(resBank.validation.report.validRecords).toBe(277);
    } finally {
      await worker.stop();
      await cleanupStorage();
    }
  }, 30_000);

  it('re-running validation is idempotent, committed is a no-op, and remapping resets validation', async () => {
    const app = makeApp();
    const worker = await startTestWorker();

    try {
      const analyst = await loginAs(app, 'analyst@acme.test');
      const src = await createSource(app, acmeId, analyst, 'bank', 'Bank Idemp');
      const csv = Buffer.from(
        'value_date,utr,reference,narration,debit,credit\n10/03/2026,U1,R1,Desc,,100.00\n',
        'utf8',
      );
      const first = await uploadPreviewMapValidate(app, analyst, src, csv, BANK_PROFILE, 'b.csv');
      expect(first.batch.status).toBe('validated');

      // Re-run validate -> identical report, still 1 import.validated audit event
      const reRun = await request(app)
        .post(`/api/v1/orgs/${acmeId}/imports/${first.batchId}/validate`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken);
      expect(reRun.status).toBe(202);
      await pollUntil(async () => {
        const j = await request(app)
          .get(`/api/v1/orgs/${acmeId}/jobs/${reRun.body.jobId}`)
          .set('Cookie', analyst.cookie);
        return j.body.status === 'succeeded';
      });

      const afterReRun = await request(app)
        .get(`/api/v1/orgs/${acmeId}/imports/${first.batchId}/validation`)
        .set('Cookie', analyst.cookie);
      expect(afterReRun.body.report).toEqual(first.validation.report);

      const valAudits = await ownerPool.query(
        `SELECT count(*)::int AS c FROM audit_events WHERE entity_id = $1 AND action = 'import.validated'`,
        [first.batchId],
      );
      expect(valAudits.rows[0]!.c).toBe(1);

      // Remap while validated -> resets to mapped, clears validation report, writes import.validation_reset
      const bInfo = await request(app)
        .get(`/api/v1/orgs/${acmeId}/imports/${first.batchId}`)
        .set('Cookie', analyst.cookie);
      const remap = await request(app)
        .put(`/api/v1/orgs/${acmeId}/imports/${first.batchId}/mapping`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .set('If-Match', String(bInfo.body.version))
        .send({ profile: BANK_PROFILE, saveAsProfile: false });
      expect(remap.status).toBe(200);
      expect(remap.body.batch.status).toBe('mapped');
      expect(remap.body.batch.validationReport).toBeNull();

      const resetAudits = await ownerPool.query(
        `SELECT count(*)::int AS c FROM audit_events WHERE entity_id = $1 AND action = 'import.validation_reset'`,
        [first.batchId],
      );
      expect(resetAudits.rows[0]!.c).toBe(1);

      // Direct handler invocation when committed is a no-op
      await ownerPool.query(`UPDATE import_batches SET status = 'committed' WHERE id = $1`, [
        first.batchId,
      ]);
      const noOp = await handleImportValidateJob(
        { pool: appPool, fileStore: new LocalFileStore(storageDir), maxImportRows: 200_000 },
        {
          job: {
            id: '00000000-0000-4000-8000-000000000001',
            orgId: acmeId,
            type: 'imports.validate',
            attempts: 1,
            requestId: 'req-noop',
            createdBy: analyst.userId,
          },
          ctx: { userId: analyst.userId, orgId: acmeId, role: 'analyst' },
          log: pino({ level: 'silent' }),
          setProgress: async () => undefined,
          isCancelled: async () => false,
        },
        { orgId: acmeId, userId: analyst.userId, batchId: first.batchId },
      );
      expect(noOp).toEqual({ skipped: true, status: 'committed' });

      const postInvalid = await request(app)
        .post(`/api/v1/orgs/${acmeId}/imports/${first.batchId}/validate`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken);
      expect(postInvalid.status).toBe(409);
      expect(postInvalid.body.code).toBe('import_state_invalid');
    } finally {
      await worker.stop();
      await cleanupStorage();
    }
  }, 25_000);

  it('counts byte-identical duplicate rows as warnings, enforces MAX_IMPORT_ROWS, prevents leakage, and enforces 404 isolation', async () => {
    const app = makeApp();
    const logLines: string[] = [];
    const logStream = new Writable({
      write(chunk, _enc, cb) {
        logLines.push(chunk.toString('utf8'));
        cb();
      },
    });
    const worker = await startTestWorker({
      logger: pino({ level: 'debug' }, logStream),
      maxImportRows: 4,
    });

    try {
      const analyst = await loginAs(app, 'analyst@acme.test');
      const northwindAdmin = await loginAs(app, 'admin@northwind.test');
      const src = await createSource(app, acmeId, analyst, 'bank', 'Bank Dup & Leak');

      const marker = 'VALIDATE_SECRET_MARKER_774411';
      const dupCsv = Buffer.from(
        [
          'value_date,utr,reference,narration,debit,credit',
          `10/03/2026,U1,R1,${marker},,100.00`,
          `10/03/2026,U1,R1,${marker},,100.00`,
          `bad-date,U2,R2,${marker},,200.00`,
        ].join('\n'),
        'utf8',
      );
      const dupRes = await uploadPreviewMapValidate(
        app,
        analyst,
        src,
        dupCsv,
        BANK_PROFILE,
        'dup.csv',
      );
      expect(dupRes.batch.status).toBe('validated');
      expect(dupRes.validation.report.totalRecords).toBe(3);
      expect(dupRes.validation.report.duplicateRecords).toBe(1);
      expect(dupRes.validation.report.validRecords).toBe(2);
      expect(dupRes.validation.report.rejectedRecords).toBe(1);

      // Cross-org GET validation returns 404
      const crossGet = await request(app)
        .get(`/api/v1/orgs/${northwindId}/imports/${dupRes.batchId}/validation`)
        .set('Cookie', northwindAdmin.cookie);
      expect(crossGet.status).toBe(404);

      // Leakage check: marker must not appear in logs, audit_events, jobs, or pgboss.job
      expect(logLines.join('\n')).not.toContain(marker);
      const audits = await ownerPool.query(`SELECT before, after FROM audit_events`);
      expect(JSON.stringify(audits.rows)).not.toContain(marker);
      const jobs = await ownerPool.query(`SELECT result, error_summary FROM jobs`);
      expect(JSON.stringify(jobs.rows)).not.toContain(marker);
      const pgboss = await ownerPool.query(`SELECT data, output FROM pgboss.job`);
      expect(JSON.stringify(pgboss.rows)).not.toContain(marker);

      // Over MAX_IMPORT_ROWS (4) -> fails with too_many_rows
      const tooManyCsv = Buffer.from(
        [
          'value_date,utr,reference,narration,debit,credit',
          '10/03/2026,U1,R1,A,,10.00',
          '10/03/2026,U2,R2,B,,20.00',
          '10/03/2026,U3,R3,C,,30.00',
          '10/03/2026,U4,R4,D,,40.00',
          '10/03/2026,U5,R5,E,,50.00',
        ].join('\n'),
        'utf8',
      );
      const overRes = await uploadPreviewMapValidate(
        app,
        analyst,
        src,
        tooManyCsv,
        BANK_PROFILE,
        'over.csv',
      );
      expect(overRes.batch.status).toBe('failed');
      expect(overRes.batch.failure?.code).toBe('too_many_rows');
    } finally {
      await worker.stop();
      await cleanupStorage();
    }
  }, 25_000);
});

