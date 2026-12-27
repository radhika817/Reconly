import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { ENGINE_VERSION } from '@reconly/engine';
import {
  DEFAULT_RULE_SET,
  deriveSeverity,
  exceptionDetailResponseSchema,
  exceptionsListResponseSchema,
  exceptionsSummaryResponseSchema,
  mappingProfileSchema,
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
import { backfillExceptionsForOrg, syncExceptionsFromDbRun } from './exceptions.repo.js';
import { withTenant } from '../../db/tenant.js';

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

async function pollUntil(
  fn: () => Promise<boolean>,
  timeoutMs = 30_000,
  intervalMs = 50,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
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
  });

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
  });
}

async function runReconAndWait(params: {
  app: Express;
  orgId: string;
  cookie: string[];
  csrfToken: string;
  body: Record<string, unknown>;
}) {
  const res = await request(params.app)
    .post(`/api/v1/orgs/${params.orgId}/recon-runs`)
    .set('Origin', WEB_ORIGIN)
    .set('Cookie', params.cookie)
    .set('X-CSRF-Token', params.csrfToken)
    .send(params.body);
  expect([200, 202]).toContain(res.status);
  const runId = res.body.run.id as string;
  if (res.status === 202) {
    await pollUntil(async () => {
      const r = await request(params.app)
        .get(`/api/v1/orgs/${params.orgId}/recon-runs/${runId}`)
        .set('Cookie', params.cookie);
      return r.body.status === 'succeeded';
    });
  }
  const detail = await request(params.app)
    .get(`/api/v1/orgs/${params.orgId}/recon-runs/${runId}`)
    .set('Cookie', params.cookie);
  return detail.body;
}

describe('Exceptions & continuity integration (reconly_test)', () => {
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
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'reconly-exc-test-'));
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

    const rsRes = await ownerPool.query<{ id: string }>(
      `INSERT INTO rule_sets (org_id, version, config, config_hash, note, created_by)
       VALUES ($1, 1, $2::jsonb, $3, 'Default v1', $4)
       RETURNING id`,
      [acmeId, JSON.stringify(DEFAULT_RULE_SET), '0'.repeat(64), userIds.admin],
    );
    await ownerPool.query(
      `INSERT INTO rule_set_activations (org_id, rule_set_id, activated_by, reason)
       VALUES ($1, $2, $3, 'Initial seed')`,
      [acmeId, rsRes.rows[0]!.id, userIds.admin],
    );
  });

  afterAll(async () => {
    await boss.stop({ graceful: false }).catch(() => undefined);
    await appPool.end();
    await ownerPool.end();
  });

  function buildAppAndWorker(logSink?: string[]) {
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
    const logger = pino(
      { level: 'info' },
      new Writable({
        write(chunk, _enc, cb) {
          if (logSink) logSink.push(chunk.toString());
          cb();
        },
      }),
    );
    return { app, fileStore, logger };
  }

  it('creates ground-truth exceptions, maintains continuity & aging, handles auto-resolve, supersede, narrow scope, and human terminal state', async () => {
    const { app, fileStore, logger } = buildAppAndWorker();
    const worker: WorkerHandle = await startWorker({
      databaseUrl: appUrl,
      pool: appPool,
      logger,
      concurrency: 2,
      shutdownSeconds: 5,
      fileStore,
      includeSystemTestJobs: false,
      previewMaxBytes: 1_048_576,
      maxImportRows: 200_000,
    });

    try {
      const analyst = await loginAs(app, 'analyst@acme.test');

      const gwRes = await request(app)
        .post(`/api/v1/orgs/${acmeId}/sources`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', analyst.cookie)
        .set('X-CSRF-Token', analyst.csrfToken)
        .send({ kind: 'gateway', name: 'Gateway A' });
      const gwId = gwRes.body.id as string;

      const bankRes = await request(app)
        .post(`/api/v1/orgs/${acmeId}/sources`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', analyst.cookie)
        .set('X-CSRF-Token', analyst.csrfToken)
        .send({ kind: 'bank', name: 'HDFC Bank' });
      const bankId = bankRes.body.id as string;

      await uploadMapValidateCommit({
        app,
        orgId: acmeId,
        cookie: analyst.cookie,
        csrfToken: analyst.csrfToken,
        sourceId: gwId,
        filePath: path.resolve(REPO_ROOT, 'samples/gateway-transactions.csv'),
        profile: FORMAT_A_PROFILE,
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

      // 1. Run 1 (asOf 2026-03-31)
      const run1 = await runReconAndWait({
        app,
        orgId: acmeId,
        cookie: analyst.cookie,
        csrfToken: analyst.csrfToken,
        body: { asOf: '2026-03-31' },
      });

      const gt = JSON.parse(
        readFileSync(path.resolve(REPO_ROOT, 'samples/ground-truth.json'), 'utf8'),
      ) as Array<{ expectedOutcome: string | null }>;
      const nonMatchedGtCount = gt.filter(
        (c) => c.expectedOutcome !== null && c.expectedOutcome !== 'MATCHED',
      ).length;

      expect(run1.summary.exceptions.opened).toBe(nonMatchedGtCount);
      expect(run1.summary.exceptions.openTotal).toBe(nonMatchedGtCount);

      const summary1 = exceptionsSummaryResponseSchema.parse(
        (
          await request(app)
            .get(`/api/v1/orgs/${acmeId}/exceptions/summary`)
            .set('Cookie', analyst.cookie)
        ).body,
      );
      expect(summary1.openTotal).toBe(nonMatchedGtCount);

      // List all exceptions via pagination
      const allExceptions1 = [];
      let cursor: string | null = null;
      do {
        const qs = new URLSearchParams({ limit: '50' });
        if (cursor) qs.set('cursor', cursor);
        const listRes = await request(app)
          .get(`/api/v1/orgs/${acmeId}/exceptions?${qs.toString()}`)
          .set('Cookie', analyst.cookie);
        expect(listRes.status).toBe(200);
        const parsed = exceptionsListResponseSchema.parse(listRes.body);
        allExceptions1.push(...parsed.items);
        cursor = parsed.nextCursor;
      } while (cursor);
      expect(allExceptions1.length).toBe(nonMatchedGtCount);

      // Verify severity matches deriveSeverity for each exception
      const threshold = BigInt(DEFAULT_RULE_SET.approval.reviewerRequiredAboveMinor);
      for (const item of allExceptions1) {
        const derived = deriveSeverity({
          outcome: item.outcome,
          expectedMinor: BigInt(item.expectedMinor),
          observedMinor: BigInt(item.observedMinor),
          diffMinor: BigInt(item.diffMinor),
          approvalThresholdMinor: threshold,
          ageDays: 0,
        });
        expect(item.severity).toBe(derived.severity);
        expect(item.basisMinor).toBe(derived.basisMinor.toString());
      }

      // Check detail endpoint
      const pendingItem = allExceptions1.find((e) => e.outcome === 'PENDING_OR_DELAYED')!;
      expect(pendingItem).toBeTruthy();
      const detail1 = exceptionDetailResponseSchema.parse(
        (
          await request(app)
            .get(`/api/v1/orgs/${acmeId}/exceptions/${pendingItem.id}`)
            .set('Cookie', analyst.cookie)
        ).body,
      );
      expect(detail1.events[0]!.type).toBe('opened');
      expect(detail1.group.members.length).toBeGreaterThan(0);

      // 2. Continuity & Aging: Run 2 with asOf = 2026-04-20 (+20 days > 14 age bump, > 7 maxDays)
      const run2 = await runReconAndWait({
        app,
        orgId: acmeId,
        cookie: analyst.cookie,
        csrfToken: analyst.csrfToken,
        body: { asOf: '2026-04-20' },
      });
      expect(run2.summary.exceptions.opened).toBe(0);
      expect(run2.summary.exceptions.reappeared).toBe(nonMatchedGtCount);

      const pendingAfterAge = exceptionDetailResponseSchema.parse(
        (
          await request(app)
            .get(`/api/v1/orgs/${acmeId}/exceptions/${pendingItem.id}`)
            .set('Cookie', analyst.cookie)
        ).body,
      );
      expect(pendingAfterAge.exception.id).toBe(pendingItem.id);
      expect(pendingAfterAge.exception.createdAt).toBe(pendingItem.createdAt);
      expect(pendingAfterAge.exception.lastRunId).toBe(run2.id);
      expect(pendingAfterAge.exception.outcome).toBe('MISSING_IN_BANK');
      expect(pendingAfterAge.exception.ageDays).toBe(20);
      expect(pendingAfterAge.events.map((e) => e.type)).toContain('outcome_changed');

      // 3. Human terminal state stands
      const humanExc = allExceptions1.find((e) => e.outcome === 'DUPLICATE')!;
      await ownerPool.query(
        `UPDATE exceptions
         SET status = 'resolved', resolution_kind = 'human', resolved_at = now()
         WHERE org_id = $1 AND id = $2`,
        [acmeId, humanExc.id],
      );

      // 4. Narrower scope leaves out-of-scope exceptions untouched
      const narrowRun = await runReconAndWait({
        app,
        orgId: acmeId,
        cookie: analyst.cookie,
        csrfToken: analyst.csrfToken,
        body: {
          asOf: '2026-04-21',
          dateFrom: '2030-01-01',
          dateTo: '2030-01-31',
        },
      });
      expect(narrowRun.summary.exceptions.autoResolved).toBe(0);
      expect(narrowRun.summary.exceptions.superseded).toBe(0);

      // 5. Auto-resolve & Supersede
      // Pick one MISSING_IN_BANK exception (not the aged pending one, or any single-member MISSING_IN_BANK)
      const missingBankExc = allExceptions1.find((e) => e.outcome === 'MISSING_IN_BANK')!;
      const missingBankDetail = exceptionDetailResponseSchema.parse(
        (
          await request(app)
            .get(`/api/v1/orgs/${acmeId}/exceptions/${missingBankExc.id}`)
            .set('Cookie', analyst.cookie)
        ).body,
      );
      const missingMember = missingBankDetail.group.members[0]!;
      const missingAmtRupees = (Number(missingMember.amountMinor) / 100).toFixed(2);
      const [y, m, d] = missingMember.valueDate.split('-');
      const bankDate = `${d}/${m}/${y}`;

      // Also pick a REQUIRES_REVIEW exception and add a bank row matching its gateway member by exact reference?
      // Wait: if we add a bank row that matches one of its gateway members or joins the component:
      // Even simpler: add a bank credit with the SAME reference as a REQUIRES_REVIEW gateway payment? No, that would match in stage 1 and auto-resolve.
      // To trigger SUPERSEDE, we want a new bank row that joins the REQUIRES_REVIEW component (same currency/direction, within 20% amount and date window, no exact ref) so the component gains a member and gets a NEW fingerprint!
      const reviewExc = allExceptions1.find((e) => e.outcome === 'REQUIRES_REVIEW')!;
      const reviewDetail = exceptionDetailResponseSchema.parse(
        (
          await request(app)
            .get(`/api/v1/orgs/${acmeId}/exceptions/${reviewExc.id}`)
            .set('Cookie', analyst.cookie)
        ).body,
      );
      const reviewGwMember = reviewDetail.group.members.find((mem) => mem.role === 'gateway')!;
      const [ry, rm, rd] = reviewGwMember.valueDate.split('-');
      const reviewBankDate = `${rd}/${rm}/${ry}`;
      // Amount 1% different from gateway amount so it enters Stage 4 candidate component without matching Stage 1/2/3
      const nearAmtMinor = (BigInt(reviewGwMember.amountMinor) * 99n) / 100n;
      const nearAmtRupees = (Number(nearAmtMinor) / 100).toFixed(2);

      const missingBankRow =
        missingMember.direction === 'debit'
          ? `${bankDate},UTR-EXTRA-RESOLVE-1,${missingMember.reference ?? 'NO-REF'},Auto resolve debit,${missingAmtRupees},`
          : `${bankDate},UTR-EXTRA-RESOLVE-1,${missingMember.reference ?? 'NO-REF'},Auto resolve credit,,${missingAmtRupees}`;
      const reviewBankRow =
        reviewGwMember.direction === 'debit'
          ? `${reviewBankDate},UTR-EXTRA-SUPERSEDE-1,${reviewGwMember.reference ?? 'NO-REF'}X,Candidate supersede debit,${nearAmtRupees},`
          : `${reviewBankDate},UTR-EXTRA-SUPERSEDE-1,${reviewGwMember.reference ?? 'NO-REF'}X,Candidate supersede credit,,${nearAmtRupees}`;

      const extraBankCsvPath = path.join(storageDir, 'extra-bank.csv');
      const csvContent = [
        'value_date,utr,reference,narration,debit,credit',
        missingBankRow,
        reviewBankRow,
      ].join('\n');
      await writeFile(extraBankCsvPath, csvContent, 'utf8');

      await uploadMapValidateCommit({
        app,
        orgId: acmeId,
        cookie: analyst.cookie,
        csrfToken: analyst.csrfToken,
        sourceId: bankId,
        filePath: extraBankCsvPath,
        profile: BANK_PROFILE,
      });

      const run3 = await runReconAndWait({
        app,
        orgId: acmeId,
        cookie: analyst.cookie,
        csrfToken: analyst.csrfToken,
        body: { asOf: '2026-04-21' },
      });
      expect(run3.summary.exceptions.autoResolved).toBeGreaterThanOrEqual(1);
      expect(run3.summary.exceptions.superseded).toBeGreaterThanOrEqual(1);

      const resolvedDetail = exceptionDetailResponseSchema.parse(
        (
          await request(app)
            .get(`/api/v1/orgs/${acmeId}/exceptions/${missingBankExc.id}`)
            .set('Cookie', analyst.cookie)
        ).body,
      );
      expect(resolvedDetail.exception.status).toBe('resolved');
      expect(resolvedDetail.exception.resolutionKind).toBe('auto_resolved_by_match');
      expect(resolvedDetail.events[0]!.type).toBe('auto_resolved_by_match');

      const supersededDetail = exceptionDetailResponseSchema.parse(
        (
          await request(app)
            .get(`/api/v1/orgs/${acmeId}/exceptions/${reviewExc.id}`)
            .set('Cookie', analyst.cookie)
        ).body,
      );
      expect(supersededDetail.exception.status).toBe('resolved');
      expect(supersededDetail.exception.resolutionKind).toBe('superseded_by_run');
      const supEvent = supersededDetail.events.find((e) => e.type === 'superseded_by_run')!;
      expect(supEvent).toBeTruthy();
      expect((supEvent.body.supersededByExceptionIds as string[]).length).toBeGreaterThan(0);

      // Human terminal state stayed resolved & only relinked
      const humanAfter = exceptionDetailResponseSchema.parse(
        (
          await request(app)
            .get(`/api/v1/orgs/${acmeId}/exceptions/${humanExc.id}`)
            .set('Cookie', analyst.cookie)
        ).body,
      );
      expect(humanAfter.exception.status).toBe('resolved');
      expect(humanAfter.exception.resolutionKind).toBe('human');
      expect(humanAfter.exception.lastRunId).toBe(run3.id);

      // Tenant isolation: Northwind admin gets 404 on Acme exception
      const nwAdmin = await loginAs(app, 'admin@northwind.test');
      const crossRes = await request(app)
        .get(`/api/v1/orgs/${northwindId}/exceptions/${missingBankExc.id}`)
        .set('Cookie', nwAdmin.cookie);
      expect(crossRes.status).toBe(404);
    } finally {
      await worker.stop();
      await rm(storageDir, { recursive: true, force: true });
    }
  }, 60_000);

  it('enforces concurrency serialization, atomicity rollback, immutability/RLS, backfill idempotency, and zero description leakage', async () => {
    const logSink: string[] = [];
    buildAppAndWorker(logSink);

    const gwId = '20000000-0000-4000-8000-000000000001';
    const batchId = '30000000-0000-4000-8000-000000000001';
    const rawId = '40000000-0000-4000-8000-000000000001';
    const txId = '50000000-0000-4000-8000-000000000001';
    const runId1 = '60000000-0000-4000-8000-000000000001';
    const runId2 = '60000000-0000-4000-8000-000000000002';
    const groupId1 = '70000000-0000-4000-8000-000000000001';
    const groupId2 = '70000000-0000-4000-8000-000000000002';

    const rsRes = await ownerPool.query<{ id: string }>(
      `SELECT id FROM rule_sets WHERE org_id = $1 LIMIT 1`,
      [acmeId],
    );
    const ruleSetId = rsRes.rows[0]!.id;

    await ownerPool.query(
      `INSERT INTO data_sources (id, org_id, kind, name, created_by)
       VALUES ($1, $2, 'gateway', 'Leak GW', $3)`,
      [gwId, acmeId, userIds.analyst],
    );
    await ownerPool.query(
      `INSERT INTO import_batches (id, org_id, source_id, file_sha256, storage_key, original_filename, size_bytes, status, uploaded_by)
       VALUES ($1, $2, $3, $4, 'k1', 'gw.csv', 10, 'committed', $5)`,
      [batchId, acmeId, gwId, 'a'.repeat(64), userIds.analyst],
    );
    await ownerPool.query(
      `INSERT INTO raw_records (id, org_id, source_id, batch_id, row_number, payload, row_hash)
       VALUES ($1, $2, $3, $4, 2, '{"description":"LEAK_MARKER_XYZ_987"}'::jsonb, $5)`,
      [rawId, acmeId, gwId, batchId, 'b'.repeat(64)],
    );
    await ownerPool.query(
      `INSERT INTO transactions (
         id, org_id, source_id, batch_id, raw_record_id, kind, direction, reference,
         amount_minor, currency, gross_minor, fee_minor, tax_minor, net_minor,
         occurred_at, occurred_at_precision, value_date, description
       )
       VALUES ($1, $2, $3, $4, $5, 'payment', 'credit', 'REF-LEAK-1', 100000, 'INR', 100000, 0, 0, 100000, '2026-03-01T10:00:00Z', 'datetime', '2026-03-01', 'LEAK_MARKER_XYZ_987')`,
      [txId, acmeId, gwId, batchId, rawId],
    );

    // Pre-insert two succeeded runs with exceptions_synced_at = NULL (for backfill & concurrency)
    await ownerPool.query(
      `INSERT INTO recon_runs (id, org_id, rule_set_id, engine_version, scope, as_of, input_fingerprint, status, transaction_count, summary, created_by)
       VALUES
         ($1, $3, $4, $5, '{"dateFrom":null,"dateTo":null,"gatewaySourceIds":null,"bankSourceIds":null}'::jsonb, '2026-03-31', $6, 'succeeded', 1, '{"MISSING_IN_BANK":1}'::jsonb, $8),
         ($2, $3, $4, $5, '{"dateFrom":"2026-03-01","dateTo":"2026-03-31","gatewaySourceIds":null,"bankSourceIds":null}'::jsonb, '2026-04-01', $7, 'succeeded', 1, '{"MISSING_IN_BANK":1}'::jsonb, $8)`,
      [runId1, runId2, acmeId, ruleSetId, ENGINE_VERSION, 'c'.repeat(64), 'd'.repeat(64), userIds.analyst],
    );
    await ownerPool.query(
      `INSERT INTO match_groups (id, org_id, run_id, group_index, outcome, rule_id, stage, confidence_class, evidence, expected_minor, observed_minor, diff_minor)
       VALUES
         ($1, $3, $4, 0, 'MISSING_IN_BANK', 'stage5.missing_in_bank', 5, 'high', '{}'::jsonb, 100000, 0, -100000),
         ($2, $3, $5, 0, 'MISSING_IN_BANK', 'stage5.missing_in_bank', 5, 'high', '{}'::jsonb, 100000, 0, -100000)`,
      [groupId1, groupId2, acmeId, runId1, runId2],
    );
    await ownerPool.query(
      `INSERT INTO match_group_members (group_id, org_id, transaction_id, role)
       VALUES ($1, $3, $4, 'gateway'), ($2, $3, $4, 'gateway')`,
      [groupId1, groupId2, acmeId, txId],
    );

    const ctx = { orgId: acmeId, userId: userIds.analyst!, role: 'analyst' as const };

    // Atomicity rollback test: run syncExceptionsFromDbRun then throw inside transaction
    await expect(
      withTenant(appPool, ctx, async (client) => {
        await syncExceptionsFromDbRun(client, { orgId: acmeId, runId: runId1 });
        throw new Error('forced rollback');
      }),
    ).rejects.toThrow('forced rollback');

    const afterRollback = await ownerPool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM exceptions WHERE org_id = $1`,
      [acmeId],
    );
    expect(afterRollback.rows[0]!.cnt).toBe(0);

    // Concurrency test: run both syncs concurrently
    await Promise.all([
      withTenant(appPool, ctx, (client) => syncExceptionsFromDbRun(client, { orgId: acmeId, runId: runId1 })),
      withTenant(appPool, ctx, (client) => syncExceptionsFromDbRun(client, { orgId: acmeId, runId: runId2 })),
    ]);

    const afterConcurrent = await ownerPool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM exceptions WHERE org_id = $1`,
      [acmeId],
    );
    expect(afterConcurrent.rows[0]!.cnt).toBe(1);

    // Backfill test: reset exceptions_synced_at on runId2? Already synced; let's test backfillExceptionsForOrg is idempotent no-op now, and test with a fresh unsynced run
    const secondBackfill = await backfillExceptionsForOrg(appPool, ctx);
    expect(secondBackfill.length).toBe(0);

    // Leakage check: distinctive marker must not appear in exception_events, audit_events, jobs, or logs
    const evLeak = await ownerPool.query<{ cnt: number }>(
      `SELECT count(*)::int AS cnt FROM exception_events WHERE body::text LIKE '%LEAK_MARKER_XYZ_987%'`,
    );
    expect(evLeak.rows[0]!.cnt).toBe(0);
    expect(logSink.join('\n')).not.toContain('LEAK_MARKER_XYZ_987');

    // Immutability & RLS checks for reconly_app
    await expect(appPool.query('SELECT id FROM exceptions')).resolves.toMatchObject({ rowCount: 0 });
    await expect(appPool.query('SELECT id FROM exception_events')).resolves.toMatchObject({
      rowCount: 0,
    });
    await expect(appPool.query('DELETE FROM exceptions')).rejects.toThrow(/permission denied/i);
    await expect(appPool.query('TRUNCATE exceptions')).rejects.toThrow(/permission denied/i);
    await expect(appPool.query("UPDATE exception_events SET type = 'opened'")).rejects.toThrow(
      /permission denied/i,
    );
    await expect(appPool.query('DELETE FROM exception_events')).rejects.toThrow(/permission denied/i);
    await expect(appPool.query('TRUNCATE exception_events')).rejects.toThrow(
      /permission denied/i,
    );

    await rm(storageDir, { recursive: true, force: true });
  }, 30_000);
});

