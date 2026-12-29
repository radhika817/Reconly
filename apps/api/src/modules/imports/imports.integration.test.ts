import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Express } from 'express';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withTenant } from '../../db/tenant.js';
import { createApp } from '../../http/app.js';
import { getTestDbConfig } from '../../test/test-db.js';
import * as passwordService from '../auth/password.service.js';
import { createQueueClient } from '../jobs/jobs.queue.js';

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

async function listAllFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listAllFiles(full)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

describe('Data sources and import upload integration (reconly_test)', () => {
  let ownerPool: Pool;
  let appPool: Pool;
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
    boss = createQueueClient(cfg.appTestUrl);
    await boss.start();
    passwordHash = await passwordService.hashPassword(TEST_PASSWORD);
  });

  beforeEach(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'reconly-imports-test-'));
    await ownerPool.query(
      'TRUNCATE ai_tool_calls, ai_messages, ai_sessions, exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
    );
    await ownerPool.query('DELETE FROM pgboss.job');
    await ownerPool.query('DELETE FROM pgboss.instance');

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

  afterEach(async () => {
    await rm(storageDir, { recursive: true, force: true });
  });

  afterAll(async () => {
    await boss.stop({ timeout: 2_000 }).catch(() => undefined);
    await appPool.end();
    await ownerPool.end();
  });

  function makeApp(overrides?: { maxUploadBytes?: number; maxUploadLinesHard?: number }) {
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
        MAX_UPLOAD_BYTES: overrides?.maxUploadBytes ?? 52_428_800,
        MAX_UPLOAD_LINES_HARD: overrides?.maxUploadLinesHard ?? 400_000,
      },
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

  it('a) uploads samples/gateway-transactions.csv as analyst: 201, sha256 matches manifest, mode 0600, audit row without file contents', async () => {
    const app = makeApp();
    const analyst = await loginAs(app, 'analyst@acme.test');
    const sourceId = await createSource(app, acmeId, analyst, 'gateway', 'Demo Gateway');

    // Duplicate source name returns 409 source_name_taken
    const dupSource = await request(app)
      .post(`/api/v1/orgs/${acmeId}/sources`)
      .set('Cookie', analyst.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', analyst.csrfToken)
      .send({ kind: 'gateway', name: 'Demo Gateway' });
    expect(dupSource.status).toBe(409);
    expect(dupSource.body.code).toBe('source_name_taken');

    const csvPath = path.join(REPO_ROOT, 'samples/gateway-transactions.csv');
    const manifestPath = path.join(REPO_ROOT, 'samples/manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      sha256: { gatewayCsv: string };
    };
    const fileStat = await stat(csvPath);

    const res = await request(app)
      .post(`/api/v1/orgs/${acmeId}/imports`)
      .set('Cookie', analyst.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', analyst.csrfToken)
      .field('sourceId', sourceId)
      .attach('file', csvPath, { contentType: 'text/csv' });

    expect(res.status).toBe(201);
    expect(res.body.duplicate).toBe(false);
    expect(res.body.batch.status).toBe('uploaded');
    expect(res.body.batch.sha256).toBe(manifest.sha256.gatewayCsv);
    expect(res.body.batch.sizeBytes).toBe(fileStat.size);
    expect(res.body.batch.storageKey).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain(storageDir);

    const storedFiles = await listAllFiles(path.join(storageDir, 'imports'));
    expect(storedFiles).toHaveLength(1);
    const st = await stat(storedFiles[0]!);
    expect(st.mode & 0o777).toBe(0o600);

    const auditRes = await ownerPool.query<{
      action: string;
      after: Record<string, unknown>;
    }>(
      `SELECT action, after FROM audit_events WHERE entity_id = $1`,
      [res.body.batch.id],
    );
    expect(auditRes.rows[0]?.action).toBe('import.uploaded');
    expect(auditRes.rows[0]?.after).toMatchObject({
      sourceId,
      sha256: manifest.sha256.gatewayCsv,
      sizeBytes: fileStat.size,
    });
  });

  it('b) & c) deduplicates repeat and 5 concurrent identical uploads per source, while different source creates a second batch', async () => {
    const app = makeApp();
    const analyst = await loginAs(app, 'analyst@acme.test');
    const source1 = await createSource(app, acmeId, analyst, 'gateway', 'Gateway 1');
    const source2 = await createSource(app, acmeId, analyst, 'gateway', 'Gateway 2');
    const csvBuf = Buffer.from('txn_id,amount\nT1,100.00\n', 'utf8');

    const first = await request(app)
      .post(`/api/v1/orgs/${acmeId}/imports`)
      .set('Cookie', analyst.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', analyst.csrfToken)
      .field('sourceId', source1)
      .attach('file', csvBuf, { filename: 'gw.csv', contentType: 'text/csv' });
    expect(first.status).toBe(201);

    const repeat = await request(app)
      .post(`/api/v1/orgs/${acmeId}/imports`)
      .set('Cookie', analyst.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', analyst.csrfToken)
      .field('sourceId', source1)
      .attach('file', csvBuf, { filename: 'gw.csv', contentType: 'text/csv' });
    expect(repeat.status).toBe(200);
    expect(repeat.body.duplicate).toBe(true);
    expect(repeat.body.batch.id).toBe(first.body.batch.id);
    expect(repeat.headers['idempotent-replayed']).toBe('true');

    // Different source creates a second batch
    const otherSource = await request(app)
      .post(`/api/v1/orgs/${acmeId}/imports`)
      .set('Cookie', analyst.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', analyst.csrfToken)
      .field('sourceId', source2)
      .attach('file', csvBuf, { filename: 'gw.csv', contentType: 'text/csv' });
    expect(otherSource.status).toBe(201);
    expect(otherSource.body.batch.id).not.toBe(first.body.batch.id);

    // 5 concurrent identical uploads to a fresh source
    const source3 = await createSource(app, acmeId, analyst, 'bank', 'Bank Race');
    const raceBuf = Buffer.from('utr,credit\nU1,500.00\n', 'utf8');
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app)
          .post(`/api/v1/orgs/${acmeId}/imports`)
          .set('Cookie', analyst.cookie)
          .set('Origin', WEB_ORIGIN)
          .set('X-CSRF-Token', analyst.csrfToken)
          .field('sourceId', source3)
          .attach('file', raceBuf, { filename: 'race.csv', contentType: 'text/csv' }),
      ),
    );

    const createdCount = responses.filter((r) => r.status === 201 && !r.body.duplicate).length;
    const dupCount = responses.filter((r) => r.status === 200 && r.body.duplicate === true).length;
    expect(createdCount).toBe(1);
    expect(dupCount).toBe(4);

    const storedFiles = await listAllFiles(path.join(storageDir, 'imports'));
    expect(storedFiles).toHaveLength(3); // source1, source2, source3
  });

  it('d) enforces size, line, empty, binary signature, NUL byte limits and accepts UTF-8 BOM and formula cells', async () => {
    const app = makeApp({ maxUploadBytes: 200, maxUploadLinesHard: 5 });
    const analyst = await loginAs(app, 'analyst@acme.test');
    const sourceId = await createSource(app, acmeId, analyst, 'gateway', 'Limits Gateway');

    const uploadBuf = (buf: Buffer, filename = 'test.csv', contentType = 'text/csv') =>
      request(app)
        .post(`/api/v1/orgs/${acmeId}/imports`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .field('sourceId', sourceId)
        .attach('file', buf, { filename, contentType });

    // > MAX_UPLOAD_BYTES -> 413
    const tooBig = await uploadBuf(Buffer.alloc(250, 'a'));
    expect(tooBig.status).toBe(413);
    expect(tooBig.body.code).toBe('payload_too_large');

    // > MAX_UPLOAD_LINES_HARD -> 422
    const tooManyLines = await uploadBuf(Buffer.from('a\nb\nc\nd\ne\nf\ng\n'));
    expect(tooManyLines.status).toBe(422);
    expect(tooManyLines.body.code).toBe('too_many_lines');

    // Empty file -> 422
    const empty = await uploadBuf(Buffer.alloc(0));
    expect(empty.status).toBe(422);
    expect(empty.body.code).toBe('empty_file');

    // PNG, PDF, ZIP, NUL bytes -> 415
    for (const bad of [
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]),
      Buffer.from('%PDF-1.7\nhello'),
      Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]),
      Buffer.from('a,b\x00c\n'),
    ]) {
      const res = await uploadBuf(bad);
      expect(res.status).toBe(415);
      expect(res.body.code).toBe('unsupported_file_type');
    }

    // No temp or stored files left behind from rejections
    expect(await listAllFiles(storageDir)).toEqual([]);

    // UTF-8 BOM + formula-injection cells accepted unchanged
    const bomFormula = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('desc\n"=HYPERLINK(""http://x"",""y"")"\n'),
    ]);
    const ok = await uploadBuf(bomFormula, 'bom.csv');
    expect(ok.status).toBe(201);
    expect(ok.body.batch.sha256).toBe(createHash('sha256').update(bomFormula).digest('hex'));
  });

  it('e) cleans up temp file on client abort mid-stream', async () => {
    const app = makeApp();
    const analyst = await loginAs(app, 'analyst@acme.test');
    const sourceId = await createSource(app, acmeId, analyst, 'gateway', 'Abort Gateway');

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };

    try {
      const boundary = '----ReconlyAbortBoundary';
      const head =
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="sourceId"\r\n\r\n` +
        `${sourceId}\r\n` +
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="file"; filename="abort.csv"\r\n` +
        `Content-Type: text/csv\r\n\r\n` +
        `col1,col2\n1,2\n`;

      await new Promise<void>((resolve) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port: addr.port,
          path: `/api/v1/orgs/${acmeId}/imports`,
          method: 'POST',
          headers: {
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
            Cookie: analyst.cookie.join('; '),
            Origin: WEB_ORIGIN,
            'X-CSRF-Token': analyst.csrfToken,
          },
        });
        req.on('error', () => resolve());
        req.write(head);
        setTimeout(() => {
          req.destroy(new Error('client_aborted'));
          resolve();
        }, 50);
      });

      // Give stream cleanup a moment to unlink temp file
      await new Promise((r) => setTimeout(r, 150));
      expect(await listAllFiles(storageDir)).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('f) & g) validates field ordering, source org ownership, multiple files, and sanitizes filenames', async () => {
    const app = makeApp();
    const analyst = await loginAs(app, 'analyst@acme.test');
    const northwind = await loginAs(app, 'admin@northwind.test');
    const acmeSource = await createSource(app, acmeId, analyst, 'gateway', 'Acme GW');
    const nwSource = await createSource(app, northwindId, northwind, 'gateway', 'NW GW');

    // Cross-org sourceId -> 404
    const crossOrg = await request(app)
      .post(`/api/v1/orgs/${acmeId}/imports`)
      .set('Cookie', analyst.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', analyst.csrfToken)
      .field('sourceId', nwSource)
      .attach('file', Buffer.from('a\n1\n'), { filename: 'a.csv', contentType: 'text/csv' });
    expect(crossOrg.status).toBe(404);

    // Non-UUID sourceId -> 422
    const badUuid = await request(app)
      .post(`/api/v1/orgs/${acmeId}/imports`)
      .set('Cookie', analyst.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', analyst.csrfToken)
      .field('sourceId', 'not-a-uuid')
      .attach('file', Buffer.from('a\n1\n'), { filename: 'a.csv', contentType: 'text/csv' });
    expect(badUuid.status).toBe(422);

    // File part before sourceId -> 422
    const fileFirst = await request(app)
      .post(`/api/v1/orgs/${acmeId}/imports`)
      .set('Cookie', analyst.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', analyst.csrfToken)
      .attach('file', Buffer.from('a\n1\n'), { filename: 'a.csv', contentType: 'text/csv' })
      .field('sourceId', acmeSource);
    expect(fileFirst.status).toBe(422);

    // Two file parts -> 422
    const twoFiles = await request(app)
      .post(`/api/v1/orgs/${acmeId}/imports`)
      .set('Cookie', analyst.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', analyst.csrfToken)
      .field('sourceId', acmeSource)
      .attach('file', Buffer.from('a\n1\n'), { filename: 'a.csv', contentType: 'text/csv' })
      .attach('file', Buffer.from('b\n2\n'), { filename: 'b.csv', contentType: 'text/csv' });
    expect(twoFiles.status).toBe(422);

    // Path traversal display names are sanitized and stored under imports/<orgId>/<uuid>
    const traversal1 = await request(app)
      .post(`/api/v1/orgs/${acmeId}/imports`)
      .set('Cookie', analyst.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', analyst.csrfToken)
      .field('sourceId', acmeSource)
      .attach('file', Buffer.from('a\n1\n'), {
        filename: '../../etc/passwd',
        contentType: 'text/plain',
      });
    expect(traversal1.status).toBe(201);
    expect(traversal1.body.batch.filename).toBe('passwd');

    const traversal2 = await request(app)
      .post(`/api/v1/orgs/${acmeId}/imports`)
      .set('Cookie', analyst.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', analyst.csrfToken)
      .field('sourceId', acmeSource)
      .attach('file', Buffer.from('a\n2\n'), {
        filename: 'a/b\\c.csv',
        contentType: 'text/csv',
      });
    expect(traversal2.status).toBe(201);
    expect(traversal2.body.batch.filename).toBe('c.csv');

    const files = await listAllFiles(path.join(storageDir, 'imports', acmeId));
    expect(files).toHaveLength(2);
    for (const f of files) {
      expect(path.basename(f)).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
    }
  });

  it('h) enforces CSRF and Idempotency-Key on POST /imports', async () => {
    const app = makeApp();
    const analyst = await loginAs(app, 'analyst@acme.test');
    const sourceId = await createSource(app, acmeId, analyst, 'gateway', 'Idem GW');

    // Missing CSRF token -> 403 csrf_failed
    const noCsrf = await request(app)
      .post(`/api/v1/orgs/${acmeId}/imports`)
      .set('Cookie', analyst.cookie)
      .set('Origin', WEB_ORIGIN)
      .field('sourceId', sourceId)
      .attach('file', Buffer.from('a\n1\n'), { filename: 'a.csv', contentType: 'text/csv' });
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.body.code).toBe('csrf_failed');

    // With Idempotency-Key: same key + same file replays; same key + different file -> 422
    const first = await request(app)
      .post(`/api/v1/orgs/${acmeId}/imports`)
      .set('Cookie', analyst.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('Idempotency-Key', 'upload-key-1')
      .field('sourceId', sourceId)
      .attach('file', Buffer.from('a\n1\n'), { filename: 'a.csv', contentType: 'text/csv' });
    expect(first.status).toBe(201);

    const replay = await request(app)
      .post(`/api/v1/orgs/${acmeId}/imports`)
      .set('Cookie', analyst.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('Idempotency-Key', 'upload-key-1')
      .field('sourceId', sourceId)
      .attach('file', Buffer.from('a\n1\n'), { filename: 'a.csv', contentType: 'text/csv' });
    expect(replay.status).toBe(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body.batch.id).toBe(first.body.batch.id);

    const reuse = await request(app)
      .post(`/api/v1/orgs/${acmeId}/imports`)
      .set('Cookie', analyst.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('Idempotency-Key', 'upload-key-1')
      .field('sourceId', sourceId)
      .attach('file', Buffer.from('a\n999\n'), { filename: 'b.csv', contentType: 'text/csv' });
    expect(reuse.status).toBe(422);
    expect(reuse.body.code).toBe('idempotency_key_reuse');
  });

  it('j) & k) enforces tenant isolation, RLS, composite FK, no DELETE/TRUNCATE, and cursor pagination on GET /imports', async () => {
    const app = makeApp();
    const analyst = await loginAs(app, 'analyst@acme.test');
    const northwind = await loginAs(app, 'admin@northwind.test');

    const acmeSource = await createSource(app, acmeId, analyst, 'gateway', 'Acme GW');
    const nwSource = await createSource(app, northwindId, northwind, 'gateway', 'NW GW');

    const nwUpload = await request(app)
      .post(`/api/v1/orgs/${northwindId}/imports`)
      .set('Cookie', northwind.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', northwind.csrfToken)
      .field('sourceId', nwSource)
      .attach('file', Buffer.from('a\nnorthwind\n'), {
        filename: 'nw.csv',
        contentType: 'text/csv',
      });
    expect(nwUpload.status).toBe(201);

    // Acme user cannot read Northwind batch
    const crossGet = await request(app)
      .get(`/api/v1/orgs/${acmeId}/imports/${nwUpload.body.batch.id}`)
      .set('Cookie', analyst.cookie);
    expect(crossGet.status).toBe(404);

    // Upload 3 batches in Acme and paginate with limit=2
    for (const n of ['1', '2', '3']) {
      const up = await request(app)
        .post(`/api/v1/orgs/${acmeId}/imports`)
        .set('Cookie', analyst.cookie)
        .set('Origin', WEB_ORIGIN)
        .set('X-CSRF-Token', analyst.csrfToken)
        .field('sourceId', acmeSource)
        .attach('file', Buffer.from(`a\n${n}\n`), {
          filename: `f${n}.csv`,
          contentType: 'text/csv',
        });
      expect(up.status).toBe(201);
    }

    const page1 = await request(app)
      .get(`/api/v1/orgs/${acmeId}/imports?limit=2`)
      .set('Cookie', analyst.cookie);
    expect(page1.status).toBe(200);
    expect(page1.body.items).toHaveLength(2);
    expect(page1.body.nextCursor).toBeTruthy();
    expect(JSON.stringify(page1.body)).not.toContain(nwUpload.body.batch.sha256);
    expect(JSON.stringify(page1.body)).not.toContain(storageDir);

    const page2 = await request(app)
      .get(`/api/v1/orgs/${acmeId}/imports?limit=2&cursor=${page1.body.nextCursor}`)
      .set('Cookie', analyst.cookie);
    expect(page2.status).toBe(200);
    expect(page2.body.items).toHaveLength(1);
    expect(page2.body.nextCursor).toBeNull();

    // RLS fail-closed & no DELETE/TRUNCATE for reconly_app
    expect((await appPool.query('SELECT id FROM data_sources')).rows).toEqual([]);
    expect((await appPool.query('SELECT id FROM import_batches')).rows).toEqual([]);
    await expect(appPool.query('DELETE FROM data_sources')).rejects.toThrow(/permission denied/i);
    await expect(appPool.query('TRUNCATE data_sources')).rejects.toThrow(/permission denied/i);
    await expect(appPool.query('DELETE FROM import_batches')).rejects.toThrow(/permission denied/i);
    await expect(appPool.query('TRUNCATE import_batches')).rejects.toThrow(/permission denied/i);

    // Composite FK rejects batch referencing another org's source
    const acmeCtx = { userId: analyst.userId, orgId: acmeId, role: 'analyst' as const };
    await expect(
      withTenant(appPool, acmeCtx, async (client) => {
        await client.query(
          `INSERT INTO import_batches
             (org_id, source_id, file_sha256, storage_key, original_filename, size_bytes, uploaded_by)
           VALUES ($1, $2, $3, 'imports/fake', 'f.csv', 10, $4)`,
          [acmeId, nwSource, 'a'.repeat(64), analyst.userId],
        );
      }),
    ).rejects.toThrow(/fk_import_batches_source_org/i);
  });
});
