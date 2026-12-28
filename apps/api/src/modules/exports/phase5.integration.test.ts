import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_RULE_SET,
  dashboardSummaryResponseSchema,
  dashboardTrendsResponseSchema,
  exportResponseSchema,
  formatMinorUnitsPlain,
  mappingProfileSchema,
  transactionDetailResponseSchema,
  transactionsListResponseSchema,
  type MappingProfile,
} from '@reconly/shared';
import { parse } from 'csv-parse/sync';
import type { Express } from 'express';
import { Pool } from 'pg';
import pino from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../http/app.js';
import { LocalFileStore } from '../../storage/file-store.js';
import { pollUntil } from '../../test/poll.js';
import { getTestDbConfig } from '../../test/test-db.js';
import { startWorker, type WorkerHandle } from '../../worker.js';
import * as passwordService from '../auth/password.service.js';
import { getDashboardSummary, getDashboardTrends } from '../dashboard/dashboard.repo.js';
import { createQueueClient } from '../jobs/jobs.queue.js';

const WEB_ORIGIN = 'http://localhost:5173';
const TEST_PASSWORD = 'TestPassword123!';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../../..');

function loadFixtureProfile(filename: string): MappingProfile {
  const raw = readFileSync(
    path.resolve(REPO_ROOT, 'tests/fixtures/mapping-profiles', filename),
    'utf8',
  );
  return mappingProfileSchema.parse(JSON.parse(raw));
}

const FORMAT_A_PROFILE = loadFixtureProfile('gateway-a.json');
const BANK_PROFILE = loadFixtureProfile('bank.json');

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

async function uploadMapValidateCommit(params: {
  app: Express;
  orgId: string;
  cookie: string[];
  csrfToken: string;
  sourceId: string;
  filePath: string;
  profile: MappingProfile;
}) {
  const buf = await readFile(params.filePath);
  const uploadRes = await request(params.app)
    .post(`/api/v1/orgs/${params.orgId}/imports`)
    .set('Origin', WEB_ORIGIN)
    .set('Cookie', params.cookie)
    .set('X-CSRF-Token', params.csrfToken)
    .field('sourceId', params.sourceId)
    .attach('file', buf, path.basename(params.filePath));
  expect(uploadRes.status).toBe(201);
  const batchId = uploadRes.body.batch.id as string;

  await pollUntil(async () => {
    const r = await request(params.app)
      .get(`/api/v1/orgs/${params.orgId}/imports/${batchId}`)
      .set('Cookie', params.cookie);
    return r.body.status === 'previewed';
  }, `import ${batchId} previewed`);

  const getBatch = await request(params.app)
    .get(`/api/v1/orgs/${params.orgId}/imports/${batchId}`)
    .set('Cookie', params.cookie);

  const mapRes = await request(params.app)
    .put(`/api/v1/orgs/${params.orgId}/imports/${batchId}/mapping`)
    .set('Origin', WEB_ORIGIN)
    .set('Cookie', params.cookie)
    .set('X-CSRF-Token', params.csrfToken)
    .set('If-Match', String(getBatch.body.version))
    .send({ profile: params.profile, saveAsProfile: true });
  expect(mapRes.status).toBe(200);

  const valRes = await request(params.app)
    .post(`/api/v1/orgs/${params.orgId}/imports/${batchId}/validate`)
    .set('Origin', WEB_ORIGIN)
    .set('Cookie', params.cookie)
    .set('X-CSRF-Token', params.csrfToken)
    .set('Idempotency-Key', `val-${batchId}`);
  expect(valRes.status).toBe(202);

  await pollUntil(async () => {
    const r = await request(params.app)
      .get(`/api/v1/orgs/${params.orgId}/imports/${batchId}`)
      .set('Cookie', params.cookie);
    return r.body.status === 'validated';
  }, `import ${batchId} validated`);

  const afterVal = await request(params.app)
    .get(`/api/v1/orgs/${params.orgId}/imports/${batchId}`)
    .set('Cookie', params.cookie);

  const commitRes = await request(params.app)
    .post(`/api/v1/orgs/${params.orgId}/imports/${batchId}/commit`)
    .set('Origin', WEB_ORIGIN)
    .set('Cookie', params.cookie)
    .set('X-CSRF-Token', params.csrfToken)
    .set('If-Match', String(afterVal.body.version))
    .set('Idempotency-Key', `commit-${batchId}`);
  expect(commitRes.status).toBe(202);

  await pollUntil(async () => {
    const r = await request(params.app)
      .get(`/api/v1/orgs/${params.orgId}/imports/${batchId}`)
      .set('Cookie', params.cookie);
    return r.body.status === 'committed';
  }, `import ${batchId} committed`);

  return batchId;
}

async function runReconAndWait(params: {
  app: Express;
  orgId: string;
  cookie: string[];
  csrfToken: string;
  asOf: string;
}) {
  const res = await request(params.app)
    .post(`/api/v1/orgs/${params.orgId}/recon-runs`)
    .set('Origin', WEB_ORIGIN)
    .set('Cookie', params.cookie)
    .set('X-CSRF-Token', params.csrfToken)
    .send({ asOf: params.asOf });
  expect([200, 202]).toContain(res.status);
  const runId = res.body.run.id as string;
  if (res.status === 202) {
    await pollUntil(async () => {
      const r = await request(params.app)
        .get(`/api/v1/orgs/${params.orgId}/recon-runs/${runId}`)
        .set('Cookie', params.cookie);
      return r.body.status === 'succeeded';
    }, `recon run ${runId} succeeded`);
  }
  return runId;
}

describe('Phase 5a: Dashboard, Transaction Explorer, and CSV Exports (reconly_test)', () => {
  let ownerPool: Pool;
  let appPool: Pool;
  let appUrl: string;
  let boss: ReturnType<typeof createQueueClient>;
  let storageDir: string;
  let worker: WorkerHandle | null = null;
  let app: Express;
  const logLines: string[] = [];

  let acmeId = '';
  let northwindId = '';
  let adminId = '';
  let analystId = '';
  let analyst2Id = '';
  let reviewerId = '';
  let auditorId = '';
  let gwSourceId = '';
  let bankSourceId = '';

  beforeAll(async () => {
    const cfg = getTestDbConfig();
    ownerPool = new Pool({ connectionString: cfg.ownerTestUrl });
    appPool = new Pool({ connectionString: cfg.appTestUrl });
    appUrl = cfg.appTestUrl;
    boss = createQueueClient(cfg.appTestUrl);
    await boss.start();
  });

  afterAll(async () => {
    if (worker) {
      await worker.stop();
      worker = null;
    }
    await boss.stop({ graceful: false }).catch(() => undefined);
    await appPool.end();
    await ownerPool.end();
  });

  beforeEach(async () => {
    if (worker) {
      await worker.stop();
      worker = null;
    }
    logLines.length = 0;
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'reconly-p5-test-'));

    await ownerPool.query(
      'TRUNCATE exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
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
       VALUES
         ($1, 'Acme Corp', 'INR', 'Asia/Kolkata'),
         ($2, 'Northwind', 'INR', 'Asia/Kolkata')`,
      [acmeId, northwindId],
    );

    const passwordHash = await passwordService.hashPassword(TEST_PASSWORD);
    const users = [
      { email: 'admin@acme.test', name: 'Acme Admin', orgId: acmeId, role: 'admin' },
      { email: 'analyst@acme.test', name: 'Acme Analyst', orgId: acmeId, role: 'analyst' },
      { email: 'analyst2@acme.test', name: 'Acme Analyst 2', orgId: acmeId, role: 'analyst' },
      { email: 'reviewer@acme.test', name: 'Acme Reviewer', orgId: acmeId, role: 'reviewer' },
      { email: 'auditor@acme.test', name: 'Acme Auditor', orgId: acmeId, role: 'auditor' },
      { email: 'admin@northwind.test', name: 'NW Admin', orgId: northwindId, role: 'admin' },
    ];
    const idsByEmail = new Map<string, string>();
    for (const u of users) {
      const r = await ownerPool.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, display_name) VALUES ($1, $2, $3) RETURNING id`,
        [u.email, passwordHash, u.name],
      );
      idsByEmail.set(u.email, r.rows[0]!.id);
      await ownerPool.query(
        `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, $3)`,
        [u.orgId, r.rows[0]!.id, u.role],
      );
    }
    adminId = idsByEmail.get('admin@acme.test')!;
    analystId = idsByEmail.get('analyst@acme.test')!;
    analyst2Id = idsByEmail.get('analyst2@acme.test')!;
    reviewerId = idsByEmail.get('reviewer@acme.test')!;
    auditorId = idsByEmail.get('auditor@acme.test')!;

    const rsRes = await ownerPool.query<{ id: string }>(
      `INSERT INTO rule_sets (org_id, version, config, config_hash, note, created_by)
       VALUES ($1, 1, $2::jsonb, $3, 'v1', $4)
       RETURNING id`,
      [acmeId, JSON.stringify(DEFAULT_RULE_SET), '0'.repeat(64), adminId],
    );
    await ownerPool.query(
      `INSERT INTO rule_set_activations (org_id, rule_set_id, activated_by, reason)
       VALUES ($1, $2, $3, 'seed')`,
      [acmeId, rsRes.rows[0]!.id, adminId],
    );

    const gwRes = await ownerPool.query<{ id: string }>(
      `INSERT INTO data_sources (org_id, name, kind, created_by)
       VALUES ($1, 'Demo Gateway', 'gateway', $2) RETURNING id`,
      [acmeId, adminId],
    );
    const bankRes = await ownerPool.query<{ id: string }>(
      `INSERT INTO data_sources (org_id, name, kind, created_by)
       VALUES ($1, 'Demo Bank', 'bank', $2) RETURNING id`,
      [acmeId, adminId],
    );
    gwSourceId = gwRes.rows[0]!.id;
    bankSourceId = bankRes.rows[0]!.id;

    const fileStore = new LocalFileStore(storageDir);
    const logStream = new Writable({
      write(chunk, _enc, cb) {
        logLines.push(chunk.toString('utf8'));
        cb();
      },
    });
    const logger = pino({ level: 'info' }, logStream);

    app = createApp({
      checkDb: async () => true,
      pool: appPool,
      boss,
      logger,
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
        EXPORT_TTL_HOURS: 24,
        EXPORT_MAX_ROWS: 1_000_000,
      },
    });

    worker = await startWorker({
      pool: appPool,
      databaseUrl: appUrl,
      logger,
      concurrency: 2,
      shutdownSeconds: 5,
      includeSystemTestJobs: false,
      fileStore,
      exportTtlHours: 24,
      exportMaxRows: 1_000_000,
    });
  });

  it('a) Dashboard summary, trends, and multi-currency isolation match SQL & ground truth', async () => {
    const analyst = await loginAs(app, 'analyst@acme.test');

    // 1. No-run case
    const emptySummary = await request(app)
      .get(`/api/v1/orgs/${acmeId}/dashboard/summary`)
      .set('Cookie', analyst.cookie);
    expect(emptySummary.status).toBe(200);
    const parsedEmpty = dashboardSummaryResponseSchema.parse(emptySummary.body);
    expect(parsedEmpty.run).toBeNull();
    expect(parsedEmpty.reconciliation.groups).toBe(0);
    expect(parsedEmpty.exceptions.openTotal).toBe(0);

    // 2. Commit sample data
    await uploadMapValidateCommit({
      app,
      orgId: acmeId,
      cookie: analyst.cookie,
      csrfToken: analyst.csrfToken,
      sourceId: gwSourceId,
      filePath: path.resolve(REPO_ROOT, 'samples/gateway-transactions.csv'),
      profile: FORMAT_A_PROFILE,
    });
    await uploadMapValidateCommit({
      app,
      orgId: acmeId,
      cookie: analyst.cookie,
      csrfToken: analyst.csrfToken,
      sourceId: bankSourceId,
      filePath: path.resolve(REPO_ROOT, 'samples/bank-statement.csv'),
      profile: BANK_PROFILE,
    });

    // Add a small USD fixture (1 gateway + 1 bank matched) to assert per-currency grouping
    const usdBatchId = randomUUID();
    const usdBankBatchId = randomUUID();
    const usdRawGw = randomUUID();
    const usdRawBk = randomUUID();
    const usdTxGw = randomUUID();
    const usdTxBk = randomUUID();
    await ownerPool.query(
      `INSERT INTO import_batches (id, org_id, source_id, file_sha256, storage_key, original_filename, size_bytes, status, committed_row_count, uploaded_by, committed_at)
       VALUES
         ($1, $2, $3, $4, 'usd-gw.csv', 'usd-gw.csv', 50, 'committed', 1, $6, now()),
         ($7, $2, $8, $5, 'usd-bk.csv', 'usd-bk.csv', 50, 'committed', 1, $6, now())`,
      [usdBatchId, acmeId, gwSourceId, 'a'.repeat(64), 'd'.repeat(64), analystId, usdBankBatchId, bankSourceId],
    );
    await ownerPool.query(
      `INSERT INTO raw_records (id, org_id, source_id, batch_id, row_number, payload, row_hash)
       VALUES
         ($1, $2, $3, $4, 2, '{}'::jsonb, $5),
         ($6, $2, $7, $8, 2, '{}'::jsonb, $9)`,
      [usdRawGw, acmeId, gwSourceId, usdBatchId, '1'.repeat(64), usdRawBk, bankSourceId, usdBankBatchId, '2'.repeat(64)],
    );
    await ownerPool.query(
      `INSERT INTO transactions (id, org_id, source_id, batch_id, raw_record_id, kind, direction, external_id, reference, amount_minor, currency, occurred_at, occurred_at_precision, value_date)
       VALUES
         ($1, $2, $3, $4, $5, 'payment', 'credit', 'USD-1', 'USD-REF-1', 5000, 'USD', '2026-03-30T10:00:00Z', 'datetime', '2026-03-30'),
         ($6, $2, $7, $8, $9, 'bank_credit', 'credit', 'USD-BK-1', 'USD-REF-1', 5000, 'USD', '2026-03-30T11:00:00Z', 'datetime', '2026-03-30')`,
      [usdTxGw, acmeId, gwSourceId, usdBatchId, usdRawGw, usdTxBk, bankSourceId, usdBankBatchId, usdRawBk],
    );

    const run1Id = await runReconAndWait({
      app,
      orgId: acmeId,
      cookie: analyst.cookie,
      csrfToken: analyst.csrfToken,
      asOf: '2026-03-31',
    });

    const summaryRes = await request(app)
      .get(`/api/v1/orgs/${acmeId}/dashboard/summary?runId=${run1Id}`)
      .set('Cookie', analyst.cookie);
    expect(summaryRes.status).toBe(200);
    const summary = dashboardSummaryResponseSchema.parse(summaryRes.body);
    expect(summary.run?.id).toBe(run1Id);
    expect(summary.reconciliation.matched.amountMinor.map((c) => c.currency)).toEqual(['INR', 'USD']);
    const usdMatched = summary.reconciliation.matched.amountMinor.find((c) => c.currency === 'USD');
    expect(usdMatched?.minor).toBe('5000');

    // Independent SQL check on transaction counts
    const sqlTxCounts = await ownerPool.query<{ gw: number; bk: number }>(
      `SELECT
         count(*) FILTER (WHERE kind IN ('payment','refund','chargeback','settlement'))::int AS gw,
         count(*) FILTER (WHERE kind IN ('bank_credit','bank_debit'))::int AS bk
       FROM transactions WHERE org_id = $1`,
      [acmeId],
    );
    expect(summary.imports.gatewayTransactions).toBe(sqlTxCounts.rows[0]!.gw);
    expect(summary.imports.bankTransactions).toBe(sqlTxCounts.rows[0]!.bk);

    // Independent verification: stored match_groups.currency equals member transactions.currency for every group
    const mismatchRes = await ownerPool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt
       FROM match_groups mg
       JOIN match_group_members m ON m.group_id = mg.id AND m.org_id = mg.org_id
       JOIN transactions t ON t.id = m.transaction_id AND t.org_id = m.org_id
       WHERE mg.org_id = $1 AND mg.run_id = $2 AND mg.currency <> t.currency`,
      [acmeId, run1Id],
    );
    expect(mismatchRes.rows[0]!.cnt).toBe(0);

    // 3. Trends across 3 runs with different as_of dates
    await runReconAndWait({
      app,
      orgId: acmeId,
      cookie: analyst.cookie,
      csrfToken: analyst.csrfToken,
      asOf: '2026-04-05',
    });
    await runReconAndWait({
      app,
      orgId: acmeId,
      cookie: analyst.cookie,
      csrfToken: analyst.csrfToken,
      asOf: '2026-04-10',
    });

    const trendsRes = await request(app)
      .get(`/api/v1/orgs/${acmeId}/dashboard/trends?from=2026-04-01&to=2026-04-10`)
      .set('Cookie', analyst.cookie);
    expect(trendsRes.status).toBe(200);
    const trends = dashboardTrendsResponseSchema.parse(trendsRes.body);
    expect(trends.points.map((p) => p.asOf)).toEqual(['2026-04-05', '2026-04-10']);

    // Bad trends dates -> 422
    const badTrends = await request(app)
      .get(`/api/v1/orgs/${acmeId}/dashboard/trends?from=2026-04-10&to=2026-04-01`)
      .set('Cookie', analyst.cookie);
    expect(badTrends.status).toBe(422);
  }, 60_000);

  it('b) Transaction Explorer filters, inclusive boundaries, 125-row identical-timestamp pagination, detail rawPayload, indexes, and tenant isolation', async () => {
    const analyst = await loginAs(app, 'analyst@acme.test');
    const nwAdmin = await loginAs(app, 'admin@northwind.test');

    const gwBatchId = await uploadMapValidateCommit({
      app,
      orgId: acmeId,
      cookie: analyst.cookie,
      csrfToken: analyst.csrfToken,
      sourceId: gwSourceId,
      filePath: path.resolve(REPO_ROOT, 'samples/gateway-transactions.csv'),
      profile: FORMAT_A_PROFILE,
    });

    // Insert 125 identical-timestamp rows in one batch for pagination test
    const bulkBatchId = randomUUID();
    await ownerPool.query(
      `INSERT INTO import_batches (id, org_id, source_id, file_sha256, storage_key, original_filename, size_bytes, status, uploaded_by, committed_at)
       VALUES ($1, $2, $3, $4, 'bulk.csv', 'bulk.csv', 100, 'committed', $5, now())`,
      [bulkBatchId, acmeId, bankSourceId, 'b'.repeat(64), analystId],
    );
    const ts = '2026-04-15T12:00:00.000Z';
    const bulkIds: string[] = [];
    for (let i = 0; i < 125; i++) {
      const rawId = randomUUID();
      const txId = randomUUID();
      bulkIds.push(txId);
      await ownerPool.query(
        `INSERT INTO raw_records (id, org_id, source_id, batch_id, row_number, payload, row_hash)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
        [
          rawId,
          acmeId,
          bankSourceId,
          bulkBatchId,
          i + 2,
          JSON.stringify({ idx: String(i) }),
          createHash('sha256').update(`bulk-${i}`).digest('hex'),
        ],
      );
      await ownerPool.query(
        `INSERT INTO transactions (
           id, org_id, source_id, batch_id, raw_record_id, kind, direction,
           reference, reference_alt, amount_minor, currency, occurred_at, occurred_at_precision, value_date, status
         )
         VALUES ($1, $2, $3, $4, $5, 'bank_credit', 'credit', $6, $7, $8::bigint, 'INR', $9::timestamptz, 'datetime', '2026-04-15', 'settled')`,
        [txId, acmeId, bankSourceId, bulkBatchId, rawId, `BULK-${i}`, `ALT-${i}`, String(1000 + i), ts],
      );
    }

    // Verify pagination over all 125 identical-timestamp rows
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const res = await request(app)
        .get(`/api/v1/orgs/${acmeId}/transactions?batchId=${bulkBatchId}&limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
        .set('Cookie', analyst.cookie);
      expect(res.status).toBe(200);
      const page = transactionsListResponseSchema.parse(res.body);
      for (const item of page.items) {
        expect(seen.has(item.id)).toBe(false);
        seen.add(item.id);
      }
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen.size).toBe(125);

    // Filter by reference matching reference_alt + inclusive amount bounds
    const altRes = await request(app)
      .get(`/api/v1/orgs/${acmeId}/transactions?reference=ALT-42&amountMinorFrom=1042&amountMinorTo=1042&sourceKind=bank&kind=bank_credit&direction=credit&currency=INR&valueDateFrom=2026-04-15&valueDateTo=2026-04-15&status=settled`)
      .set('Cookie', analyst.cookie);
    expect(altRes.status).toBe(200);
    expect(altRes.body.items).toHaveLength(1);
    const targetTxId = altRes.body.items[0].id as string;

    // Detail + rawPayload + cross-tenant 404
    const detailRes = await request(app)
      .get(`/api/v1/orgs/${acmeId}/transactions/${targetTxId}`)
      .set('Cookie', analyst.cookie);
    expect(detailRes.status).toBe(200);
    const detail = transactionDetailResponseSchema.parse(detailRes.body);
    expect(detail.rawPayload).toEqual({ idx: '42' });
    expect(detail.importBatch.id).toBe(bulkBatchId);

    const nwRes = await request(app)
      .get(`/api/v1/orgs/${northwindId}/transactions/${targetTxId}`)
      .set('Cookie', nwAdmin.cookie);
    expect(nwRes.status).toBe(404);

    // Bad filter -> 422
    const badRes = await request(app)
      .get(`/api/v1/orgs/${acmeId}/transactions?amountMinorFrom=12.34&batchId=not-a-uuid`)
      .set('Cookie', analyst.cookie);
    expect(badRes.status).toBe(422);
    expect(badRes.body.code).toBe('validation_failed');

    // Assert index definitions exist in pg_indexes
    const idxRes = await ownerPool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'transactions'`,
    );
    const idxNames = new Set(idxRes.rows.map((r) => r.indexname));
    expect(idxNames.has('idx_transactions_org_occurred_id')).toBe(true);
    expect(idxNames.has('idx_transactions_org_kind_occurred')).toBe(true);
    expect(idxNames.has('idx_transactions_org_reference_alt')).toBe(true);
    void gwBatchId;
  }, 60_000);

  it('c) Exports generate CSVs for all 3 kinds, escape formulas safely, enforce permissions/expiry/limits/temp cleanup, and prevent marker leakage', async () => {
    const admin = await loginAs(app, 'admin@acme.test');
    const analyst = await loginAs(app, 'analyst@acme.test');
    const analyst2 = await loginAs(app, 'analyst2@acme.test');
    const auditor = await loginAs(app, 'auditor@acme.test');

    await uploadMapValidateCommit({
      app,
      orgId: acmeId,
      cookie: analyst.cookie,
      csrfToken: analyst.csrfToken,
      sourceId: gwSourceId,
      filePath: path.resolve(REPO_ROOT, 'samples/gateway-transactions.csv'),
      profile: FORMAT_A_PROFILE,
    });
    await uploadMapValidateCommit({
      app,
      orgId: acmeId,
      cookie: analyst.cookie,
      csrfToken: analyst.csrfToken,
      sourceId: bankSourceId,
      filePath: path.resolve(REPO_ROOT, 'samples/bank-statement.csv'),
      profile: BANK_PROFILE,
    });
    const runId = await runReconAndWait({
      app,
      orgId: acmeId,
      cookie: analyst.cookie,
      csrfToken: analyst.csrfToken,
      asOf: '2026-03-31',
    });

    // Insert a special transaction with formula-like text, quotes, commas, newlines, ₹, and a distinctive leak marker
    const leakMarker = 'SECRET_EXPORT_MARKER_XYZ_777';
    const specialBatchId = randomUUID();
    const specialRawId = randomUUID();
    const specialTxId = randomUUID();
    await ownerPool.query(
      `INSERT INTO import_batches (id, org_id, source_id, file_sha256, storage_key, original_filename, size_bytes, status, uploaded_by, committed_at)
       VALUES ($1, $2, $3, $4, 'special.csv', 'special.csv', 100, 'committed', $5, now())`,
      [specialBatchId, acmeId, gwSourceId, 'c'.repeat(64), analystId],
    );
    await ownerPool.query(
      `INSERT INTO raw_records (id, org_id, source_id, batch_id, row_number, payload, row_hash)
       VALUES ($1, $2, $3, $4, 2, '{}'::jsonb, $5)`,
      [specialRawId, acmeId, gwSourceId, specialBatchId, 'f'.repeat(64)],
    );
    await ownerPool.query(
      `INSERT INTO transactions (
         id, org_id, source_id, batch_id, raw_record_id, kind, direction,
         external_id, reference, amount_minor, currency, occurred_at, occurred_at_precision, value_date, status
       )
       VALUES ($1, $2, $3, $4, $5, 'payment', 'credit', $6, '=HYPERLINK("http://bad")', 2500, 'INR', '2026-03-30T10:00:00Z', 'datetime', '2026-03-30', 'captured')`,
      [specialTxId, acmeId, gwSourceId, specialBatchId, specialRawId, `EXT, "Q"\n₹25 ${leakMarker}`],
    );

    // Helper to create & wait for export
    async function createAndWait(
      sess: { cookie: string[]; csrfToken: string },
      body: Record<string, unknown>,
      idemKey?: string,
    ) {
      let req = request(app)
        .post(`/api/v1/orgs/${acmeId}/exports`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', sess.cookie)
        .set('X-CSRF-Token', sess.csrfToken);
      if (idemKey) req = req.set('Idempotency-Key', idemKey);
      const res = await req.send(body);
      expect(res.status).toBe(202);
      const exportId = res.body.export.id as string;
      expect(JSON.stringify(res.body)).not.toContain('storage_key');
      expect(JSON.stringify(res.body)).not.toContain(storageDir);

      await pollUntil(async () => {
        const r = await request(app)
          .get(`/api/v1/orgs/${acmeId}/exports/${exportId}`)
          .set('Cookie', sess.cookie);
        return r.body.status === 'succeeded' || r.body.status === 'failed';
      }, `export ${exportId} finished`);

      const finalRes = await request(app)
        .get(`/api/v1/orgs/${acmeId}/exports/${exportId}`)
        .set('Cookie', sess.cookie);
      return exportResponseSchema.parse(finalRes.body);
    }

    // 1. Transactions export + idempotency replay
    const idemKey = `exp-${randomUUID()}`;
    const txExport = await createAndWait(analyst, { kind: 'transactions', params: {} }, idemKey);
    expect(txExport.status).toBe('succeeded');

    const replayRes = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exports`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('Idempotency-Key', idemKey)
      .send({ kind: 'transactions', params: {} });
    expect(replayRes.status).toBe(202);
    expect(replayRes.headers['idempotent-replayed']).toBe('true');
    expect(replayRes.body.export.id).toBe(txExport.id);

    // Download as creator -> check headers, SHA-256, mode 0600, CSV parsing & escaping
    const dlRes = await request(app)
      .get(`/api/v1/orgs/${acmeId}/exports/${txExport.id}/download`)
      .set('Cookie', analyst.cookie);
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers['content-disposition']).toMatch(/^attachment; filename="reconly-transactions-\d{8}-[0-9a-f]{8}\.csv"$/);
    expect(dlRes.headers['x-content-type-options']).toBe('nosniff');
    expect(dlRes.headers['cache-control']).toBe('no-store');

    const actualHash = createHash('sha256').update(dlRes.text, 'utf8').digest('hex');
    expect(actualHash).toBe(txExport.sha256);

    const diskPath = path.join(storageDir, 'exports', acmeId, txExport.id);
    const st = await stat(diskPath);
    expect(st.mode & 0o777).toBe(0o600);

    const parsedTxRows = parse(dlRes.text, { columns: true }) as Array<Record<string, string>>;
    expect(parsedTxRows.length).toBe(txExport.rowCount);
    const specialRow = parsedTxRows.find((r) => r.transaction_id === specialTxId);
    expect(specialRow).toBeDefined();
    expect(specialRow!.reference).toBe(`'=HYPERLINK("http://bad")`);
    expect(specialRow!.external_id).toContain(leakMarker);
    expect(specialRow!.amount).toBe(formatMinorUnitsPlain('2500', 'INR'));

    // Another analyst gets 404; admin gets 200; auditor can create & download own
    const otherAnalystDl = await request(app)
      .get(`/api/v1/orgs/${acmeId}/exports/${txExport.id}/download`)
      .set('Cookie', analyst2.cookie);
    expect(otherAnalystDl.status).toBe(404);

    const adminDl = await request(app)
      .get(`/api/v1/orgs/${acmeId}/exports/${txExport.id}/download`)
      .set('Cookie', admin.cookie);
    expect(adminDl.status).toBe(200);

    const auditorExport = await createAndWait(auditor, { kind: 'exceptions', params: {} });
    expect(auditorExport.status).toBe('succeeded');
    const auditorDl = await request(app)
      .get(`/api/v1/orgs/${acmeId}/exports/${auditorExport.id}/download`)
      .set('Cookie', auditor.cookie);
    expect(auditorDl.status).toBe(200);

    // Exceptions export has negative differences NOT escaped in numeric column
    const parsedExRows = parse(auditorDl.text, { columns: true }) as Array<Record<string, string>>;
    const negRow = parsedExRows.find((r) => r.difference.startsWith('-'));
    expect(negRow).toBeDefined();
    expect(negRow!.difference).toMatch(/^-\d+\.\d{2}$/);

    // 2. Run results export
    const runExport = await createAndWait(analyst, { kind: 'run_results', params: { runId } });
    expect(runExport.status).toBe('succeeded');

    // 3. Expiry -> 410 export_expired
    await ownerPool.query(
      `UPDATE exports SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [txExport.id],
    );
    const expiredDl = await request(app)
      .get(`/api/v1/orgs/${acmeId}/exports/${txExport.id}/download`)
      .set('Cookie', analyst.cookie);
    expect(expiredDl.status).toBe(410);
    expect(expiredDl.body.code).toBe('export_expired');

    // 4. Marker leakage check: leakMarker must NEVER appear in logs, audit_events, jobs, or pgboss.job
    expect(logLines.join('\n')).not.toContain(leakMarker);
    const auditText = JSON.stringify(
      (await ownerPool.query(`SELECT before, after FROM audit_events WHERE org_id = $1`, [acmeId])).rows,
    );
    expect(auditText).not.toContain(leakMarker);
    const jobsText = JSON.stringify(
      (await ownerPool.query(`SELECT result, error_summary FROM jobs WHERE org_id = $1`, [acmeId])).rows,
    );
    expect(jobsText).not.toContain(leakMarker);
    const pgBossText = JSON.stringify(
      (await ownerPool.query(`SELECT data, output FROM pgboss.job`)).rows,
    );
    expect(pgBossText).not.toContain(leakMarker);

    // 5. No temp files left behind
    const tmpFiles = await readdir(path.join(storageDir, 'tmp'));
    expect(tmpFiles).toHaveLength(0);

    // 6. RLS fails closed & reconly_app cannot DELETE/TRUNCATE exports
    const noCtx = await appPool.query(`SELECT id FROM exports`);
    expect(noCtx.rows).toHaveLength(0);
    await expect(appPool.query(`DELETE FROM exports`)).rejects.toThrow(/permission denied/i);
    await expect(appPool.query(`TRUNCATE exports`)).rejects.toThrow(/permission denied/i);

    void reviewerId;
    await rm(storageDir, { recursive: true, force: true });
  }, 60_000);

  it('d) fails export with export_too_large and leaves no temp files when EXPORT_MAX_ROWS is exceeded', async () => {
    if (worker) {
      await worker.stop();
      worker = null;
    }
    const fileStore = new LocalFileStore(storageDir);
    worker = await startWorker({
      pool: appPool,
      databaseUrl: appUrl,
      logger: pino({ level: 'silent' }),
      concurrency: 1,
      shutdownSeconds: 5,
      includeSystemTestJobs: false,
      fileStore,
      exportTtlHours: 24,
      exportMaxRows: 5,
    });

    const analyst = await loginAs(app, 'analyst@acme.test');
    await uploadMapValidateCommit({
      app,
      orgId: acmeId,
      cookie: analyst.cookie,
      csrfToken: analyst.csrfToken,
      sourceId: gwSourceId,
      filePath: path.resolve(REPO_ROOT, 'samples/gateway-transactions.csv'),
      profile: FORMAT_A_PROFILE,
    });

    const res = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exports`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .send({ kind: 'transactions', params: {} });
    expect(res.status).toBe(202);
    const exportId = res.body.export.id as string;

    await pollUntil(async () => {
      const r = await request(app)
        .get(`/api/v1/orgs/${acmeId}/exports/${exportId}`)
        .set('Cookie', analyst.cookie);
      return r.body.status === 'failed';
    }, `export ${exportId} failed`);

    const detail = await request(app)
      .get(`/api/v1/orgs/${acmeId}/exports/${exportId}`)
      .set('Cookie', analyst.cookie);
    expect(detail.body.status).toBe('failed');
    expect(detail.body.failure.code).toBe('export_too_large');

    const tmpFiles = await readdir(path.join(storageDir, 'tmp'));
    expect(tmpFiles).toHaveLength(0);
    await rm(storageDir, { recursive: true, force: true });
  }, 60_000);

  it('e) Dashboard regression guards: no match_group_members/transactions queries and cold un-analysed load < 2s', async () => {
    const analyst = await loginAs(app, 'analyst@acme.test');

    // 1. Query spy guard: no executed statement in getDashboardSummary/Trends may reference match_group_members or transactions
    const executedSql: string[] = [];
    const client = await appPool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.org_id', $1, true), set_config('app.user_id', $2, true)", [
        acmeId,
        analystId,
      ]);
      const origQuery = client.query.bind(client);
      (client as unknown as { query: (...args: unknown[]) => Promise<unknown> }).query = (
        sql: unknown,
        ...rest: unknown[]
      ) => {
        if (typeof sql === 'string') {
          executedSql.push(sql);
        } else if (sql && typeof sql === 'object' && 'text' in sql) {
          executedSql.push(String((sql as { text: unknown }).text));
        }
        return (origQuery as (...a: unknown[]) => Promise<unknown>)(sql, ...rest);
      };

      await getDashboardSummary(client, acmeId);
      await getDashboardTrends(client, acmeId, { limit: 30 });
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }

    expect(executedSql.length).toBeGreaterThan(0);
    for (const sql of executedSql) {
      expect(sql).not.toMatch(/\bmatch_group_members\b/i);
      expect(sql).not.toMatch(/\btransactions\b/i);
    }

    // 2. Cold bulk-load guard: autovacuum disabled, no ANALYZE, 20k groups -> summary < 2000ms
    const coldTables = ['transactions', 'match_groups', 'match_group_members', 'exceptions'];
    for (const tbl of coldTables) {
      await ownerPool.query(`ALTER TABLE ${tbl} SET (autovacuum_enabled = false)`);
    }
    try {
      const runId = randomUUID();
      const rsRes = await ownerPool.query<{ id: string }>(
        `SELECT id FROM rule_sets WHERE org_id = $1 LIMIT 1`,
        [acmeId],
      );
      await ownerPool.query(
        `INSERT INTO recon_runs (
           id, org_id, rule_set_id, engine_version, scope, as_of, input_fingerprint,
           status, transaction_count, summary, created_by, started_at, finished_at
         )
         VALUES ($1, $2, $3, '1.0.0', '{"dateFrom":null,"dateTo":null,"gatewaySourceIds":null,"bankSourceIds":null}'::jsonb, '2026-03-31', $4, 'succeeded', 20000, '{"MATCHED":20000}'::jsonb, $5, now(), now())`,
        [runId, acmeId, rsRes.rows[0]!.id, 'e'.repeat(64), analystId],
      );
      await ownerPool.query(
        `INSERT INTO match_groups (
           org_id, run_id, group_index, outcome, rule_id, stage, confidence_class,
           currency, evidence, expected_minor, observed_minor, diff_minor
         )
         SELECT $1, $2, g, 'MATCHED', 'stage1.exact_reference', 1, 'high', 'INR', '{}'::jsonb, 10000, 10000, 0
         FROM generate_series(0, 19999) AS g`,
        [acmeId, runId],
      );

      const t0 = performance.now();
      const res = await request(app)
        .get(`/api/v1/orgs/${acmeId}/dashboard/summary?runId=${runId}`)
        .set('Cookie', analyst.cookie);
      const elapsedMs = performance.now() - t0;

      expect(res.status).toBe(200);
      expect(res.body.reconciliation.groups).toBe(20000);
      expect(elapsedMs).toBeLessThan(2000);
    } finally {
      for (const tbl of coldTables) {
        await ownerPool.query(`ALTER TABLE ${tbl} SET (autovacuum_enabled = true)`);
      }
    }
  }, 60_000);
});
