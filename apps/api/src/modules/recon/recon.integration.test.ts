import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { ENGINE_VERSION } from '@reconly/engine';
import {
  DEFAULT_RULE_SET,
  createReconRunResponseSchema,
  matchGroupsListResponseSchema,
  mappingProfileSchema,
  reconRunResponseSchema,
  reconRunsListResponseSchema,
  type MappingProfile,
} from '@reconly/shared';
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
import { handleReconRunJob } from './recon.job.js';
import * as reconRepo from './recon.repo.js';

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

const FORMAT_A_PROFILE: MappingProfile = loadFixtureProfile('gateway-a.json');
const FORMAT_B_PROFILE: MappingProfile = loadFixtureProfile('gateway-b.json');
const BANK_PROFILE: MappingProfile = loadFixtureProfile('bank.json');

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
  timeoutMs = 30_000,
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
  });

  const getBatch = await request(params.app)
    .get(`/api/v1/orgs/${params.orgId}/imports/${batchId}`)
    .set('Cookie', params.cookie);
  const v1 = String(getBatch.body.version);

  const mapRes = await request(params.app)
    .put(`/api/v1/orgs/${params.orgId}/imports/${batchId}/mapping`)
    .set('Origin', WEB_ORIGIN)
    .set('Cookie', params.cookie)
    .set('X-CSRF-Token', params.csrfToken)
    .set('If-Match', v1)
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
  });

  const afterVal = await request(params.app)
    .get(`/api/v1/orgs/${params.orgId}/imports/${batchId}`)
    .set('Cookie', params.cookie);
  const vVal = String(afterVal.body.version);

  const commitRes = await request(params.app)
    .post(`/api/v1/orgs/${params.orgId}/imports/${batchId}/commit`)
    .set('Origin', WEB_ORIGIN)
    .set('Cookie', params.cookie)
    .set('X-CSRF-Token', params.csrfToken)
    .set('If-Match', vVal)
    .set('Idempotency-Key', `commit-${batchId}`);
  expect(commitRes.status).toBe(202);

  await pollUntil(async () => {
    const r = await request(params.app)
      .get(`/api/v1/orgs/${params.orgId}/imports/${batchId}`)
      .set('Cookie', params.cookie);
    return r.body.status === 'committed';
  });

  return batchId;
}

describe('Reconciliation runs & match groups integration (reconly_test)', () => {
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
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'reconly-recon-test-'));
    await ownerPool.query(
      'TRUNCATE exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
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
         ($1, 'Acme Payments Pvt Ltd', 'INR', 'Asia/Kolkata'),
         ($2, 'Northwind Retail', 'INR', 'Asia/Kolkata')`,
      [acmeId, northwindId],
    );

    const usersToCreate = [
      { key: 'admin', email: 'admin@acme.test', name: 'Acme Admin', orgId: acmeId, role: 'admin' },
      { key: 'analyst', email: 'analyst@acme.test', name: 'Acme Analyst', orgId: acmeId, role: 'analyst' },
      { key: 'auditor', email: 'auditor@acme.test', name: 'Acme Auditor', orgId: acmeId, role: 'auditor' },
      { key: 'nwAdmin', email: 'admin@northwind.test', name: 'NW Admin', orgId: northwindId, role: 'admin' },
    ];

    for (const u of usersToCreate) {
      const uRes = await ownerPool.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, display_name)
         VALUES ($1, $2, $3) RETURNING id`,
        [u.email, passwordHash, u.name],
      );
      const userId = uRes.rows[0]!.id;
      userIds[u.key] = userId;
      await ownerPool.query(
        `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, $3)`,
        [u.orgId, userId, u.role],
      );
    }

    // Seed active DEFAULT_RULE_SET for Acme
    const { version: _v, ...configNoVersion } = DEFAULT_RULE_SET;
    const configHash = '0'.repeat(64);
    const rsRes = await ownerPool.query<{ id: string }>(
      `INSERT INTO rule_sets (org_id, version, config, config_hash, note, created_by)
       VALUES ($1, 1, $2::jsonb, $3, 'Default v1', $4)
       RETURNING id`,
      [acmeId, JSON.stringify(DEFAULT_RULE_SET), configHash, userIds.admin],
    );
    await ownerPool.query(
      `INSERT INTO rule_set_activations (org_id, rule_set_id, activated_by, reason)
       VALUES ($1, $2, $3, 'Initial seed')`,
      [acmeId, rsRes.rows[0]!.id, userIds.admin],
    );
    void configNoVersion;
  });

  afterAll(async () => {
    await boss.stop({ graceful: false }).catch(() => undefined);
    await appPool.end();
    await ownerPool.end();
  });

  function buildAppAndWorker() {
    const fileStore = new LocalFileStore(storageDir);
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
    const silentLogger = pino({ level: 'silent' }, new Writable({ write(_c, _e, cb) { cb(); } }));
    return { app, fileStore, silentLogger };
  }

  it('runs reconciliation on committed sample files, matches ground-truth counts, reuses identical runs, and enforces scope/currency/isolation/RLS', async () => {
    const { app, fileStore, silentLogger } = buildAppAndWorker();
    const worker: WorkerHandle = await startWorker({
      databaseUrl: appUrl,
      pool: appPool,
      logger: silentLogger,
      concurrency: 2,
      shutdownSeconds: 5,
      fileStore,
      includeSystemTestJobs: false,
      previewMaxBytes: 1_048_576,
      maxImportRows: 200_000,
    });

    try {
      const analyst = await loginAs(app, 'analyst@acme.test');

      // Create 3 sources: Gateway A, Gateway B, Bank
      const gwARes = await request(app)
        .post(`/api/v1/orgs/${acmeId}/sources`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', analyst.cookie)
        .set('X-CSRF-Token', analyst.csrfToken)
        .send({ kind: 'gateway', name: 'Gateway A' });
      expect(gwARes.status).toBe(201);
      const gwAId = gwARes.body.id as string;

      const gwBRes = await request(app)
        .post(`/api/v1/orgs/${acmeId}/sources`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', analyst.cookie)
        .set('X-CSRF-Token', analyst.csrfToken)
        .send({ kind: 'gateway', name: 'Gateway B' });
      expect(gwBRes.status).toBe(201);
      const gwBId = gwBRes.body.id as string;

      const bankRes = await request(app)
        .post(`/api/v1/orgs/${acmeId}/sources`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', analyst.cookie)
        .set('X-CSRF-Token', analyst.csrfToken)
        .send({ kind: 'bank', name: 'HDFC Bank' });
      expect(bankRes.status).toBe(201);
      const bankId = bankRes.body.id as string;

      // Commit all 3 sample files
      await uploadMapValidateCommit({
        app,
        orgId: acmeId,
        cookie: analyst.cookie,
        csrfToken: analyst.csrfToken,
        sourceId: gwAId,
        filePath: path.resolve(REPO_ROOT, 'samples/gateway-transactions.csv'),
        profile: FORMAT_A_PROFILE,
      });

      await uploadMapValidateCommit({
        app,
        orgId: acmeId,
        cookie: analyst.cookie,
        csrfToken: analyst.csrfToken,
        sourceId: gwBId,
        filePath: path.resolve(REPO_ROOT, 'samples/format-b/gateway-transactions.csv'),
        profile: FORMAT_B_PROFILE,
      });

      await uploadMapValidateCommit({
        app,
        orgId: acmeId,
        cookie: analyst.cookie,
        csrfToken: analyst.csrfToken,
        sourceId: bankId,
        filePath: path.resolve(REPO_ROOT, 'samples/bank-statement.csv'),
        profile: BANK_PROFILE,
      });

      // 1. Run reconciliation scoped to Gateway A + Bank with asOf = 2026-03-31
      const createRes = await request(app)
        .post(`/api/v1/orgs/${acmeId}/recon-runs`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', analyst.cookie)
        .set('X-CSRF-Token', analyst.csrfToken)
        .set('Idempotency-Key', 'recon-gw-a-1')
        .send({
          asOf: '2026-03-31',
          gatewaySourceIds: [gwAId],
          bankSourceIds: [bankId],
        });
      expect(createRes.status).toBe(202);
      const created = createReconRunResponseSchema.parse(createRes.body);
      expect(created.reused).toBe(false);
      expect(created.jobId).toBeTruthy();
      const runAId = created.run.id;

      // Idempotency-Key replay returns same 202
      const replayRes = await request(app)
        .post(`/api/v1/orgs/${acmeId}/recon-runs`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', analyst.cookie)
        .set('X-CSRF-Token', analyst.csrfToken)
        .set('Idempotency-Key', 'recon-gw-a-1')
        .send({
          asOf: '2026-03-31',
          gatewaySourceIds: [gwAId],
          bankSourceIds: [bankId],
        });
      expect(replayRes.status).toBe(202);
      expect(replayRes.body.run.id).toBe(runAId);

      // Poll until succeeded
      await pollUntil(async () => {
        const r = await request(app)
          .get(`/api/v1/orgs/${acmeId}/recon-runs/${runAId}`)
          .set('Cookie', analyst.cookie);
        return r.body.status === 'succeeded';
      });

      const runADetail = reconRunResponseSchema.parse(
        (
          await request(app)
            .get(`/api/v1/orgs/${acmeId}/recon-runs/${runAId}`)
            .set('Cookie', analyst.cookie)
        ).body,
      );
      expect(runADetail.engineVersion).toBe(ENGINE_VERSION);
      expect(runADetail.transactionCount).toBeGreaterThan(0);
      expect(runADetail.summary).not.toBeNull();

      // Verify summary matches samples/ground-truth.json outcome counts
      const gtRaw = JSON.parse(
        readFileSync(path.resolve(REPO_ROOT, 'samples/ground-truth.json'), 'utf8'),
      ) as Array<{ expectedOutcome: string }>;
      const expectedGtCounts: Record<string, number> = {};
      for (const c of gtRaw) {
        if (c.expectedOutcome === 'REJECTED_AT_IMPORT') continue;
        expectedGtCounts[c.expectedOutcome] = (expectedGtCounts[c.expectedOutcome] ?? 0) + 1;
      }
      expect(runADetail.summary!.MATCHED).toBe(expectedGtCounts.MATCHED ?? 0);
      expect(runADetail.summary!.FEE_OR_TAX_DIFFERENCE).toBe(
        expectedGtCounts.FEE_OR_TAX_DIFFERENCE ?? 0,
      );
      expect(runADetail.summary!.AMOUNT_MISMATCH).toBe(expectedGtCounts.AMOUNT_MISMATCH ?? 0);
      expect(runADetail.summary!.REQUIRES_REVIEW).toBe(expectedGtCounts.REQUIRES_REVIEW ?? 0);
      expect(runADetail.summary!.DUPLICATE).toBe(expectedGtCounts.DUPLICATE ?? 0);
      expect(runADetail.summary!.MISSING_IN_BANK).toBe(expectedGtCounts.MISSING_IN_BANK ?? 0);
      expect(runADetail.summary!.MISSING_IN_GATEWAY).toBe(
        expectedGtCounts.MISSING_IN_GATEWAY ?? 0,
      );
      expect(runADetail.summary!.PENDING_OR_DELAYED).toBe(
        expectedGtCounts.PENDING_OR_DELAYED ?? 0,
      );

      // Paginate through all match groups & verify hydrated members
      const allGroups = [];
      let cursor: string | null = null;
      do {
        const qs = new URLSearchParams({ limit: '100' });
        if (cursor !== null) qs.set('cursor', cursor);
        const gRes = await request(app)
          .get(`/api/v1/orgs/${acmeId}/recon-runs/${runAId}/groups?${qs.toString()}`)
          .set('Cookie', analyst.cookie);
        expect(gRes.status).toBe(200);
        const parsed = matchGroupsListResponseSchema.parse(gRes.body);
        allGroups.push(...parsed.items);
        cursor = parsed.nextCursor;
      } while (cursor !== null);

      const totalGroupsFromSummary = Object.values(runADetail.summary!).reduce<number>(
        (acc, v) => (typeof v === 'number' ? acc + v : acc),
        0,
      );
      expect(allGroups.length).toBe(totalGroupsFromSummary);
      expect(allGroups[0]!.members.length).toBeGreaterThan(0);
      expect(allGroups[0]!.members[0]!.sourceName).toBeTruthy();

      // Filter groups by outcome & stage
      const filteredRes = await request(app)
        .get(`/api/v1/orgs/${acmeId}/recon-runs/${runAId}/groups?outcome=REQUIRES_REVIEW&stage=4`)
        .set('Cookie', analyst.cookie);
      expect(filteredRes.status).toBe(200);
      expect(filteredRes.body.items.length).toBe(runADetail.summary!.REQUIRES_REVIEW);

      // 2. Re-running with identical scope/ruleSet/asOf returns 200 reused: true
      const reusedRes = await request(app)
        .post(`/api/v1/orgs/${acmeId}/recon-runs`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', analyst.cookie)
        .set('X-CSRF-Token', analyst.csrfToken)
        .send({
          asOf: '2026-03-31',
          gatewaySourceIds: [gwAId],
          bankSourceIds: [bankId],
        });
      expect(reusedRes.status).toBe(200);
      const reusedParsed = createReconRunResponseSchema.parse(reusedRes.body);
      expect(reusedParsed.reused).toBe(true);
      expect(reusedParsed.jobId).toBeNull();
      expect(reusedParsed.run.id).toBe(runAId);
      expect(reusedParsed.run.fromCache).toBe(true);

      // 3. Empty scope (future dates) succeeds with 0 transactions & 0 groups
      const emptyRes = await request(app)
        .post(`/api/v1/orgs/${acmeId}/recon-runs`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', analyst.cookie)
        .set('X-CSRF-Token', analyst.csrfToken)
        .send({
          asOf: '2026-03-31',
          dateFrom: '2030-01-01',
          dateTo: '2030-01-31',
        });
      expect(emptyRes.status).toBe(202);
      const emptyRunId = emptyRes.body.run.id as string;
      await pollUntil(async () => {
        const r = await request(app)
          .get(`/api/v1/orgs/${acmeId}/recon-runs/${emptyRunId}`)
          .set('Cookie', analyst.cookie);
        return r.body.status === 'succeeded';
      });
      const emptyDetail = (
        await request(app)
          .get(`/api/v1/orgs/${acmeId}/recon-runs/${emptyRunId}`)
          .set('Cookie', analyst.cookie)
      ).body;
      expect(emptyDetail.transactionCount).toBe(0);
      expect(emptyDetail.summary.MATCHED).toBe(0);

      // List runs pagination
      const listRes = await request(app)
        .get(`/api/v1/orgs/${acmeId}/recon-runs?limit=1`)
        .set('Cookie', analyst.cookie);
      expect(listRes.status).toBe(200);
      const listParsed = reconRunsListResponseSchema.parse(listRes.body);
      expect(listParsed.items.length).toBe(1);
      expect(listParsed.nextCursor).toBeTruthy();

      // 4. Tenant isolation: Northwind admin cannot see Acme runs or pass Acme sources
      const nwAdmin = await loginAs(app, 'admin@northwind.test');
      const crossGet = await request(app)
        .get(`/api/v1/orgs/${northwindId}/recon-runs/${runAId}`)
        .set('Cookie', nwAdmin.cookie);
      expect(crossGet.status).toBe(404);

      const crossGroups = await request(app)
        .get(`/api/v1/orgs/${northwindId}/recon-runs/${runAId}/groups`)
        .set('Cookie', nwAdmin.cookie);
      expect(crossGroups.status).toBe(404);

      const crossSource = await request(app)
        .post(`/api/v1/orgs/${acmeId}/recon-runs`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', nwAdmin.cookie)
        .set('X-CSRF-Token', nwAdmin.csrfToken)
        .send({ asOf: '2026-03-31' });
      expect(crossSource.status).toBe(404);

      // 5. RLS fail-closed & append-only checks for reconly_app
      await expect(
        appPool.query('SELECT id FROM recon_runs'),
      ).resolves.toMatchObject({ rowCount: 0 });
      await expect(
        appPool.query('SELECT id FROM match_groups'),
      ).resolves.toMatchObject({ rowCount: 0 });
      await expect(
        appPool.query('SELECT group_id FROM match_group_members'),
      ).resolves.toMatchObject({ rowCount: 0 });

      await expect(appPool.query('DELETE FROM recon_runs')).rejects.toThrow(/permission denied/i);
      await expect(appPool.query('TRUNCATE recon_runs')).rejects.toThrow(/permission denied/i);
      await expect(appPool.query('UPDATE match_groups SET stage = 1')).rejects.toThrow(
        /permission denied/i,
      );
      await expect(appPool.query('DELETE FROM match_groups')).rejects.toThrow(
        /permission denied/i,
      );
      await expect(appPool.query('TRUNCATE match_groups')).rejects.toThrow(
        /permission denied/i,
      );
      await expect(
        appPool.query("UPDATE match_group_members SET role = 'bank'"),
      ).rejects.toThrow(/permission denied/i);
      await expect(appPool.query('DELETE FROM match_group_members')).rejects.toThrow(
        /permission denied/i,
      );
      await expect(appPool.query('TRUNCATE match_group_members')).rejects.toThrow(
        /permission denied/i,
      );
    } finally {
      await worker.stop();
      await rm(storageDir, { recursive: true, force: true });
    }
  }, 60_000);

  it('partitions by currency (INR vs USD never cross-match), handles concurrent duplicate race cleanly, and rolls back atomically on DB error', async () => {
    // Insert minimal sources, raw_records, and transactions directly via ownerPool
    const gwId = '20000000-0000-4000-8000-000000000001';
    const bkId = '20000000-0000-4000-8000-000000000002';
    const batchGwId = '30000000-0000-4000-8000-000000000001';
    const batchBkId = '30000000-0000-4000-8000-000000000002';

    await ownerPool.query(
      `INSERT INTO data_sources (id, org_id, kind, name, created_by)
       VALUES ($1, $3, 'gateway', 'Multi-Currency GW', $4),
              ($2, $3, 'bank', 'Multi-Currency Bank', $4)`,
      [gwId, bkId, acmeId, userIds.analyst],
    );
    await ownerPool.query(
      `INSERT INTO import_batches (id, org_id, source_id, file_sha256, storage_key, original_filename, size_bytes, status, uploaded_by)
       VALUES ($1, $3, $4, $5, 'k1', 'gw.csv', 10, 'committed', $6),
              ($2, $3, $7, $8, 'k2', 'bk.csv', 10, 'committed', $6)`,
      [batchGwId, batchBkId, acmeId, gwId, 'a'.repeat(64), userIds.analyst, bkId, 'b'.repeat(64)],
    );

    const txRows = [
      { id: '40000000-0000-4000-8000-000000000001', src: gwId, batch: batchGwId, kind: 'payment', dir: 'credit', cur: 'INR', ref: 'SHARED_REF' },
      { id: '40000000-0000-4000-8000-000000000002', src: bkId, batch: batchBkId, kind: 'bank_credit', dir: 'credit', cur: 'INR', ref: 'SHARED_REF' },
      { id: '40000000-0000-4000-8000-000000000003', src: gwId, batch: batchGwId, kind: 'payment', dir: 'credit', cur: 'USD', ref: 'SHARED_REF' },
      { id: '40000000-0000-4000-8000-000000000004', src: bkId, batch: batchBkId, kind: 'bank_credit', dir: 'credit', cur: 'USD', ref: 'SHARED_REF' },
    ];
    for (let i = 0; i < txRows.length; i++) {
      const t = txRows[i]!;
      const rawId = `50000000-0000-4000-8000-00000000000${i + 1}`;
      await ownerPool.query(
        `INSERT INTO raw_records (id, org_id, source_id, batch_id, row_number, payload, row_hash)
         VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, $6)`,
        [rawId, acmeId, t.src, t.batch, i + 2, String(i).repeat(64)],
      );
      await ownerPool.query(
        `INSERT INTO transactions (
           id, org_id, source_id, batch_id, raw_record_id, kind, direction, reference,
           amount_minor, currency, gross_minor, fee_minor, tax_minor, net_minor,
           occurred_at, occurred_at_precision, value_date
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 10000, $9, $10, $11, $12, $13, '2026-03-10T10:00:00Z', 'datetime', '2026-03-10')`,
        [
          t.id,
          acmeId,
          t.src,
          t.batch,
          rawId,
          t.kind,
          t.dir,
          t.ref,
          t.cur,
          t.src === gwId ? 10000 : null,
          t.src === gwId ? 0 : null,
          t.src === gwId ? 0 : null,
          t.src === gwId ? 10000 : null,
        ],
      );
    }

    const { app } = buildAppAndWorker();
    const analyst = await loginAs(app, 'analyst@acme.test');

    // Run 1 via job handler directly
    const r1 = await request(app)
      .post(`/api/v1/orgs/${acmeId}/recon-runs`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .send({ asOf: '2026-03-31' });
    expect(r1.status).toBe(202);
    const run1Id = r1.body.run.id as string;

    const silentLogger = pino({ level: 'silent' }, new Writable({ write(_c, _e, cb) { cb(); } }));
    const makeJobCtx = (attempts = 1) => ({
      job: { id: '00000000-0000-4000-8000-000000000001', orgId: acmeId, type: 'recon.run', attempts, requestId: 'req-1', createdBy: analyst.userId },
      ctx: { orgId: acmeId, userId: analyst.userId, role: 'analyst' as const },
      log: silentLogger,
      setProgress: async () => undefined,
      isCancelled: async () => false,
    });

    // Simulate a second queued run before run1 finishes (race condition)
    const rsIdRes = await ownerPool.query<{ id: string }>(
      `SELECT id FROM rule_sets WHERE org_id = $1 LIMIT 1`,
      [acmeId],
    );
    const run2Id = '60000000-0000-4000-8000-000000000002';
    await ownerPool.query(
      `INSERT INTO recon_runs (id, org_id, rule_set_id, engine_version, scope, as_of, status, created_by)
       VALUES ($1, $2, $3, $4, '{"dateFrom":null,"dateTo":null,"gatewaySourceIds":null,"bankSourceIds":null}'::jsonb, '2026-03-31', 'queued', $5)`,
      [run2Id, acmeId, rsIdRes.rows[0]!.id, ENGINE_VERSION, analyst.userId],
    );

    // Execute run1 -> succeeds with 2 MATCHED groups (1 INR, 1 USD)
    await handleReconRunJob({ pool: appPool }, makeJobCtx(), {
      orgId: acmeId,
      userId: analyst.userId,
      runId: run1Id,
    });

    const run1Detail = await request(app)
      .get(`/api/v1/orgs/${acmeId}/recon-runs/${run1Id}`)
      .set('Cookie', analyst.cookie);
    expect(run1Detail.body.status).toBe('succeeded');
    expect(run1Detail.body.summary.MATCHED).toBe(2);

    // Execute run2 -> detects duplicate_of_existing_run and writes 0 groups
    const run2Out = await handleReconRunJob({ pool: appPool }, makeJobCtx(), {
      orgId: acmeId,
      userId: analyst.userId,
      runId: run2Id,
    });
    expect(run2Out.reason).toBe('duplicate_of_existing_run');
    const run2Detail = await request(app)
      .get(`/api/v1/orgs/${acmeId}/recon-runs/${run2Id}`)
      .set('Cookie', analyst.cookie);
    expect(run2Detail.body.status).toBe('failed');
    expect(run2Detail.body.failure.code).toBe('duplicate_of_existing_run');
    const run2Groups = await ownerPool.query(
      `SELECT count(*)::int AS cnt FROM match_groups WHERE run_id = $1`,
      [run2Id],
    );
    expect(run2Groups.rows[0]!.cnt).toBe(0);

    // Atomicity rollback test: insert run3, force failure during persistSucceededRunResults
    const run3Id = '60000000-0000-4000-8000-000000000003';
    await ownerPool.query(
      `INSERT INTO recon_runs (id, org_id, rule_set_id, engine_version, scope, as_of, status, created_by)
       VALUES ($1, $2, $3, $4, '{"dateFrom":null,"dateTo":null,"gatewaySourceIds":null,"bankSourceIds":null}'::jsonb, '2026-03-30', 'queued', $5)`,
      [run3Id, acmeId, rsIdRes.rows[0]!.id, ENGINE_VERSION, analyst.userId],
    );

    // Spy/mock failure by calling persistSucceededRunResults with a bogus transaction_id in a group?
    // Even simpler: test persistSucceededRunResults atomicity directly with a bogus member transactionId (FK violation)!
    await expect(
      reconRepo.withTenantRepeatableRead(appPool, { orgId: acmeId, userId: analyst.userId, role: 'analyst' }, async () => undefined),
    ).resolves.toBeUndefined();

    const client = await appPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('app.org_id', $1, true), set_config('app.user_id', $2, true)",
        [acmeId, analyst.userId],
      );
      await expect(
        reconRepo.persistSucceededRunResults(client, {
          ctx: { orgId: acmeId, userId: analyst.userId, role: 'analyst' },
          runId: run3Id,
          ruleSetId: rsIdRes.rows[0]!.id,
          ruleSetVersion: 1,
          engineVersion: ENGINE_VERSION,
          asOf: '2026-03-30',
          inputFingerprint: 'c'.repeat(64),
          transactionCount: 1,
          summary: {
            MATCHED: 1,
            FEE_OR_TAX_DIFFERENCE: 0,
            AMOUNT_MISMATCH: 0,
            AMBIGUOUS: 0,
            REQUIRES_REVIEW: 0,
            MISSING_IN_BANK: 0,
            MISSING_IN_GATEWAY: 0,
            PENDING_OR_DELAYED: 0,
            DUPLICATE: 0,
          },
          groups: [
            {
              outcome: 'MATCHED',
              ruleId: 'stage1.exact_reference',
              stage: 1,
              confidenceClass: 'high',
              evidence: {},
              expectedMinor: 100n,
              observedMinor: 100n,
              diffMinor: 0n,
              members: [{ transactionId: '99999999-9999-4000-8000-000000000099', role: 'gateway' }],
            },
          ],
          inScopeTxIds: new Set(['99999999-9999-4000-8000-000000000099']),
          requestId: 'req-rollback',
        }),
      ).rejects.toThrow();
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }

    const run3Check = await ownerPool.query<{ status: string }>(
      `SELECT status FROM recon_runs WHERE id = $1`,
      [run3Id],
    );
    expect(run3Check.rows[0]!.status).toBe('queued');
    const run3Groups = await ownerPool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM match_groups WHERE run_id = $1`,
      [run3Id],
    );
    expect(run3Groups.rows[0]!.cnt).toBe(0);

    await rm(storageDir, { recursive: true, force: true });
  }, 30_000);
});

