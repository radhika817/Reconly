import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_RULE_SET,
  mappingProfileSchema,
  type MappingProfile,
} from '@reconly/shared';
import { generateDatasetInMemory } from '@reconly/synth';
import { Pool } from 'pg';
import pino from 'pino';
import request from 'supertest';
import { createApp } from '../apps/api/src/http/app.js';
import * as passwordService from '../apps/api/src/modules/auth/password.service.js';
import { createQueueClient } from '../apps/api/src/modules/jobs/jobs.queue.js';
import {
  canonicalizeRunGroups,
  hashCanonicalGolden,
  serializeCanonicalGolden,
} from '../apps/api/src/modules/recon/golden-canonicalize.js';
import { LocalFileStore } from '../apps/api/src/storage/file-store.js';
import { getTestDbConfig } from '../apps/api/src/test/test-db.js';
import { startWorker } from '../apps/api/src/worker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_ORIGIN = 'http://localhost:5173';

function loadProfile(name: string): MappingProfile {
  return mappingProfileSchema.parse(
    JSON.parse(readFileSync(path.resolve(REPO_ROOT, 'tests/fixtures/mapping-profiles', name), 'utf8')),
  );
}

async function pollUntil(fn: () => Promise<boolean>, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Timed out polling');
}

async function main() {
  if (process.env.CONFIRM_GOLDEN_UPDATE !== '1') {
    console.error(
      'Refusing to update golden file. Re-run with CONFIRM_GOLDEN_UPDATE=1 if this change is intentional (and bump ENGINE_VERSION).',
    );
    process.exit(1);
  }

  const cfg = getTestDbConfig();
  const ownerPool = new Pool({ connectionString: cfg.ownerTestUrl });
  const appPool = new Pool({ connectionString: cfg.appTestUrl });
  const boss = createQueueClient(cfg.appTestUrl);
  await boss.start();
  const storageDir = await mkdtemp(path.join(os.tmpdir(), 'reconly-golden-update-'));

  const silentLogger = pino({ level: 'silent' }, new Writable({ write(_c, _e, cb) { cb(); } }));
  const worker = await startWorker({
    databaseUrl: cfg.appTestUrl,
    pool: appPool,
    logger: silentLogger,
    concurrency: 2,
    shutdownSeconds: 5,
    fileStore: new LocalFileStore(storageDir),
    includeSystemTestJobs: false,
    previewMaxBytes: 1_048_576,
    maxImportRows: 200_000,
  });

  try {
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

    await ownerPool.query(
      'TRUNCATE exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
    );
    await ownerPool.query('DELETE FROM pgboss.job');
    await ownerPool.query('DELETE FROM pgboss.instance');

    const orgId = '10000000-0000-4000-8000-000000000001';
    const passwordHash = await passwordService.hashPassword('TestPassword123!');
    await ownerPool.query(
      `INSERT INTO organizations (id, name, default_currency, timezone)
       VALUES ($1, 'Golden Org', 'INR', 'Asia/Kolkata')`,
      [orgId],
    );
    const uRes = await ownerPool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, display_name)
       VALUES ('analyst@acme.test', $1, 'Analyst') RETURNING id`,
      [passwordHash],
    );
    const userId = uRes.rows[0]!.id;
    await ownerPool.query(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'analyst')`, [
      orgId,
      userId,
    ]);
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

    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', WEB_ORIGIN)
      .send({ email: 'analyst@acme.test', password: 'TestPassword123!' });
    const cookie = loginRes.headers['set-cookie'] as unknown as string[];
    const csrf = loginRes.body.csrfToken as string;

    const gwSrc = await request(app)
      .post(`/api/v1/orgs/${orgId}/sources`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .send({ kind: 'gateway', name: 'Demo Gateway' });
    const bkSrc = await request(app)
      .post(`/api/v1/orgs/${orgId}/sources`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .send({ kind: 'bank', name: 'Demo Bank' });

    const dataset = await generateDatasetInMemory({
      seed: 42,
      volume: 300,
      gatewayFormat: 'a',
      asOf: '2026-03-31',
    });

    const uploadAndCommit = async (
      sourceId: string,
      filename: string,
      csvText: string,
      profile: MappingProfile,
    ) => {
      const up = await request(app)
        .post(`/api/v1/orgs/${orgId}/imports`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookie)
        .set('X-CSRF-Token', csrf)
        .field('sourceId', sourceId)
        .attach('file', Buffer.from(csvText, 'utf8'), filename);
      const batchId = up.body.batch.id as string;
      await pollUntil(async () => {
        const r = await request(app).get(`/api/v1/orgs/${orgId}/imports/${batchId}`).set('Cookie', cookie);
        return r.body.status === 'previewed';
      });
      const b1 = await request(app).get(`/api/v1/orgs/${orgId}/imports/${batchId}`).set('Cookie', cookie);
      await request(app)
        .put(`/api/v1/orgs/${orgId}/imports/${batchId}/mapping`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookie)
        .set('X-CSRF-Token', csrf)
        .set('If-Match', String(b1.body.version))
        .send({ profile, saveAsProfile: true });
      await request(app)
        .post(`/api/v1/orgs/${orgId}/imports/${batchId}/validate`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookie)
        .set('X-CSRF-Token', csrf)
        .set('Idempotency-Key', `v-${batchId}`);
      await pollUntil(async () => {
        const r = await request(app).get(`/api/v1/orgs/${orgId}/imports/${batchId}`).set('Cookie', cookie);
        return r.body.status === 'validated';
      });
      const b2 = await request(app).get(`/api/v1/orgs/${orgId}/imports/${batchId}`).set('Cookie', cookie);
      await request(app)
        .post(`/api/v1/orgs/${orgId}/imports/${batchId}/commit`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookie)
        .set('X-CSRF-Token', csrf)
        .set('If-Match', String(b2.body.version))
        .set('Idempotency-Key', `c-${batchId}`);
      await pollUntil(async () => {
        const r = await request(app).get(`/api/v1/orgs/${orgId}/imports/${batchId}`).set('Cookie', cookie);
        return r.body.status === 'committed';
      });
    };

    await uploadAndCommit(gwSrc.body.id, 'gateway.csv', dataset.gatewayCsv, loadProfile('gateway-a.json'));
    await uploadAndCommit(bkSrc.body.id, 'bank.csv', dataset.bankCsv, loadProfile('bank.json'));

    const runRes = await request(app)
      .post(`/api/v1/orgs/${orgId}/recon-runs`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .send({ asOf: '2026-03-31' });
    const runId = runRes.body.run.id as string;
    await pollUntil(async () => {
      const r = await request(app).get(`/api/v1/orgs/${orgId}/recon-runs/${runId}`).set('Cookie', cookie);
      return r.body.status === 'succeeded';
    });

    const groups = [];
    let cursor: string | null = null;
    do {
      const url: string = cursor
        ? `/api/v1/orgs/${orgId}/recon-runs/${runId}/groups?limit=200&cursor=${encodeURIComponent(cursor)}`
        : `/api/v1/orgs/${orgId}/recon-runs/${runId}/groups?limit=200`;
      const gRes = await request(app).get(url).set('Cookie', cookie);
      groups.push(...gRes.body.items);
      cursor = gRes.body.nextCursor;
    } while (cursor);

    const txRows = await ownerPool.query<{ id: string; external_id: string | null; reference: string | null }>(
      `SELECT id, external_id, reference FROM transactions WHERE org_id = $1`,
      [orgId],
    );
    const extIdByTxId = new Map<string, string>();
    for (const r of txRows.rows) {
      extIdByTxId.set(r.id, r.external_id ?? r.reference ?? r.id);
    }

    const canonical = canonicalizeRunGroups(groups, extIdByTxId);
    const prettyJson = `${JSON.stringify(canonical, null, 2)}\n`;
    const sha256 = hashCanonicalGolden(serializeCanonicalGolden(canonical));

    const goldenDir = path.resolve(REPO_ROOT, 'tests/fixtures/golden');
    await mkdir(goldenDir, { recursive: true });
    await writeFile(path.join(goldenDir, 'recon-default.json'), prettyJson, 'utf8');
    await writeFile(path.join(goldenDir, 'recon-default.sha256'), `${sha256}\n`, 'utf8');

    console.log(`Updated golden fixture: ${canonical.length} groups, sha256=${sha256}`);
  } finally {
    await worker.stop();
    await boss.stop({ graceful: false }).catch(() => undefined);
    await appPool.end();
    await ownerPool.end();
    await rm(storageDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
