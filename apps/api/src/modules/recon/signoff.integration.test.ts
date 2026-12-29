import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_RULE_SET,
  mappingProfileSchema,
  type MappingProfile,
  type MatchGroupResponse,
} from '@reconly/shared';
import {
  SCENARIO_NAMES,
  createPrng,
  generateDatasetInMemory,
  type ScenarioName,
} from '@reconly/synth';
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
import {
  canonicalizeRunGroups,
  hashCanonicalGolden,
  serializeCanonicalGolden,
  unifiedLineDiff,
} from './golden-canonicalize.js';

const WEB_ORIGIN = 'http://localhost:5173';
const TEST_PASSWORD = 'TestPassword123!';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../../..');

function loadProfile(filename: string): MappingProfile {
  return mappingProfileSchema.parse(
    JSON.parse(
      readFileSync(path.resolve(REPO_ROOT, 'tests/fixtures/mapping-profiles', filename), 'utf8'),
    ),
  );
}

const FORMAT_A_PROFILE = loadProfile('gateway-a.json');
const BANK_PROFILE = loadProfile('bank.json');

async function pollUntil(
  fn: () => Promise<boolean>,
  timeoutMs = 90_000,
  intervalMs = 40,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms`);
}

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

async function commitCsv(params: {
  app: Express;
  orgId: string;
  cookie: string[];
  csrfToken: string;
  sourceId: string;
  filename: string;
  csvText: string;
  profile: MappingProfile;
}) {
  const up = await request(params.app)
    .post(`/api/v1/orgs/${params.orgId}/imports`)
    .set('Origin', WEB_ORIGIN)
    .set('Cookie', params.cookie)
    .set('X-CSRF-Token', params.csrfToken)
    .field('sourceId', params.sourceId)
    .attach('file', Buffer.from(params.csvText, 'utf8'), params.filename);
  expect(up.status).toBe(201);
  const batchId = up.body.batch.id as string;

  await pollUntil(async () => {
    const r = await request(params.app)
      .get(`/api/v1/orgs/${params.orgId}/imports/${batchId}`)
      .set('Cookie', params.cookie);
    return r.body.status === 'previewed';
  });

  const b1 = await request(params.app)
    .get(`/api/v1/orgs/${params.orgId}/imports/${batchId}`)
    .set('Cookie', params.cookie);
  const mapRes = await request(params.app)
    .put(`/api/v1/orgs/${params.orgId}/imports/${batchId}/mapping`)
    .set('Origin', WEB_ORIGIN)
    .set('Cookie', params.cookie)
    .set('X-CSRF-Token', params.csrfToken)
    .set('If-Match', String(b1.body.version))
    .send({ profile: params.profile, saveAsProfile: true });
  expect(mapRes.status).toBe(200);

  const valRes = await request(params.app)
    .post(`/api/v1/orgs/${params.orgId}/imports/${batchId}/validate`)
    .set('Origin', WEB_ORIGIN)
    .set('Cookie', params.cookie)
    .set('X-CSRF-Token', params.csrfToken)
    .set('Idempotency-Key', `v-${batchId}`);
  expect(valRes.status).toBe(202);

  await pollUntil(async () => {
    const r = await request(params.app)
      .get(`/api/v1/orgs/${params.orgId}/imports/${batchId}`)
      .set('Cookie', params.cookie);
    return r.body.status === 'validated';
  });

  const b2 = await request(params.app)
    .get(`/api/v1/orgs/${params.orgId}/imports/${batchId}`)
    .set('Cookie', params.cookie);
  const comRes = await request(params.app)
    .post(`/api/v1/orgs/${params.orgId}/imports/${batchId}/commit`)
    .set('Origin', WEB_ORIGIN)
    .set('Cookie', params.cookie)
    .set('X-CSRF-Token', params.csrfToken)
    .set('If-Match', String(b2.body.version))
    .set('Idempotency-Key', `c-${batchId}`);
  expect(comRes.status).toBe(202);

  await pollUntil(async () => {
    const r = await request(params.app)
      .get(`/api/v1/orgs/${params.orgId}/imports/${batchId}`)
      .set('Cookie', params.cookie);
    return r.body.status === 'committed';
  });
}

async function runReconAndFetchAll(params: {
  app: Express;
  ownerPool: Pool;
  orgId: string;
  cookie: string[];
  csrfToken: string;
  asOf: string;
}) {
  const runRes = await request(params.app)
    .post(`/api/v1/orgs/${params.orgId}/recon-runs`)
    .set('Origin', WEB_ORIGIN)
    .set('Cookie', params.cookie)
    .set('X-CSRF-Token', params.csrfToken)
    .send({ asOf: params.asOf });
  expect(runRes.status).toBe(202);
  const runId = runRes.body.run.id as string;

  await pollUntil(async () => {
    const r = await request(params.app)
      .get(`/api/v1/orgs/${params.orgId}/recon-runs/${runId}`)
      .set('Cookie', params.cookie);
    return r.body.status === 'succeeded';
  });

  const detail = await request(params.app)
    .get(`/api/v1/orgs/${params.orgId}/recon-runs/${runId}`)
    .set('Cookie', params.cookie);

  const groups: MatchGroupResponse[] = [];
  let cursor: string | null = null;
  do {
    const url: string = cursor
      ? `/api/v1/orgs/${params.orgId}/recon-runs/${runId}/groups?limit=200&cursor=${encodeURIComponent(cursor)}`
      : `/api/v1/orgs/${params.orgId}/recon-runs/${runId}/groups?limit=200`;
    const gRes = await request(params.app).get(url).set('Cookie', params.cookie);
    expect(gRes.status).toBe(200);
    groups.push(...(gRes.body.items as MatchGroupResponse[]));
    cursor = gRes.body.nextCursor as string | null;
  } while (cursor);

  const txRows = await params.ownerPool.query<{
    id: string;
    external_id: string | null;
    reference: string | null;
  }>(`SELECT id, external_id, reference FROM transactions WHERE org_id = $1`, [params.orgId]);
  const extIdByTxId = new Map<string, string>();
  for (const r of txRows.rows) {
    extIdByTxId.set(r.id, r.external_id ?? r.reference ?? r.id);
  }

  return {
    runId,
    run: detail.body as { transactionCount: number; summary: Record<string, unknown> },
    groups,
    extIdByTxId,
    txCount: txRows.rows.length,
  };
}

async function assertDbRunInvariants(params: {
  ownerPool: Pool;
  orgId: string;
  runId: string;
  transactionCount: number;
  groups: readonly MatchGroupResponse[];
  toleranceMinor?: bigint;
}) {
  const tolerance = params.toleranceMinor ?? 0n;
  const seenTxIds = new Set<string>();
  let sumMemberCounts = 0;

  for (const g of params.groups) {
    expect(BigInt(g.diffMinor)).toBe(BigInt(g.observedMinor) - BigInt(g.expectedMinor));
    const currencies = new Set(g.members.map((m) => m.currency));
    expect(currencies.size).toBe(1);

    if (g.outcome === 'MATCHED') {
      const diffAbs = BigInt(g.diffMinor) < 0n ? -BigInt(g.diffMinor) : BigInt(g.diffMinor);
      if (g.stage === 3) {
        expect(diffAbs <= tolerance).toBe(true);
      } else {
        expect(diffAbs).toBe(0n);
      }
    }

    for (const m of g.members) {
      expect(seenTxIds.has(m.transactionId)).toBe(false);
      seenTxIds.add(m.transactionId);
      sumMemberCounts += 1;
    }
  }

  expect(sumMemberCounts).toBe(params.transactionCount);
  expect(seenTxIds.size).toBe(params.transactionCount);

  // Exception parity: every non-MATCHED group has an exception, and vice versa
  const nonMatchedGroupIds = new Set(
    params.groups.filter((g) => g.outcome !== 'MATCHED').map((g) => g.id),
  );
  const excRows = await params.ownerPool.query<{ match_group_id: string }>(
    `SELECT match_group_id FROM exceptions WHERE org_id = $1 AND last_run_id = $2`,
    [params.orgId, params.runId],
  );
  const excGroupIds = new Set(excRows.rows.map((r) => r.match_group_id));
  expect(excGroupIds.size).toBe(nonMatchedGroupIds.size);
  for (const gid of nonMatchedGroupIds) {
    expect(excGroupIds.has(gid)).toBe(true);
  }
}

describe('Phase 3 Sign-Off Audit: Golden file, Determinism, Invariants & 30-seed DB Fuzz', () => {
  let ownerPool: Pool;
  let appPool: Pool;
  let appUrl: string;
  let boss: ReturnType<typeof createQueueClient>;
  let passwordHash: string;
  let storageDir: string;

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
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'reconly-signoff-'));
    await ownerPool.query(
      'TRUNCATE ai_tool_calls, ai_messages, ai_sessions, exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
    );
    await ownerPool.query('DELETE FROM pgboss.job');
    await ownerPool.query('DELETE FROM pgboss.instance');
    await ownerPool.query(
      'UPDATE pgboss.queue SET monitor_claim_on = NULL, monitor_on = NULL, maintain_on = NULL',
    );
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
    const silentLogger = pino(
      { level: 'silent' },
      new Writable({
        write(_c, _e, cb) {
          cb();
        },
      }),
    );
    return { app, fileStore, silentLogger };
  }

  async function seedOrgWithUser(orgId: string, name: string, email: string) {
    await ownerPool.query(
      `INSERT INTO organizations (id, name, default_currency, timezone)
       VALUES ($1, $2, 'INR', 'Asia/Kolkata')`,
      [orgId, name],
    );
    const uRes = await ownerPool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, display_name)
       VALUES ($1, $2, $3) RETURNING id`,
      [email, passwordHash, name],
    );
    const userId = uRes.rows[0]!.id;
    await ownerPool.query(
      `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'analyst')`,
      [orgId, userId],
    );
    const rsRes = await ownerPool.query<{ id: string }>(
      `INSERT INTO rule_sets (org_id, version, config, config_hash, note, created_by)
       VALUES ($1, 1, $2::jsonb, $3, 'Default v1', $4) RETURNING id`,
      [orgId, JSON.stringify(DEFAULT_RULE_SET), '0'.repeat(64), userId],
    );
    await ownerPool.query(
      `INSERT INTO rule_set_activations (org_id, rule_set_id, activated_by, reason)
       VALUES ($1, $2, $3, 'Seed')`,
      [orgId, rsRes.rows[0]!.id, userId],
    );
    return userId;
  }

  it('matches the golden file (seed 42, vol 300), proves cross-org & reversed-order determinism, and satisfies all DB invariants', async () => {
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
      const dataset = await generateDatasetInMemory({
        seed: 42,
        volume: 300,
        gatewayFormat: 'a',
        asOf: '2026-03-31',
      });

      // Org A: standard upload order
      const orgA = '10000000-0000-4000-8000-000000000001';
      await seedOrgWithUser(orgA, 'Org A', 'a@acme.test');
      const authA = await loginAs(app, 'a@acme.test');
      const gwA = await request(app)
        .post(`/api/v1/orgs/${orgA}/sources`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', authA.cookie)
        .set('X-CSRF-Token', authA.csrfToken)
        .send({ kind: 'gateway', name: 'GW' });
      const bkA = await request(app)
        .post(`/api/v1/orgs/${orgA}/sources`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', authA.cookie)
        .set('X-CSRF-Token', authA.csrfToken)
        .send({ kind: 'bank', name: 'Bank' });

      await commitCsv({
        app,
        orgId: orgA,
        cookie: authA.cookie,
        csrfToken: authA.csrfToken,
        sourceId: gwA.body.id,
        filename: 'gw.csv',
        csvText: dataset.gatewayCsv,
        profile: FORMAT_A_PROFILE,
      });
      await commitCsv({
        app,
        orgId: orgA,
        cookie: authA.cookie,
        csrfToken: authA.csrfToken,
        sourceId: bkA.body.id,
        filename: 'bk.csv',
        csvText: dataset.bankCsv,
        profile: BANK_PROFILE,
      });

      const resA = await runReconAndFetchAll({
        app,
        ownerPool,
        orgId: orgA,
        cookie: authA.cookie,
        csrfToken: authA.csrfToken,
        asOf: '2026-03-31',
      });

      await assertDbRunInvariants({
        ownerPool,
        orgId: orgA,
        runId: resA.runId,
        transactionCount: resA.run.transactionCount,
        groups: resA.groups,
      });

      const canonicalA = canonicalizeRunGroups(resA.groups, resA.extIdByTxId);
      const serializedA = serializeCanonicalGolden(canonicalA);
      const prettyA = `${JSON.stringify(canonicalA, null, 2)}\n`;
      const hashA = hashCanonicalGolden(serializedA);

      const expectedHash = readFileSync(
        path.resolve(REPO_ROOT, 'tests/fixtures/golden/recon-default.sha256'),
        'utf8',
      ).trim();
      const expectedJson = readFileSync(
        path.resolve(REPO_ROOT, 'tests/fixtures/golden/recon-default.json'),
        'utf8',
      );
      if (hashA !== expectedHash) {
        throw new Error(
          `Golden mismatch! expected=${expectedHash} actual=${hashA}\n${unifiedLineDiff(expectedJson, prettyA)}`,
        );
      }
      expect(prettyA).toBe(expectedJson);

      // Org B: independent org with identical data
      const orgB = '10000000-0000-4000-8000-000000000002';
      await seedOrgWithUser(orgB, 'Org B', 'b@acme.test');
      const authB = await loginAs(app, 'b@acme.test');
      const gwB = await request(app)
        .post(`/api/v1/orgs/${orgB}/sources`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', authB.cookie)
        .set('X-CSRF-Token', authB.csrfToken)
        .send({ kind: 'gateway', name: 'GW' });
      const bkB = await request(app)
        .post(`/api/v1/orgs/${orgB}/sources`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', authB.cookie)
        .set('X-CSRF-Token', authB.csrfToken)
        .send({ kind: 'bank', name: 'Bank' });

      await commitCsv({
        app,
        orgId: orgB,
        cookie: authB.cookie,
        csrfToken: authB.csrfToken,
        sourceId: gwB.body.id,
        filename: 'gw.csv',
        csvText: dataset.gatewayCsv,
        profile: FORMAT_A_PROFILE,
      });
      await commitCsv({
        app,
        orgId: orgB,
        cookie: authB.cookie,
        csrfToken: authB.csrfToken,
        sourceId: bkB.body.id,
        filename: 'bk.csv',
        csvText: dataset.bankCsv,
        profile: BANK_PROFILE,
      });
      const resB = await runReconAndFetchAll({
        app,
        ownerPool,
        orgId: orgB,
        cookie: authB.cookie,
        csrfToken: authB.csrfToken,
        asOf: '2026-03-31',
      });
      const serializedB = serializeCanonicalGolden(
        canonicalizeRunGroups(resB.groups, resB.extIdByTxId),
      );
      expect(serializedB).toBe(serializedA);

      // Org C: two bank files uploaded in reversed order
      const orgC = '10000000-0000-4000-8000-000000000003';
      await seedOrgWithUser(orgC, 'Org C', 'c@acme.test');
      const authC = await loginAs(app, 'c@acme.test');
      const gwC = await request(app)
        .post(`/api/v1/orgs/${orgC}/sources`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', authC.cookie)
        .set('X-CSRF-Token', authC.csrfToken)
        .send({ kind: 'gateway', name: 'GW' });
      const bkC = await request(app)
        .post(`/api/v1/orgs/${orgC}/sources`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', authC.cookie)
        .set('X-CSRF-Token', authC.csrfToken)
        .send({ kind: 'bank', name: 'Bank' });

      const bankLines = dataset.bankCsv.trimEnd().split('\n');
      const bankHeader = bankLines[0]!;
      const mid = Math.floor((bankLines.length - 1) / 2) + 1;
      const bankPart1 = `${bankHeader}\n${bankLines.slice(1, mid).join('\n')}\n`;
      const bankPart2 = `${bankHeader}\n${bankLines.slice(mid).join('\n')}\n`;

      await commitCsv({
        app,
        orgId: orgC,
        cookie: authC.cookie,
        csrfToken: authC.csrfToken,
        sourceId: gwC.body.id,
        filename: 'gw.csv',
        csvText: dataset.gatewayCsv,
        profile: FORMAT_A_PROFILE,
      });
      await commitCsv({
        app,
        orgId: orgC,
        cookie: authC.cookie,
        csrfToken: authC.csrfToken,
        sourceId: bkC.body.id,
        filename: 'bk-part2.csv',
        csvText: bankPart2,
        profile: BANK_PROFILE,
      });
      await commitCsv({
        app,
        orgId: orgC,
        cookie: authC.cookie,
        csrfToken: authC.csrfToken,
        sourceId: bkC.body.id,
        filename: 'bk-part1.csv',
        csvText: bankPart1,
        profile: BANK_PROFILE,
      });

      const resC = await runReconAndFetchAll({
        app,
        ownerPool,
        orgId: orgC,
        cookie: authC.cookie,
        csrfToken: authC.csrfToken,
        asOf: '2026-03-31',
      });
      const serializedC = serializeCanonicalGolden(
        canonicalizeRunGroups(resC.groups, resC.extIdByTxId),
      );
      expect(serializedC).toBe(serializedA);
    } finally {
      await worker.stop();
      await rm(storageDir, { recursive: true, force: true });
    }
  }, 90_000);

  it('fuzzes 30 seeded datasets (including extreme mixes) through the DB layer and satisfies all invariants', async () => {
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

    const zeroRates = (): Record<ScenarioName, number> =>
      Object.fromEntries(SCENARIO_NAMES.map((k) => [k, 0])) as Record<ScenarioName, number>;

    const prng = createPrng(20260331);
    const fuzzCases: Array<{
      seed: number;
      volume: number;
      label: string;
      ratesBps?: Partial<Record<ScenarioName, number>>;
      skipBank?: boolean;
      skipGateway?: boolean;
    }> = [
      { seed: 1001, volume: 60, label: 'all_duplicates', ratesBps: { ...zeroRates(), duplicate_gateway: 10000 } },
      { seed: 1002, volume: 60, label: 'all_ambiguous', ratesBps: { ...zeroRates(), ambiguous_pair: 10000 } },
      { seed: 1003, volume: 60, label: 'only_bank_rows', ratesBps: { ...zeroRates(), missing_in_gateway: 10000 }, skipGateway: true },
      { seed: 1004, volume: 60, label: 'only_gateway_rows', ratesBps: { ...zeroRates(), missing_in_bank: 10000 }, skipBank: true },
      { seed: 1005, volume: 60, label: 'empty_bank_file', skipBank: true },
    ];

    while (fuzzCases.length < 30) {
      const seed = 2000 + fuzzCases.length * 17;
      const volume = prng.nextInt(50, 150);
      fuzzCases.push({ seed, volume, label: 'default_mix' });
    }

    const usedSeeds = fuzzCases.map((fc) => fc.seed);
    try {
      const BATCH_SIZE = 2;
      for (let batchStart = 0; batchStart < fuzzCases.length; batchStart += BATCH_SIZE) {
        const slice = fuzzCases.slice(batchStart, batchStart + BATCH_SIZE);
        await Promise.all(
          slice.map(async (fc, offset) => {
            const i = batchStart + offset;
            const orgId = `10000000-0000-4000-8000-${String(i + 10).padStart(12, '0')}`;
            const email = `fuzz${i}@acme.test`;
            await seedOrgWithUser(orgId, `Fuzz ${i}`, email);
            const auth = await loginAs(app, email);

            const gwSrc = await request(app)
              .post(`/api/v1/orgs/${orgId}/sources`)
              .set('Origin', WEB_ORIGIN)
              .set('Cookie', auth.cookie)
              .set('X-CSRF-Token', auth.csrfToken)
              .send({ kind: 'gateway', name: 'GW' });
            const bkSrc = await request(app)
              .post(`/api/v1/orgs/${orgId}/sources`)
              .set('Origin', WEB_ORIGIN)
              .set('Cookie', auth.cookie)
              .set('X-CSRF-Token', auth.csrfToken)
              .send({ kind: 'bank', name: 'Bank' });

            const ds = await generateDatasetInMemory({
              seed: fc.seed,
              volume: fc.volume,
              gatewayFormat: 'a',
              asOf: '2026-03-31',
              ...(fc.ratesBps ? { ratesBps: fc.ratesBps } : {}),
            });

            const gwDataLines = ds.gatewayCsv.trimEnd().split('\n').length - 1;
            const bkDataLines = ds.bankCsv.trimEnd().split('\n').length - 1;

            if (!fc.skipGateway && gwDataLines > 0) {
              await commitCsv({
                app,
                orgId,
                cookie: auth.cookie,
                csrfToken: auth.csrfToken,
                sourceId: gwSrc.body.id,
                filename: 'gw.csv',
                csvText: ds.gatewayCsv,
                profile: FORMAT_A_PROFILE,
              });
            }
            if (!fc.skipBank && bkDataLines > 0) {
              await commitCsv({
                app,
                orgId,
                cookie: auth.cookie,
                csrfToken: auth.csrfToken,
                sourceId: bkSrc.body.id,
                filename: 'bk.csv',
                csvText: ds.bankCsv,
                profile: BANK_PROFILE,
              });
            }

            const runOut = await runReconAndFetchAll({
              app,
              ownerPool,
              orgId,
              cookie: auth.cookie,
              csrfToken: auth.csrfToken,
              asOf: '2026-03-31',
            });

            await assertDbRunInvariants({
              ownerPool,
              orgId,
              runId: runOut.runId,
              transactionCount: runOut.run.transactionCount,
              groups: runOut.groups,
            });

            // Repeat POST -> reused: true (identical input_fingerprint)
            const repeat = await request(app)
              .post(`/api/v1/orgs/${orgId}/recon-runs`)
              .set('Origin', WEB_ORIGIN)
              .set('Cookie', auth.cookie)
              .set('X-CSRF-Token', auth.csrfToken)
              .send({ asOf: '2026-03-31' });
            expect(repeat.status).toBe(200);
            expect(repeat.body.reused).toBe(true);
            expect(repeat.body.run.id).toBe(runOut.runId);
          }),
        );
      }

      console.log(`30-seed DB fuzz seeds (${usedSeeds.length}): ${usedSeeds.join(', ')}`);
    } finally {
      await worker.stop();
      await rm(storageDir, { recursive: true, force: true });
    }
  }, 420_000);

  it('syncExceptionsForRun never queries match_group_members or match_groups for the current run', async () => {
    const spyPool = new Pool({ connectionString: appUrl });
    const syncQueries: string[] = [];
    let capturing = false;

    spyPool.on('connect', (client) => {
      const origQuery = client.query.bind(client) as (...args: unknown[]) => unknown;
      (client as unknown as { query: (...args: unknown[]) => unknown }).query = (
        ...args: unknown[]
      ) => {
        const sql =
          typeof args[0] === 'string'
            ? args[0]
            : args[0] && typeof args[0] === 'object' && 'text' in args[0]
              ? String((args[0] as { text: unknown }).text)
              : '';
        if (sql.includes("hashtext('exceptions_sync')")) {
          capturing = true;
        }
        if (capturing) {
          syncQueries.push(sql);
        }
        if (capturing && sql.includes('SET exceptions_synced_at = now()')) {
          capturing = false;
        }
        return origQuery(...args);
      };
    });

    const fileStore = new LocalFileStore(storageDir);
    const app = createApp({
      checkDb: async () => true,
      pool: spyPool,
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
    const silentLogger = pino(
      { level: 'silent' },
      new Writable({
        write(_c, _e, cb) {
          cb();
        },
      }),
    );

    const worker: WorkerHandle = await startWorker({
      databaseUrl: appUrl,
      pool: spyPool,
      logger: silentLogger,
      concurrency: 2,
      shutdownSeconds: 5,
      fileStore,
      includeSystemTestJobs: false,
      previewMaxBytes: 1_048_576,
      maxImportRows: 200_000,
    });

    try {
      const orgId = '10000000-0000-4000-8000-000000000099';
      await seedOrgWithUser(orgId, 'Spy Org', 'spy@acme.test');
      const auth = await loginAs(app, 'spy@acme.test');
      const gwSrc = await request(app)
        .post(`/api/v1/orgs/${orgId}/sources`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', auth.cookie)
        .set('X-CSRF-Token', auth.csrfToken)
        .send({ kind: 'gateway', name: 'GW' });
      const bkSrc = await request(app)
        .post(`/api/v1/orgs/${orgId}/sources`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', auth.cookie)
        .set('X-CSRF-Token', auth.csrfToken)
        .send({ kind: 'bank', name: 'Bank' });

      const dataset = await generateDatasetInMemory({
        seed: 42,
        volume: 300,
        gatewayFormat: 'a',
        asOf: '2026-03-31',
      });

      await commitCsv({
        app,
        orgId,
        cookie: auth.cookie,
        csrfToken: auth.csrfToken,
        sourceId: gwSrc.body.id,
        filename: 'gw.csv',
        csvText: dataset.gatewayCsv,
        profile: FORMAT_A_PROFILE,
      });
      await commitCsv({
        app,
        orgId,
        cookie: auth.cookie,
        csrfToken: auth.csrfToken,
        sourceId: bkSrc.body.id,
        filename: 'bk.csv',
        csvText: dataset.bankCsv,
        profile: BANK_PROFILE,
      });

      await runReconAndFetchAll({
        app,
        ownerPool,
        orgId,
        cookie: auth.cookie,
        csrfToken: auth.csrfToken,
        asOf: '2026-03-31',
      });

      expect(syncQueries.length).toBeGreaterThan(0);
      for (const sql of syncQueries) {
        expect(sql).not.toMatch(/match_group_members/i);
        expect(sql).not.toMatch(/FROM\s+match_groups/i);
      }
    } finally {
      await worker.stop();
      await spyPool.end();
      await rm(storageDir, { recursive: true, force: true });
    }
  }, 60_000);
});

