import '/home/radhika/Programming/Reconly/node_modules/dotenv/config.js';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateDatasetToDir } from '/home/radhika/Programming/Reconly/packages/synth/src/index.js';
import { DEFAULT_RULE_SET, mappingProfileSchema } from '/home/radhika/Programming/Reconly/packages/shared/src/index.js';
import { Pool } from 'pg';
import pino from 'pino';
import request from 'supertest';
import { createApp } from '/home/radhika/Programming/Reconly/apps/api/src/http/app.js';
import { LocalFileStore } from '/home/radhika/Programming/Reconly/apps/api/src/storage/file-store.js';
import { getTestDbConfig } from '/home/radhika/Programming/Reconly/apps/api/src/test/test-db.js';
import { startWorker } from '/home/radhika/Programming/Reconly/apps/api/src/worker.js';
import * as passwordService from '/home/radhika/Programming/Reconly/apps/api/src/modules/auth/password.service.js';
import { createQueueClient } from '/home/radhika/Programming/Reconly/apps/api/src/modules/jobs/jobs.queue.js';

const REPO_ROOT = '/home/radhika/Programming/Reconly';
const WEB_ORIGIN = 'http://localhost:5173';
const PASSWORD = 'TestPassword123!';

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

async function pollUntil(fn: () => Promise<boolean>, label: string, timeoutMs = 300_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function main() {
  const cfg = getTestDbConfig();
  const ownerPool = new Pool({ connectionString: cfg.ownerTestUrl });
  const appPool = new Pool({ connectionString: cfg.appTestUrl });
  const boss = createQueueClient(cfg.appTestUrl);
  await boss.start();

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'reconly-p5-200k-'));
  const storageDir = path.join(tmpDir, 'storage');
  const fileStore = new LocalFileStore(storageDir);
  const logger = pino({ level: 'silent' });

  const app = createApp({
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
      MAX_UPLOAD_BYTES: 100_000_000,
      MAX_UPLOAD_LINES_HARD: 500_000,
      EXPORT_TTL_HOURS: 24,
      EXPORT_MAX_ROWS: 1_000_000,
    },
  });

  const worker = await startWorker({
    pool: appPool,
    databaseUrl: cfg.appTestUrl,
    logger,
    concurrency: 2,
    shutdownSeconds: 5,
    includeSystemTestJobs: false,
    fileStore,
    maxImportRows: 500_000,
    exportTtlHours: 24,
    exportMaxRows: 1_000_000,
  });

  try {
    await ownerPool.query(
      'TRUNCATE exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
    );
    await ownerPool.query('DELETE FROM pgboss.job');
    await ownerPool.query('DELETE FROM pgboss.instance');
    await ownerPool.query(
      'UPDATE pgboss.queue SET monitor_claim_on = NULL, monitor_on = NULL, maintain_on = NULL',
    );

    const orgId = '10000000-0000-4000-8000-000000000001';
    await ownerPool.query(
      `INSERT INTO organizations (id, name, default_currency, timezone) VALUES ($1, 'Perf Org', 'INR', 'Asia/Kolkata')`,
      [orgId],
    );
    const pwHash = await passwordService.hashPassword(PASSWORD);
    const uRes = await ownerPool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, display_name) VALUES ('perf@acme.test', $1, 'Perf Analyst') RETURNING id`,
      [pwHash],
    );
    const userId = uRes.rows[0]!.id;
    await ownerPool.query(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'analyst')`, [orgId, userId]);

    const rsRes = await ownerPool.query<{ id: string }>(
      `INSERT INTO rule_sets (org_id, version, config, config_hash, note, created_by)
       VALUES ($1, 1, $2::jsonb, $3, 'v1', $4) RETURNING id`,
      [orgId, JSON.stringify(DEFAULT_RULE_SET), '0'.repeat(64), userId],
    );
    await ownerPool.query(
      `INSERT INTO rule_set_activations (org_id, rule_set_id, activated_by, reason) VALUES ($1, $2, $3, 'seed')`,
      [orgId, rsRes.rows[0]!.id, userId],
    );

    const gwSrc = (await ownerPool.query<{ id: string }>(
      `INSERT INTO data_sources (org_id, name, kind, created_by) VALUES ($1, 'GW', 'gateway', $2) RETURNING id`,
      [orgId, userId],
    )).rows[0]!.id;
    const bkSrc = (await ownerPool.query<{ id: string }>(
      `INSERT INTO data_sources (org_id, name, kind, created_by) VALUES ($1, 'BK', 'bank', $2) RETURNING id`,
      [orgId, userId],
    )).rows[0]!.id;

    await generateDatasetToDir({ seed: 42, volume: 200_000, gatewayFormat: 'a', asOf: '2026-03-31', outDir: tmpDir });
    const gwCsvPath = path.join(tmpDir, 'gateway-transactions.csv');
    const bkCsvPath = path.join(tmpDir, 'bank-statement.csv');

    const gwProfile = mappingProfileSchema.parse(JSON.parse(readFileSync(path.join(REPO_ROOT, 'tests/fixtures/mapping-profiles/gateway-a.json'), 'utf8')));
    const bkProfile = mappingProfileSchema.parse(JSON.parse(readFileSync(path.join(REPO_ROOT, 'tests/fixtures/mapping-profiles/bank.json'), 'utf8')));

    const loginRes = await request(app).post('/api/v1/auth/login').set('Origin', WEB_ORIGIN).send({ email: 'perf@acme.test', password: PASSWORD });
    const cookie = loginRes.headers['set-cookie'] as unknown as string[];
    const csrf = loginRes.body.csrfToken as string;

    async function ingest(sourceId: string, filePath: string, profile: unknown) {
      const buf = await readFile(filePath);
      const up = await request(app).post(`/api/v1/orgs/${orgId}/imports`).set('Origin', WEB_ORIGIN).set('Cookie', cookie).set('X-CSRF-Token', csrf).field('sourceId', sourceId).attach('file', buf, path.basename(filePath));
      const batchId = up.body.batch.id as string;
      await pollUntil(async () => (await request(app).get(`/api/v1/orgs/${orgId}/imports/${batchId}`).set('Cookie', cookie)).body.status === 'previewed', 'previewed');
      const b1 = await request(app).get(`/api/v1/orgs/${orgId}/imports/${batchId}`).set('Cookie', cookie);
      await request(app).put(`/api/v1/orgs/${orgId}/imports/${batchId}/mapping`).set('Origin', WEB_ORIGIN).set('Cookie', cookie).set('X-CSRF-Token', csrf).set('If-Match', String(b1.body.version)).send({ profile, saveAsProfile: true });
      await request(app).post(`/api/v1/orgs/${orgId}/imports/${batchId}/validate`).set('Origin', WEB_ORIGIN).set('Cookie', cookie).set('X-CSRF-Token', csrf).set('Idempotency-Key', `v-${batchId}`);
      await pollUntil(async () => (await request(app).get(`/api/v1/orgs/${orgId}/imports/${batchId}`).set('Cookie', cookie)).body.status === 'validated', 'validated');
      const b2 = await request(app).get(`/api/v1/orgs/${orgId}/imports/${batchId}`).set('Cookie', cookie);
      await request(app).post(`/api/v1/orgs/${orgId}/imports/${batchId}/commit`).set('Origin', WEB_ORIGIN).set('Cookie', cookie).set('X-CSRF-Token', csrf).set('If-Match', String(b2.body.version)).set('Idempotency-Key', `c-${batchId}`);
      await pollUntil(async () => (await request(app).get(`/api/v1/orgs/${orgId}/imports/${batchId}`).set('Cookie', cookie)).body.status === 'committed', 'committed');
    }

    await ingest(gwSrc, gwCsvPath, gwProfile);
    await ingest(bkSrc, bkCsvPath, bkProfile);

    const runRes = await request(app).post(`/api/v1/orgs/${orgId}/recon-runs`).set('Origin', WEB_ORIGIN).set('Cookie', cookie).set('X-CSRF-Token', csrf).send({ asOf: '2026-03-31' });
    const runId = runRes.body.run.id as string;
    await pollUntil(async () => (await request(app).get(`/api/v1/orgs/${orgId}/recon-runs/${runId}`).set('Cookie', cookie)).body.status === 'succeeded', 'recon');

    const sampleTx = await request(app).get(`/api/v1/orgs/${orgId}/transactions?limit=1`).set('Cookie', cookie);
    const sampleRef = sampleTx.body.items[0].reference as string;

    async function bench(label: string, url: string) {
      const times: number[] = [];
      for (let i = 0; i < 20; i++) {
        const t0 = performance.now();
        const r = await request(app).get(url).set('Cookie', cookie);
        const t1 = performance.now();
        if (r.status !== 200) throw new Error(`${label} failed: ${r.status}`);
        times.push(t1 - t0);
      }
      console.log(`${label}: median ${median(times).toFixed(2)} ms (min ${Math.min(...times).toFixed(2)}, max ${Math.max(...times).toFixed(2)})`);
    }

    await bench('GET /dashboard/summary', `/api/v1/orgs/${orgId}/dashboard/summary`);
    await bench('GET /dashboard/trends', `/api/v1/orgs/${orgId}/dashboard/trends`);
    await bench('Explorer 1 (default)', `/api/v1/orgs/${orgId}/transactions`);
    await bench('Explorer 2 (kind=payment&currency=INR)', `/api/v1/orgs/${orgId}/transactions?kind=payment&currency=INR`);
    await bench('Explorer 3 (sourceKind=bank&direction=credit&valueDate)', `/api/v1/orgs/${orgId}/transactions?sourceKind=bank&direction=credit&valueDateFrom=2026-03-01&valueDateTo=2026-03-31`);
    await bench('Explorer 4 (amount range)', `/api/v1/orgs/${orgId}/transactions?amountMinorFrom=50000&amountMinorTo=200000`);
    await bench('Explorer 5 (reference)', `/api/v1/orgs/${orgId}/transactions?reference=${encodeURIComponent(sampleRef)}`);

    const tExp0 = performance.now();
    const expCreate = await request(app).post(`/api/v1/orgs/${orgId}/exports`).set('Origin', WEB_ORIGIN).set('Cookie', cookie).set('X-CSRF-Token', csrf).send({ kind: 'transactions', params: {} });
    const exportId = expCreate.body.export.id as string;
    await pollUntil(async () => (await request(app).get(`/api/v1/orgs/${orgId}/exports/${exportId}`).set('Cookie', cookie)).body.status === 'succeeded', 'export');
    const tExp1 = performance.now();
    const expDetail = (await request(app).get(`/api/v1/orgs/${orgId}/exports/${exportId}`).set('Cookie', cookie)).body;
    const peakRssMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);
    console.log(`Export all transactions: rows=${expDetail.rowCount}, sizeBytes=${expDetail.sizeBytes}, elapsedMs=${(tExp1 - tExp0).toFixed(0)}, peakRssMb=${peakRssMb}`);
  } finally {
    await worker.stop();
    await boss.stop({ graceful: false }).catch(() => undefined);
    await ownerPool.query(
      'TRUNCATE exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
    );
    await appPool.end();
    await ownerPool.end();
    await rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
