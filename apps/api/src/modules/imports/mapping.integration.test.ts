import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { mappingProfileSchema, type MappingProfile } from '@reconly/shared';
import { generateDatasetInMemory } from '@reconly/synth';
import type { Express } from 'express';
import { Pool } from 'pg';
import pino from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withTenant } from '../../db/tenant.js';
import { createApp } from '../../http/app.js';
import { LocalFileStore } from '../../storage/file-store.js';
import { getTestDbConfig } from '../../test/test-db.js';
import { startWorker, type WorkerHandle } from '../../worker.js';
import * as passwordService from '../auth/password.service.js';
import { createQueueClient } from '../jobs/jobs.queue.js';

const CONFIRMED_FORMAT_A_PROFILE: MappingProfile = mappingProfileSchema.parse({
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

const CONFIRMED_FORMAT_B_PROFILE: MappingProfile = mappingProfileSchema.parse({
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

describe('Mapping profiles, dry-run check, and versioning integration (reconly_test)', () => {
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
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'reconly-mapping-test-'));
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

  async function uploadAndWaitPreview(
    app: Express,
    orgId: string,
    session: Awaited<ReturnType<typeof loginAs>>,
    sourceId: string,
    fileArg: string | Buffer,
    filename = 'data.csv',
  ): Promise<{ batchId: string; version: number; fingerprint: string }> {
    const req = request(app)
      .post(`/api/v1/orgs/${orgId}/imports`)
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
        .get(`/api/v1/orgs/${orgId}/imports/${batchId}`)
        .set('Cookie', session.cookie);
      return b.body.status === 'previewed';
    });

    const batchRes = await request(app)
      .get(`/api/v1/orgs/${orgId}/imports/${batchId}`)
      .set('Cookie', session.cookie);
    const prevRes = await request(app)
      .get(`/api/v1/orgs/${orgId}/imports/${batchId}/preview`)
      .set('Cookie', session.cookie);
    return {
      batchId,
      version: batchRes.body.version as number,
      fingerprint: prevRes.body.preview.headerFingerprint as string,
    };
  }

  it('h) GET mapping returns suggested, PUT saves v1 snapshot + audit, and If-Match / state checks work', async () => {
    const app = makeApp();
    const analyst = await loginAs(app, 'analyst@acme.test');
    const sourceId = await createSource(app, acmeId, analyst, 'gateway', 'GW H');

    // Upload before starting worker so we can test 409 on uploaded status
    const csvPath = path.join(REPO_ROOT, 'samples/gateway-transactions.csv');
    const upEarly = await request(app)
      .post(`/api/v1/orgs/${acmeId}/imports`)
      .set('Cookie', analyst.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', analyst.csrfToken)
      .field('sourceId', sourceId)
      .attach('file', csvPath, { contentType: 'text/csv' });
    expect(upEarly.status).toBe(201);
    const batchId = upEarly.body.batch.id as string;

    const getEarly = await request(app)
      .get(`/api/v1/orgs/${acmeId}/imports/${batchId}/mapping`)
      .set('Cookie', analyst.cookie);
    expect(getEarly.status).toBe(409);
    expect(getEarly.body.code).toBe('import_state_invalid');

    const worker = await startTestWorker();
    try {
      await pollUntil(async () => {
        const b = await request(app)
          .get(`/api/v1/orgs/${acmeId}/imports/${batchId}`)
          .set('Cookie', analyst.cookie);
        return b.body.status === 'previewed';
      });

      const batchInfo = await request(app)
        .get(`/api/v1/orgs/${acmeId}/imports/${batchId}`)
        .set('Cookie', analyst.cookie);
      const batchVersion = batchInfo.body.version as number;

      const getSug = await request(app)
        .get(`/api/v1/orgs/${acmeId}/imports/${batchId}/mapping`)
        .set('Cookie', analyst.cookie);
      expect(getSug.status).toBe(200);
      expect(getSug.body.current.origin).toBe('suggested');
      expect(getSug.body.check).not.toBeNull();

      // POST /mapping/check valid -> 200 without modifying batch version or audit_events
      const checkValid = await request(app)
        .post(`/api/v1/orgs/${acmeId}/imports/${batchId}/mapping/check`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .send({ profile: CONFIRMED_FORMAT_A_PROFILE });
      expect(checkValid.status).toBe(200);
      expect(checkValid.body.summary.total).toBe(50);

      const checkInvalid = await request(app)
        .post(`/api/v1/orgs/${acmeId}/imports/${batchId}/mapping/check`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .send({
          profile: {
            ...CONFIRMED_FORMAT_A_PROFILE,
            fields: {
              ...CONFIRMED_FORMAT_A_PROFILE.fields,
              description: { column: 'missing_col' },
            },
          },
        });
      expect(checkInvalid.status).toBe(422);
      expect(checkInvalid.body.code).toBe('validation_failed');

      const afterCheckBatch = await request(app)
        .get(`/api/v1/orgs/${acmeId}/imports/${batchId}`)
        .set('Cookie', analyst.cookie);
      expect(afterCheckBatch.body.version).toBe(batchVersion);
      expect(afterCheckBatch.body.status).toBe('previewed');
      const checkAudits = await ownerPool.query(
        `SELECT count(*)::int AS c FROM audit_events WHERE entity_id = $1 AND action = 'import.mapped'`,
        [batchId],
      );
      expect(checkAudits.rows[0]!.c).toBe(0);

      // Missing If-Match -> 428
      const noIfMatch = await request(app)
        .put(`/api/v1/orgs/${acmeId}/imports/${batchId}/mapping`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .send({ profile: CONFIRMED_FORMAT_A_PROFILE, saveAsProfile: true });
      expect(noIfMatch.status).toBe(428);
      expect(noIfMatch.body.code).toBe('precondition_required');

      // Stale If-Match -> 409 version_conflict
      const stale = await request(app)
        .put(`/api/v1/orgs/${acmeId}/imports/${batchId}/mapping`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .set('If-Match', String(batchVersion + 99))
        .send({ profile: CONFIRMED_FORMAT_A_PROFILE, saveAsProfile: true });
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('version_conflict');

      // Valid PUT -> 200
      const putRes = await request(app)
        .put(`/api/v1/orgs/${acmeId}/imports/${batchId}/mapping`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .set('If-Match', String(batchVersion))
        .send({ profile: CONFIRMED_FORMAT_A_PROFILE, saveAsProfile: true });
      expect(putRes.status).toBe(200);
      expect(putRes.body.batch.status).toBe('mapped');
      expect(putRes.body.batch.version).toBe(batchVersion + 1);
      expect(putRes.body.batch.mappingProfileId).toBeTruthy();
      expect(putRes.body.profileVersion).toBe(1);
      expect(putRes.body.batch.storageKey).toBeUndefined();

      const afterGet = await request(app)
        .get(`/api/v1/orgs/${acmeId}/imports/${batchId}/mapping`)
        .set('Cookie', analyst.cookie);
      expect(afterGet.status).toBe(200);
      expect(afterGet.body.current.origin).toBe('batch');

      const audits = await ownerPool.query<{ action: string }>(
        `SELECT action FROM audit_events WHERE entity_id IN ($1, $2)`,
        [batchId, putRes.body.profileId],
      );
      const actions = audits.rows.map((r) => r.action);
      expect(actions).toContain('import.mapped');
      expect(actions).toContain('mapping_profile.created');
    } finally {
      await worker.stop();
      await cleanupStorage();
    }
  }, 20_000);

  it('i) deduplicates identical profile saves, increments on change, and handles concurrent saves', async () => {
    const app = makeApp();
    const worker = await startTestWorker();

    try {
      const analyst = await loginAs(app, 'analyst@acme.test');
      const sourceId = await createSource(app, acmeId, analyst, 'gateway', 'GW Versioning');

      const ds1 = await generateDatasetInMemory({ seed: 7, volume: 120, gatewayFormat: 'a', asOf: '2026-03-31' });
      const ds2 = await generateDatasetInMemory({ seed: 8, volume: 120, gatewayFormat: 'a', asOf: '2026-03-31' });

      const b1 = await uploadAndWaitPreview(
        app,
        acmeId,
        analyst,
        sourceId,
        Buffer.from(ds1.gatewayCsv, 'utf8'),
        's7.csv',
      );
      const b2 = await uploadAndWaitPreview(
        app,
        acmeId,
        analyst,
        sourceId,
        Buffer.from(ds2.gatewayCsv, 'utf8'),
        's8.csv',
      );
      expect(b1.fingerprint).toBe(b2.fingerprint);

      // Concurrent identical saves on b1 and b2 -> both get v1, only 1 row in mapping_profiles
      const [c1, c2] = await Promise.all([
        request(app)
          .put(`/api/v1/orgs/${acmeId}/imports/${b1.batchId}/mapping`)
          .set('Cookie', analyst.cookie)
          .set('Origin', WEB_ORIGIN)
          .set('X-CSRF-Token', analyst.csrfToken)
          .set('If-Match', String(b1.version))
          .send({ profile: CONFIRMED_FORMAT_A_PROFILE, saveAsProfile: true }),
        request(app)
          .put(`/api/v1/orgs/${acmeId}/imports/${b2.batchId}/mapping`)
          .set('Cookie', analyst.cookie)
          .set('Origin', WEB_ORIGIN)
          .set('X-CSRF-Token', analyst.csrfToken)
          .set('If-Match', String(b2.version))
          .send({ profile: CONFIRMED_FORMAT_A_PROFILE, saveAsProfile: true }),
      ]);
      expect(c1.status).toBe(200);
      expect(c2.status).toBe(200);
      expect(c1.body.profileVersion).toBe(1);
      expect(c2.body.profileVersion).toBe(1);

      const count1 = await ownerPool.query(
        `SELECT count(*)::int AS c FROM mapping_profiles WHERE source_id = $1`,
        [sourceId],
      );
      expect(count1.rows[0]!.c).toBe(1);

      // Concurrent saves of two DIFFERENT configs -> v2 and v3 without errors
      const ds3 = await generateDatasetInMemory({ seed: 9, volume: 120, gatewayFormat: 'a', asOf: '2026-03-31' });
      const ds4 = await generateDatasetInMemory({ seed: 10, volume: 120, gatewayFormat: 'a', asOf: '2026-03-31' });
      const b3 = await uploadAndWaitPreview(app, acmeId, analyst, sourceId, Buffer.from(ds3.gatewayCsv, 'utf8'), 's9.csv');
      const b4 = await uploadAndWaitPreview(app, acmeId, analyst, sourceId, Buffer.from(ds4.gatewayCsv, 'utf8'), 's10.csv');

      const changedA = {
        ...CONFIRMED_FORMAT_A_PROFILE,
        referenceOptions: { trim: true, uppercase: true, stripPrefixes: ['PAY-'] },
      };
      const changedB = {
        ...CONFIRMED_FORMAT_A_PROFILE,
        referenceOptions: { trim: true, uppercase: false, stripPrefixes: [] },
      };

      const [d1, d2] = await Promise.all([
        request(app)
          .put(`/api/v1/orgs/${acmeId}/imports/${b3.batchId}/mapping`)
          .set('Cookie', analyst.cookie)
          .set('Origin', WEB_ORIGIN)
          .set('X-CSRF-Token', analyst.csrfToken)
          .set('If-Match', String(b3.version))
          .send({ profile: changedA, saveAsProfile: true }),
        request(app)
          .put(`/api/v1/orgs/${acmeId}/imports/${b4.batchId}/mapping`)
          .set('Cookie', analyst.cookie)
          .set('Origin', WEB_ORIGIN)
          .set('X-CSRF-Token', analyst.csrfToken)
          .set('If-Match', String(b4.version))
          .send({ profile: changedB, saveAsProfile: true }),
      ]);
      expect(d1.status).toBe(200);
      expect(d2.status).toBe(200);
      expect([d1.body.profileVersion, d2.body.profileVersion].sort()).toEqual([2, 3]);

      // Next batch sees origin 'saved' with latest version (3)
      const ds5 = await generateDatasetInMemory({ seed: 11, volume: 120, gatewayFormat: 'a', asOf: '2026-03-31' });
      const b5 = await uploadAndWaitPreview(app, acmeId, analyst, sourceId, Buffer.from(ds5.gatewayCsv, 'utf8'), 's11.csv');
      const getSaved = await request(app)
        .get(`/api/v1/orgs/${acmeId}/imports/${b5.batchId}/mapping`)
        .set('Cookie', analyst.cookie);
      expect(getSaved.status).toBe(200);
      expect(getSaved.body.current.origin).toBe('saved');
      expect(getSaved.body.current.profileVersion).toBe(3);

      const listSummaries = await request(app)
        .get(`/api/v1/orgs/${acmeId}/sources/${sourceId}/mapping-profiles`)
        .set('Cookie', analyst.cookie);
      expect(listSummaries.status).toBe(200);
      expect(listSummaries.body.items[0]).toMatchObject({
        headerFingerprint: b1.fingerprint,
        latestVersion: 3,
        versionCount: 3,
      });

      const listVersions = await request(app)
        .get(`/api/v1/orgs/${acmeId}/sources/${sourceId}/mapping-profiles/${b1.fingerprint}`)
        .set('Cookie', analyst.cookie);
      expect(listVersions.status).toBe(200);
      expect(listVersions.body.items).toHaveLength(3);
    } finally {
      await worker.stop();
      await cleanupStorage();
    }
  }, 30_000);

  it('j) rejects invalid columns, date formats, sourceKind mismatches, and reports allPreviewRowsRejected', async () => {
    const app = makeApp();
    const worker = await startTestWorker();

    try {
      const analyst = await loginAs(app, 'analyst@acme.test');
      const sourceId = await createSource(app, acmeId, analyst, 'gateway', 'GW Validation');
      const b = await uploadAndWaitPreview(
        app,
        acmeId,
        analyst,
        sourceId,
        path.join(REPO_ROOT, 'samples/gateway-transactions.csv'),
      );

      // Unknown column -> mapping_column_not_found
      const badCol = await request(app)
        .put(`/api/v1/orgs/${acmeId}/imports/${b.batchId}/mapping`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .set('If-Match', String(b.version))
        .send({
          profile: {
            ...CONFIRMED_FORMAT_A_PROFILE,
            fields: { ...CONFIRMED_FORMAT_A_PROFILE.fields, description: { column: 'nonexistent_col' } },
          },
          saveAsProfile: false,
        });
      expect(badCol.status).toBe(422);
      expect(badCol.body.errors.some((e: { code?: string }) => e.code === 'mapping_column_not_found')).toBe(true);

      // Wrong date format not in candidates -> date_format_not_in_candidates
      const badDateFmt = await request(app)
        .put(`/api/v1/orgs/${acmeId}/imports/${b.batchId}/mapping`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .set('If-Match', String(b.version))
        .send({
          profile: {
            ...CONFIRMED_FORMAT_A_PROFILE,
            dates: { timezone: 'Asia/Kolkata', occurredAt: { column: 'created_at', format: 'DD/MM/YYYY' } },
          },
          saveAsProfile: false,
        });
      expect(badDateFmt.status).toBe(422);
      expect(badDateFmt.body.errors.some((e: { code?: string }) => e.code === 'date_format_not_in_candidates')).toBe(true);

      // Invalid timezone -> 422
      const badTz = await request(app)
        .put(`/api/v1/orgs/${acmeId}/imports/${b.batchId}/mapping`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .set('If-Match', String(b.version))
        .send({
          profile: {
            ...CONFIRMED_FORMAT_A_PROFILE,
            dates: { ...CONFIRMED_FORMAT_A_PROFILE.dates, timezone: 'Mars/Olympus' },
          },
          saveAsProfile: false,
        });
      expect(badTz.status).toBe(422);

      // All preview rows rejected (e.g. minor_integer on major_decimal amounts) still returns 200 with allPreviewRowsRejected: true
      const allRejected = await request(app)
        .put(`/api/v1/orgs/${acmeId}/imports/${b.batchId}/mapping`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .set('If-Match', String(b.version))
        .send({
          profile: {
            ...CONFIRMED_FORMAT_A_PROFILE,
            amount: { ...CONFIRMED_FORMAT_A_PROFILE.amount, unit: 'minor_integer' },
          },
          saveAsProfile: false,
        });
      expect(allRejected.status).toBe(200);
      expect(allRejected.body.check.allPreviewRowsRejected).toBe(true);
    } finally {
      await worker.stop();
      await cleanupStorage();
    }
  }, 20_000);

  it('k) Format B flow produces identical normalized amounts to Format A for matching txn_ids', async () => {
    const app = makeApp();
    const worker = await startTestWorker();

    try {
      const analyst = await loginAs(app, 'analyst@acme.test');
      const srcA = await createSource(app, acmeId, analyst, 'gateway', 'GW A');
      const srcB = await createSource(app, acmeId, analyst, 'gateway', 'GW B');

      const bA = await uploadAndWaitPreview(
        app,
        acmeId,
        analyst,
        srcA,
        path.join(REPO_ROOT, 'samples/gateway-transactions.csv'),
      );
      const bB = await uploadAndWaitPreview(
        app,
        acmeId,
        analyst,
        srcB,
        path.join(REPO_ROOT, 'samples/format-b/gateway-transactions.csv'),
      );

      const sugB = await request(app)
        .get(`/api/v1/orgs/${acmeId}/imports/${bB.batchId}/mapping`)
        .set('Cookie', analyst.cookie);
      expect(sugB.status).toBe(200);
      expect(sugB.body.current.needsConfirmation).toContain('amount.unit');

      const putA = await request(app)
        .put(`/api/v1/orgs/${acmeId}/imports/${bA.batchId}/mapping`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .set('If-Match', String(bA.version))
        .send({ profile: CONFIRMED_FORMAT_A_PROFILE, saveAsProfile: true });
      const putB = await request(app)
        .put(`/api/v1/orgs/${acmeId}/imports/${bB.batchId}/mapping`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .set('If-Match', String(bB.version))
        .send({ profile: CONFIRMED_FORMAT_B_PROFILE, saveAsProfile: true });

      expect(putA.status).toBe(200);
      expect(putB.status).toBe(200);

      const rowsA = putA.body.check.rows as Array<{ normalized: { externalId: string; amountMinor: string } | null }>;
      const rowsB = putB.body.check.rows as Array<{ normalized: { externalId: string; amountMinor: string } | null }>;
      for (let i = 0; i < 10; i++) {
        if (rowsA[i]?.normalized && rowsB[i]?.normalized) {
          expect(rowsB[i]!.normalized!.externalId).toBe(rowsA[i]!.normalized!.externalId);
          expect(rowsB[i]!.normalized!.amountMinor).toBe(rowsA[i]!.normalized!.amountMinor);
        }
      }
    } finally {
      await worker.stop();
      await cleanupStorage();
    }
  }, 20_000);

  it('l-m) enforces RLS/append-only/composite FK on mapping_profiles and prevents cell leakage', async () => {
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
      const acmeSourceId = await createSource(app, acmeId, analyst, 'gateway', 'GW RLS');
      const nwSourceId = await createSource(app, northwindId, northwindAdmin, 'gateway', 'NW RLS');

      const marker = 'MAPPING_SECRET_CELL_887766';
      const csv = [
        'txn_id,kind,status,reference,order_ref,settlement_id,currency,gross_amount,fee,tax,net_amount,created_at,description',
        `TXN-1,payment,captured,PAY-1,ORD-1,,INR,100.00,2.00,0.36,97.64,2026-03-10T10:00:00+05:30,${marker}`,
      ].join('\n');

      const b = await uploadAndWaitPreview(
        app,
        acmeId,
        analyst,
        acmeSourceId,
        Buffer.from(csv, 'utf8'),
        'secret.csv',
      );

      const putRes = await request(app)
        .put(`/api/v1/orgs/${acmeId}/imports/${b.batchId}/mapping`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .set('If-Match', String(b.version))
        .send({ profile: CONFIRMED_FORMAT_A_PROFILE, saveAsProfile: true });
      expect(putRes.status).toBe(200);

      // Cross-org GET mapping and GET mapping-profiles return 404
      const crossMapping = await request(app)
        .get(`/api/v1/orgs/${northwindId}/imports/${b.batchId}/mapping`)
        .set('Cookie', northwindAdmin.cookie);
      expect(crossMapping.status).toBe(404);

      const crossProfiles = await request(app)
        .get(`/api/v1/orgs/${northwindId}/sources/${acmeSourceId}/mapping-profiles`)
        .set('Cookie', northwindAdmin.cookie);
      expect(crossProfiles.status).toBe(404);

      // RLS fail-closed without app.org_id and no UPDATE/DELETE/TRUNCATE for reconly_app
      const noOrgRows = await appPool.query('SELECT id FROM mapping_profiles');
      expect(noOrgRows.rowCount).toBe(0);

      await expect(
        appPool.query(`UPDATE mapping_profiles SET version = 99`),
      ).rejects.toThrow(/permission denied/i);
      await expect(
        appPool.query(`DELETE FROM mapping_profiles`),
      ).rejects.toThrow(/permission denied/i);
      await expect(
        appPool.query(`TRUNCATE mapping_profiles`),
      ).rejects.toThrow(/permission denied/i);

      // Composite FK rejects mapping_profiles row pointing to another org's source
      await expect(
        withTenant(
          appPool,
          { orgId: acmeId, userId: analyst.userId, role: 'analyst' },
          async (client) => {
            await client.query(
              `INSERT INTO mapping_profiles
                 (org_id, source_id, header_fingerprint, version, config, config_hash, created_by)
               VALUES ($1, $2, $3, 1, '{}'::jsonb, $3, $4)`,
              [acmeId, nwSourceId, 'a'.repeat(64), analyst.userId],
            );
          },
        ),
      ).rejects.toThrow(/fk_mapping_profiles_source_org/i);

      // Leakage check
      const audits = await ownerPool.query(`SELECT before, after FROM audit_events`);
      expect(JSON.stringify(audits.rows)).not.toContain(marker);
      const jobs = await ownerPool.query(`SELECT result, error_summary FROM jobs`);
      expect(JSON.stringify(jobs.rows)).not.toContain(marker);
      const pgboss = await ownerPool.query(`SELECT data, output FROM pgboss.job`);
      expect(JSON.stringify(pgboss.rows)).not.toContain(marker);
      expect(logLines.join('\n')).not.toContain(marker);
    } finally {
      await worker.stop();
      await cleanupStorage();
    }
  }, 20_000);
});

