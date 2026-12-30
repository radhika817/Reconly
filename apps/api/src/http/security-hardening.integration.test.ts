import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { createLogger } from './logger.js';
import { ROUTE_POLICY } from './route-policy.js';
import * as passwordService from '../modules/auth/password.service.js';
import { getTestDbConfig } from '../test/test-db.js';

const WEB_ORIGIN = 'http://localhost:5173';
const TEST_PASSWORD = 'TestPassword123!';
const AI_SECRET = 'test-ai-token-secret-minimum-32-chars-long';

describe('Security hardening verification (reconly_test)', () => {
  const cfg = getTestDbConfig();
  let ownerPool: Pool;
  let appPool: Pool;
  let orgId: string;
  let userId: string;
  let logLines: string[];

  beforeAll(async () => {
    ownerPool = new Pool({ connectionString: cfg.ownerTestUrl });
    appPool = new Pool({ connectionString: cfg.appTestUrl });
  });

  afterAll(async () => {
    await appPool.end();
    await ownerPool.end();
  });

  beforeEach(async () => {
    logLines = [];
    await ownerPool.query(
      'TRUNCATE ai_tool_calls, ai_messages, ai_sessions, exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
    );
    orgId = randomUUID();
    userId = randomUUID();
    const pwHash = await passwordService.hashPassword(TEST_PASSWORD);
    await ownerPool.query(
      `INSERT INTO organizations (id, name, default_currency, timezone) VALUES ($1, 'Sec Org', 'INR', 'Asia/Kolkata')`,
      [orgId],
    );
    await ownerPool.query(
      `INSERT INTO users (id, email, display_name, password_hash, is_active) VALUES ($1, 'sec@acme.test', 'Sec Admin', $2, true)`,
      [userId, pwHash],
    );
    await ownerPool.query(
      `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'admin')`,
      [orgId, userId],
    );
  });

  function makeApp(opts?: { nodeEnv?: 'test' | 'production'; checkDb?: () => Promise<boolean> }) {
    const stream = new Writable({
      write(chunk, _enc, cb) {
        logLines.push(chunk.toString('utf8'));
        cb();
      },
    });
    const logger = createLogger('info', stream);
    return createApp({
      checkDb: opts?.checkDb ?? (async () => true),
      pool: appPool,
      logger,
      disableIpRateLimit: true,
      env: {
        NODE_ENV: opts?.nodeEnv ?? 'test',
        WEB_ORIGIN,
        SESSION_IDLE_MINUTES: 30,
        SESSION_ABSOLUTE_HOURS: 12,
        TRUST_PROXY: false,
        AI_TOKEN_SECRET: AI_SECRET,
      },
    });
  }

  it('sets security headers, omits X-Powered-By, and sets Cache-Control no-store on sensitive routes', async () => {
    const app = makeApp();
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', WEB_ORIGIN)
      .send({ email: 'sec@acme.test', password: TEST_PASSWORD });
    expect(loginRes.status).toBe(200);
    expect(loginRes.headers['x-powered-by']).toBeUndefined();
    expect(loginRes.headers['x-content-type-options']).toBe('nosniff');
    expect(loginRes.headers['referrer-policy']).toBeDefined();
    expect(loginRes.headers['x-frame-options']).toBeDefined();
    expect(loginRes.headers['cache-control']).toContain('no-store');

    const cookie = loginRes.headers['set-cookie'] as unknown as string[];
    const meRes = await request(app).get('/api/v1/me').set('Cookie', cookie);
    expect(meRes.status).toBe(200);
    expect(meRes.headers['cache-control']).toContain('no-store');
    expect(JSON.stringify(meRes.body)).not.toContain('passwordHash');
    expect(JSON.stringify(meRes.body)).not.toContain('password_hash');
  });

  it('sets HttpOnly, Secure, SameSite=Lax, Path=/ cookie attributes in production mode', async () => {
    const app = makeApp({ nodeEnv: 'production' });
    const res = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', WEB_ORIGIN)
      .send({ email: 'sec@acme.test', password: TEST_PASSWORD });
    expect(res.status).toBe(200);
    const setCookie = (res.headers['set-cookie'] as unknown as string[]).join('; ');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/');
  });

  it('rejects cross-origin CORS preflight without Access-Control-Allow-Origin', async () => {
    const app = makeApp();
    const res = await request(app)
      .options('/api/v1/me')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'GET');
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('sanitizes error responses across invalid UUID, malformed JSON, 2MB body (413), bad multipart, and DB down (503)', async () => {
    const app = makeApp();
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', WEB_ORIGIN)
      .send({ email: 'sec@acme.test', password: TEST_PASSWORD });
    const cookie = loginRes.headers['set-cookie'] as unknown as string[];
    const csrf = loginRes.body.csrfToken as string;

    const responses = [
      await request(app).get('/api/v1/orgs/not-a-uuid/imports').set('Cookie', cookie),
      await request(app)
        .post(`/api/v1/orgs/${orgId}/sources`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookie)
        .set('X-CSRF-Token', csrf)
        .set('Content-Type', 'application/json')
        .send('{bad-json'),
      await request(app)
        .post(`/api/v1/orgs/${orgId}/sources`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookie)
        .set('X-CSRF-Token', csrf)
        .send({ name: 'x'.repeat(2 * 1024 * 1024), kind: 'gateway' }),
      await request(app)
        .post(`/api/v1/orgs/${orgId}/imports`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookie)
        .set('X-CSRF-Token', csrf)
        .set('Content-Type', 'multipart/form-data; boundary=----bad')
        .send('broken'),
    ];

    expect(responses[2]!.status).toBe(413);

    const dbDownApp = makeApp({ checkDb: async () => false });
    const healthRes = await request(dbDownApp).get('/api/v1/health');
    expect(healthRes.status).toBe(503);

    for (const r of [...responses, healthRes]) {
      const bodyStr = JSON.stringify(r.body);
      expect(bodyStr).not.toMatch(/\bat\s+\S+\.(?:ts|js):\d+/);
      expect(bodyStr).not.toMatch(/\bSELECT\b|\bINSERT\b|\bUPDATE\b/i);
      expect(bodyStr).not.toContain('/home/');
      expect(bodyStr).not.toContain('storage_key');
    }
  });

  it('enforces 403 csrf_failed on every state-changing route in ROUTE_POLICY when X-CSRF-Token is missing', async () => {
    const app = makeApp();
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', WEB_ORIGIN)
      .send({ email: 'sec@acme.test', password: TEST_PASSWORD });
    const cookie = loginRes.headers['set-cookie'] as unknown as string[];

    const mutating = ROUTE_POLICY.filter(
      (r) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method) && !r.csrfExempt,
    );
    expect(mutating.length).toBeGreaterThan(15);

    const dummyUuid = '00000000-0000-4000-8000-000000000099';
    for (const route of mutating) {
      const resolvedPath = route.path
        .replace(':orgId', orgId)
        .replace(/:[A-Za-z0-9_]+/g, dummyUuid);
      const req = request(app)[route.method.toLowerCase() as 'post' | 'put' | 'patch' | 'delete'](
        resolvedPath,
      )
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', cookie);
      const res = await req.send({});
      expect(res.status, `${route.method} ${route.path} expected 403`).toBe(403);
      expect(res.body.code, `${route.method} ${route.path} expected csrf_failed`).toBe(
        'csrf_failed',
      );
    }
  });

  it('hashes passwords with Argon2id prefix and never logs secrets across auth + API calls', async () => {
    const hash = await passwordService.hashPassword(TEST_PASSWORD);
    expect(hash.startsWith('$argon2id$')).toBe(true);

    const app = makeApp();
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', WEB_ORIGIN)
      .send({ email: 'sec@acme.test', password: TEST_PASSWORD });
    expect(loginRes.status).toBe(200);
    const cookie = loginRes.headers['set-cookie'] as unknown as string[];
    const sidMatch = cookie.join(';').match(/reconly_sid=([^;]+)/);
    const sid = sidMatch?.[1] ?? '';
    const csrf = loginRes.body.csrfToken as string;

    await request(app).get('/api/v1/me').set('Cookie', cookie);
    await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf);

    const allLogs = logLines.join('\n');
    expect(allLogs.length).toBeGreaterThan(0);
    expect(allLogs).not.toContain(TEST_PASSWORD);
    expect(allLogs).not.toContain(sid);
    expect(allLogs).not.toContain(csrf);
    expect(allLogs).not.toContain(AI_SECRET);
  });
});
