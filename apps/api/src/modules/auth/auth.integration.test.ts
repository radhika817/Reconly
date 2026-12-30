import { Writable } from 'node:stream';
import { can, DEFAULT_RULE_SET, ROLES, type Action, type Role } from '@reconly/shared';
import { ROUTE_POLICY, normalizeRoutePath } from '../../http/route-policy.js';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../http/app.js';
import { createLogger } from '../../http/logger.js';
import { getTestDbConfig } from '../../test/test-db.js';
import * as passwordService from './password.service.js';
import { hashEmail, hashSessionToken, SESSION_COOKIE_NAME } from './session.service.js';

const WEB_ORIGIN = 'http://localhost:5173';
const TEST_PASSWORD = 'TestPassword123!';

interface MatrixEndpoint {
  method: 'get' | 'post' | 'put';
  pathTemplate: string;
  action: Action;
  expectedSuccessStatus?: number;
  body?: (role: Role) => Record<string, unknown>;
}

function extractSidFromSetCookie(setCookieHeader: string[] | undefined): string {
  const cookieStr = setCookieHeader?.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
  if (!cookieStr) {
    throw new Error('Missing reconly_sid Set-Cookie header');
  }
  const valuePart = cookieStr.split(';')[0] ?? '';
  return valuePart.slice(`${SESSION_COOKIE_NAME}=`.length);
}

describe('Auth, CSRF, Lockout, Tenancy & RBAC integration (reconly_test)', () => {
  let ownerPool: Pool;
  let appPool: Pool;
  let acmeId: string;
  let northwindId: string;
  let passwordHash: string;

  const userIds: Record<string, string> = {};

  beforeAll(async () => {
    const cfg = getTestDbConfig();
    ownerPool = new Pool({ connectionString: cfg.ownerTestUrl });
    appPool = new Pool({ connectionString: cfg.appTestUrl });
    passwordHash = await passwordService.hashPassword(TEST_PASSWORD);
  });

  beforeEach(async () => {
    await ownerPool.query(
      'TRUNCATE ai_tool_calls, ai_messages, ai_sessions, exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
    );

    acmeId = '10000000-0000-4000-8000-000000000001';
    northwindId = '10000000-0000-4000-8000-000000000002';

    await ownerPool.query(
      `INSERT INTO organizations (id, name, default_currency, timezone)
       VALUES ($1, 'Acme Payments Pvt Ltd', 'INR', 'Asia/Kolkata'),
              ($2, 'Northwind Retail', 'INR', 'Asia/Kolkata')`,
      [acmeId, northwindId],
    );

    const emails = [
      'admin@acme.test',
      'analyst@acme.test',
      'reviewer@acme.test',
      'auditor@acme.test',
      'admin@northwind.test',
      'multi@reconly.test',
      'inactive@acme.test',
    ];

    for (const email of emails) {
      const isActive = email !== 'inactive@acme.test';
      const res = await ownerPool.query<{ id: string }>(
        `INSERT INTO users (email, display_name, password_hash, is_active)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [email, email.split('@')[0] ?? email, passwordHash, isActive],
      );
      userIds[email] = res.rows[0]!.id;
    }

    await ownerPool.query(
      `INSERT INTO memberships (user_id, org_id, role)
       VALUES ($1, $7, 'admin'),
              ($2, $7, 'analyst'),
              ($3, $7, 'reviewer'),
              ($4, $7, 'auditor'),
              ($5, $8, 'admin'),
              ($6, $7, 'analyst'),
              ($6, $8, 'reviewer')`,
      [
        userIds['admin@acme.test'],
        userIds['analyst@acme.test'],
        userIds['reviewer@acme.test'],
        userIds['auditor@acme.test'],
        userIds['admin@northwind.test'],
        userIds['multi@reconly.test'],
        acmeId,
        northwindId,
      ],
    );

    // Seed one audit event per org via owner with explicit app.org_id
    for (const [orgId, label] of [
      [acmeId, 'acme.seeded'],
      [northwindId, 'northwind.seeded'],
    ] as const) {
      const client = await ownerPool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.org_id', $1, true)", [orgId]);
        await client.query(
          `INSERT INTO audit_events (org_id, actor_id, action, entity_type, entity_id, request_id)
           VALUES ($1, NULL, $2, 'organization', $3, 'req-seed')`,
          [orgId, label, orgId],
        );
        await client.query('COMMIT');
      } finally {
        client.release();
      }
    }
  });

  afterAll(async () => {
    await appPool.end();
    await ownerPool.end();
  });

  function makeApp(opts?: { nodeEnv?: 'development' | 'production'; now?: () => Date }) {
    const logChunks: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        logChunks.push(chunk.toString());
        cb();
      },
    });
    const logger = createLogger('info', stream);
    const app = createApp({
      pool: appPool,
      checkDb: async () => true,
      logger,
      disableIpRateLimit: true,
      now: opts?.now,
      env: {
        NODE_ENV: opts?.nodeEnv ?? 'development',
        WEB_ORIGIN,
        SESSION_IDLE_MINUTES: 30,
        SESSION_ABSOLUTE_HOURS: 12,
        TRUST_PROXY: false,
      },
    });
    return { app, logChunks };
  }

  async function loginAs(
    app: ReturnType<typeof makeApp>['app'],
    email: string,
    extraCookie?: string,
  ) {
    const req = request(app)
      .post('/api/v1/auth/login')
      .set('Origin', WEB_ORIGIN)
      .send({ email, password: TEST_PASSWORD });
    if (extraCookie) {
      req.set('Cookie', extraCookie);
    }
    const res = await req;
    const setCookie = res.headers['set-cookie'] as unknown as string[] | undefined;
    const sid = extractSidFromSetCookie(setCookie);
    return {
      res,
      cookie: `${SESSION_COOKIE_NAME}=${sid}`,
      sid,
      csrfToken: (res.body as { csrfToken: string }).csrfToken,
    };
  }

  it('a) login sets HttpOnly, SameSite=Lax (and Secure in prod) cookie and stores only SHA-256 hash', async () => {
    const { app: devApp } = makeApp({ nodeEnv: 'development' });
    const devLogin = await loginAs(devApp, 'analyst@acme.test');

    expect(devLogin.res.status).toBe(200);
    const devCookies = devLogin.res.headers['set-cookie'] as unknown as string[];
    const devCookie = devCookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`)) ?? '';
    expect(devCookie).toContain('HttpOnly');
    expect(devCookie).toContain('SameSite=Lax');
    expect(devCookie).not.toContain('Secure');

    const dbRow = await ownerPool.query<{ token_hash: string }>(
      'SELECT token_hash FROM sessions WHERE user_id = $1',
      [userIds['analyst@acme.test']],
    );
    expect(dbRow.rows).toHaveLength(1);
    expect(dbRow.rows[0]?.token_hash).toBe(hashSessionToken(devLogin.sid));
    expect(dbRow.rows[0]?.token_hash).not.toBe(devLogin.sid);

    const { app: prodApp } = makeApp({ nodeEnv: 'production' });
    const prodLogin = await loginAs(prodApp, 'analyst@acme.test');
    const prodCookies = prodLogin.res.headers['set-cookie'] as unknown as string[];
    const prodCookie = prodCookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`)) ?? '';
    expect(prodCookie).toContain('Secure');
  });

  it('b) returns identical 401 response for unknown email, wrong password, and inactive user; still verifies dummy hash', async () => {
    const { app } = makeApp();
    const verifySpy = vi.spyOn(passwordService, 'verifyPassword');

    const unknownRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', WEB_ORIGIN)
      .send({ email: 'nobody@acme.test', password: TEST_PASSWORD });

    expect(verifySpy).toHaveBeenCalledTimes(1);
    verifySpy.mockRestore();

    const wrongPassRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', WEB_ORIGIN)
      .send({ email: 'analyst@acme.test', password: 'wrong-password' });

    const inactiveRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', WEB_ORIGIN)
      .send({ email: 'inactive@acme.test', password: TEST_PASSWORD });

    expect(unknownRes.status).toBe(401);
    expect(wrongPassRes.status).toBe(401);
    expect(inactiveRes.status).toBe(401);

    // Strip request_id and compare exact error shape & message
    const normalize = (body: Record<string, unknown>) => ({
      ...body,
      request_id: 'normalized',
    });
    expect(normalize(unknownRes.body)).toEqual(normalize(wrongPassRes.body));
    expect(normalize(inactiveRes.body)).toEqual(normalize(wrongPassRes.body));
    expect(unknownRes.body.code).toBe('invalid_credentials');
  });

  it('c) locks account after 5 failures with 429 and Retry-After; auth_events stores email_hash not plaintext', async () => {
    const { app } = makeApp();
    const targetEmail = 'analyst@acme.test';

    for (let i = 0; i < 5; i++) {
      const res = await request(app)
        .post('/api/v1/auth/login')
        .set('Origin', WEB_ORIGIN)
        .send({ email: targetEmail, password: 'bad-password' });
      expect(res.status).toBe(401);
    }

    // Even with the CORRECT password, 6th attempt is locked out
    const lockedRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', WEB_ORIGIN)
      .send({ email: targetEmail, password: TEST_PASSWORD });

    expect(lockedRes.status).toBe(429);
    expect(lockedRes.body.code).toBe('too_many_attempts');
    expect(lockedRes.headers['retry-after']).toBeDefined();

    const events = await ownerPool.query<{
      event_type: string;
      email_hash: string | null;
      reason: string | null;
    }>('SELECT event_type, email_hash, reason FROM auth_events');

    expect(events.rows.filter((e) => e.event_type === 'login_failure')).toHaveLength(5);
    expect(events.rows.filter((e) => e.event_type === 'lockout')).toHaveLength(1);
    const serialized = JSON.stringify(events.rows);
    expect(serialized).not.toContain(targetEmail);
    expect(events.rows[0]?.email_hash).toBe(hashEmail(targetEmail));
  });

  it('d) prevents session fixation by revoking old cookie on new login', async () => {
    const { app } = makeApp();
    const first = await loginAs(app, 'analyst@acme.test');
    const second = await loginAs(app, 'analyst@acme.test', first.cookie);

    expect(second.sid).not.toBe(first.sid);

    const oldMe = await request(app).get('/api/v1/me').set('Cookie', first.cookie);
    expect(oldMe.status).toBe(401);

    const newMe = await request(app).get('/api/v1/me').set('Cookie', second.cookie);
    expect(newMe.status).toBe(200);
  });

  it('e) revokes session on logout and enforces idle and absolute expiry', async () => {
    let currentTime = new Date('2026-12-21T00:00:00.000Z');
    const { app } = makeApp({ now: () => currentTime });

    // Logout revokes session
    const s1 = await loginAs(app, 'analyst@acme.test');
    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', s1.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', s1.csrfToken);
    expect(logoutRes.status).toBe(204);

    const afterLogout = await request(app).get('/api/v1/me').set('Cookie', s1.cookie);
    expect(afterLogout.status).toBe(401);

    // Idle expiry (> 30 minutes)
    const s2 = await loginAs(app, 'analyst@acme.test');
    currentTime = new Date('2026-12-21T00:31:00.000Z');
    const idleExpired = await request(app).get('/api/v1/me').set('Cookie', s2.cookie);
    expect(idleExpired.status).toBe(401);

    // Absolute expiry (> 12 hours, even with recent activity)
    currentTime = new Date('2026-12-21T01:00:00.000Z');
    const s3 = await loginAs(app, 'analyst@acme.test');
    await ownerPool.query('UPDATE sessions SET last_seen_at = $1 WHERE token_hash = $2', [
      new Date('2026-12-21T13:05:00.000Z'),
      hashSessionToken(s3.sid),
    ]);
    currentTime = new Date('2026-12-21T13:06:00.000Z');
    const absExpired = await request(app).get('/api/v1/me').set('Cookie', s3.cookie);
    expect(absExpired.status).toBe(401);
  });

  it('f) enforces CSRF token and Origin on state-changing routes', async () => {
    const { app } = makeApp();
    const s = await loginAs(app, 'analyst@acme.test');

    // Missing X-CSRF-Token
    const noToken = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', s.cookie)
      .set('Origin', WEB_ORIGIN);
    expect(noToken.status).toBe(403);
    expect(noToken.body.code).toBe('csrf_failed');

    // Wrong X-CSRF-Token
    const badToken = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', s.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', 'wrong-token');
    expect(badToken.status).toBe(403);
    expect(badToken.body.code).toBe('csrf_failed');

    // Wrong Origin
    const badOrigin = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', s.cookie)
      .set('Origin', 'https://evil.example.com')
      .set('X-CSRF-Token', s.csrfToken);
    expect(badOrigin.status).toBe(403);
    expect(badOrigin.body.code).toBe('csrf_failed');

    // Valid Origin + CSRF succeeds
    const ok = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', s.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', s.csrfToken);
    expect(ok.status).toBe(204);
  });

  it('g) enforces tenant isolation: 404 for non-members and scoped data for multi-org users', async () => {
    const { app } = makeApp();

    // Acme analyst gets 404 (not 403) on Northwind
    const acmeAnalyst = await loginAs(app, 'analyst@acme.test');
    const nonMemberRes = await request(app)
      .get(`/api/v1/orgs/${northwindId}`)
      .set('Cookie', acmeAnalyst.cookie);
    expect(nonMemberRes.status).toBe(404);
    expect(nonMemberRes.body.code).toBe('not_found');

    // Multi-org user sees both orgs in /me, and org-scoped calls return only that org's data
    const multi = await loginAs(app, 'multi@reconly.test');
    const meRes = await request(app).get('/api/v1/me').set('Cookie', multi.cookie);
    expect(meRes.status).toBe(200);
    expect(meRes.body.memberships).toHaveLength(2);

    const orgARes = await request(app)
      .get(`/api/v1/orgs/${acmeId}`)
      .set('Cookie', multi.cookie);
    expect(orgARes.status).toBe(200);
    expect(orgARes.body.organization.id).toBe(acmeId);
    expect(orgARes.body.role).toBe('analyst');

    const orgBRes = await request(app)
      .get(`/api/v1/orgs/${northwindId}`)
      .set('Cookie', multi.cookie);
    expect(orgBRes.status).toBe(200);
    expect(orgBRes.body.organization.id).toBe(northwindId);
    expect(orgBRes.body.role).toBe('reviewer');

    // Acme admin querying Acme audit-events sees only Acme events, never Northwind events
    const acmeAdmin = await loginAs(app, 'admin@acme.test');
    const acmeAudits = await request(app)
      .get(`/api/v1/orgs/${acmeId}/audit-events`)
      .set('Cookie', acmeAdmin.cookie);
    expect(acmeAudits.status).toBe(200);
    expect(acmeAudits.body.items).toHaveLength(1);
    expect(acmeAudits.body.items[0]?.action).toBe('acme.seeded');
  });

  it('h) tenant isolation and RBAC endpoint matrix: enforces role permissions and non-member 404 across all endpoints', async () => {
    const { app } = makeApp();

    const acmeSessions: Record<Role, Awaited<ReturnType<typeof loginAs>>> = {
      admin: await loginAs(app, 'admin@acme.test'),
      analyst: await loginAs(app, 'analyst@acme.test'),
      reviewer: await loginAs(app, 'reviewer@acme.test'),
      auditor: await loginAs(app, 'auditor@acme.test'),
    };
    const nonMemberSession = await loginAs(app, 'admin@northwind.test');

    const endpoints: MatrixEndpoint[] = [
      { method: 'get', pathTemplate: '/api/v1/orgs/:orgId', action: 'data.view' },
      { method: 'get', pathTemplate: '/api/v1/orgs/:orgId/audit-events', action: 'audit.view' },
      { method: 'get', pathTemplate: '/api/v1/orgs/:orgId/jobs', action: 'data.view' },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/jobs/00000000-0000-4000-8000-000000000099',
        action: 'data.view',
        expectedSuccessStatus: 404,
      },
      { method: 'get', pathTemplate: '/api/v1/orgs/:orgId/sources', action: 'data.view' },
      {
        method: 'post',
        pathTemplate: '/api/v1/orgs/:orgId/sources',
        action: 'mappings.edit',
        expectedSuccessStatus: 201,
        body: (role) => ({ kind: 'gateway', name: `Matrix Source ${role}` }),
      },
      { method: 'get', pathTemplate: '/api/v1/orgs/:orgId/imports', action: 'data.view' },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/imports/00000000-0000-4000-8000-000000000099',
        action: 'data.view',
        expectedSuccessStatus: 404,
      },
      {
        method: 'post',
        pathTemplate: '/api/v1/orgs/:orgId/imports',
        action: 'imports.upload_commit',
        expectedSuccessStatus: 422,
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/imports/00000000-0000-4000-8000-000000000099/preview',
        action: 'data.view',
        expectedSuccessStatus: 404,
      },
      {
        method: 'post',
        pathTemplate: '/api/v1/orgs/:orgId/imports/00000000-0000-4000-8000-000000000099/preview',
        action: 'imports.upload_commit',
        expectedSuccessStatus: 404,
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/sources/00000000-0000-4000-8000-000000000099/mapping-profiles',
        action: 'data.view',
        expectedSuccessStatus: 404,
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/sources/00000000-0000-4000-8000-000000000099/mapping-profiles/00000000-0000-4000-8000-000000000099',
        action: 'data.view',
        expectedSuccessStatus: 404,
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/imports/00000000-0000-4000-8000-000000000099/mapping',
        action: 'data.view',
        expectedSuccessStatus: 404,
      },
      {
        method: 'put',
        pathTemplate: '/api/v1/orgs/:orgId/imports/00000000-0000-4000-8000-000000000099/mapping',
        action: 'mappings.edit',
        expectedSuccessStatus: 428,
      },
      {
        method: 'post',
        pathTemplate: '/api/v1/orgs/:orgId/imports/00000000-0000-4000-8000-000000000099/mapping/check',
        action: 'mappings.edit',
        expectedSuccessStatus: 422,
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/imports/00000000-0000-4000-8000-000000000099/validation',
        action: 'data.view',
        expectedSuccessStatus: 404,
      },
      {
        method: 'post',
        pathTemplate: '/api/v1/orgs/:orgId/imports/00000000-0000-4000-8000-000000000099/validate',
        action: 'imports.upload_commit',
        expectedSuccessStatus: 404,
      },
      {
        method: 'post',
        pathTemplate: '/api/v1/orgs/:orgId/imports/00000000-0000-4000-8000-000000000099/commit',
        action: 'imports.upload_commit',
        expectedSuccessStatus: 428,
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/rule-sets',
        action: 'data.view',
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/rule-sets/active',
        action: 'data.view',
        expectedSuccessStatus: 404,
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/rule-sets/00000000-0000-4000-8000-000000000099',
        action: 'data.view',
        expectedSuccessStatus: 404,
      },
      {
        method: 'post',
        pathTemplate: '/api/v1/orgs/:orgId/rule-sets',
        action: 'rules.manage',
        expectedSuccessStatus: 201,
        body: () => {
          const { version: _v, ...config } = DEFAULT_RULE_SET;
          return { config };
        },
      },
      {
        method: 'post',
        pathTemplate: '/api/v1/orgs/:orgId/rule-sets/00000000-0000-4000-8000-000000000099/activate',
        action: 'rules.manage',
        expectedSuccessStatus: 404,
        body: () => ({}),
      },
      {
        method: 'post',
        pathTemplate: '/api/v1/orgs/:orgId/recon-runs',
        action: 'recon.run',
        expectedSuccessStatus: 404,
        body: () => ({ asOf: '2026-03-31' }),
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/recon-runs',
        action: 'data.view',
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/recon-runs/00000000-0000-4000-8000-000000000099',
        action: 'data.view',
        expectedSuccessStatus: 404,
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/recon-runs/00000000-0000-4000-8000-000000000099/groups',
        action: 'data.view',
        expectedSuccessStatus: 404,
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/exceptions',
        action: 'data.view',
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/exceptions/summary',
        action: 'data.view',
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/exceptions/00000000-0000-4000-8000-000000000099',
        action: 'data.view',
        expectedSuccessStatus: 404,
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/assignees',
        action: 'data.view',
      },
      {
        method: 'post',
        pathTemplate: '/api/v1/orgs/:orgId/exceptions/00000000-0000-4000-8000-000000000099/assign',
        action: 'exceptions.work',
        expectedSuccessStatus: 428,
        body: () => ({ assigneeId: null }),
      },
      {
        method: 'post',
        pathTemplate: '/api/v1/orgs/:orgId/exceptions/00000000-0000-4000-8000-000000000099/start',
        action: 'exceptions.work',
        expectedSuccessStatus: 428,
        body: () => ({}),
      },
      {
        method: 'post',
        pathTemplate: '/api/v1/orgs/:orgId/exceptions/00000000-0000-4000-8000-000000000099/notes',
        action: 'exceptions.work',
        expectedSuccessStatus: 428,
        body: () => ({ note: 'rbac check' }),
      },
      {
        method: 'post',
        pathTemplate: '/api/v1/orgs/:orgId/exceptions/00000000-0000-4000-8000-000000000099/propose',
        action: 'exceptions.work',
        expectedSuccessStatus: 428,
        body: () => ({ action: 'resolve', reasonCode: 'other' }),
      },
      {
        method: 'post',
        pathTemplate: '/api/v1/orgs/:orgId/exceptions/00000000-0000-4000-8000-000000000099/approve',
        action: 'exceptions.decide',
        expectedSuccessStatus: 428,
        body: () => ({}),
      },
      {
        method: 'post',
        pathTemplate: '/api/v1/orgs/:orgId/exceptions/00000000-0000-4000-8000-000000000099/reject',
        action: 'exceptions.decide',
        expectedSuccessStatus: 428,
        body: () => ({ reason: 'rbac check' }),
      },
      {
        method: 'post',
        pathTemplate: '/api/v1/orgs/:orgId/exceptions/00000000-0000-4000-8000-000000000099/reopen',
        action: 'exceptions.work',
        expectedSuccessStatus: 428,
        body: () => ({ reason: 'rbac check' }),
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/exceptions/00000000-0000-4000-8000-000000000099/ai/messages',
        action: 'ai.use',
        expectedSuccessStatus: 404,
      },
      {
        method: 'post',
        pathTemplate: '/api/v1/orgs/:orgId/exceptions/00000000-0000-4000-8000-000000000099/ai/messages',
        action: 'ai.use',
        expectedSuccessStatus: 404,
        body: () => ({ question: 'rbac check' }),
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/dashboard/summary',
        action: 'data.view',
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/dashboard/trends',
        action: 'data.view',
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/transactions',
        action: 'data.view',
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/transactions/00000000-0000-4000-8000-000000000099',
        action: 'data.view',
        expectedSuccessStatus: 404,
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/exports',
        action: 'exports.create',
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/exports/00000000-0000-4000-8000-000000000099',
        action: 'exports.create',
        expectedSuccessStatus: 404,
      },
      {
        method: 'get',
        pathTemplate: '/api/v1/orgs/:orgId/exports/00000000-0000-4000-8000-000000000099/download',
        action: 'exports.create',
        expectedSuccessStatus: 404,
      },
      {
        method: 'post',
        pathTemplate: '/api/v1/orgs/:orgId/exports',
        action: 'exports.create',
        expectedSuccessStatus: 503,
        body: () => ({ kind: 'exceptions', params: {} }),
      },
    ];

    const coveredMap = new Map(
      endpoints.map((e) => [
        `${e.method.toUpperCase()} ${normalizeRoutePath(e.pathTemplate.replace(/00000000-0000-4000-8000-000000000099/g, ':param'))}`,
        e.action,
      ]),
    );
    for (const policy of ROUTE_POLICY) {
      if (policy.category !== 'org_scoped') continue;
      const key = `${policy.method} ${normalizeRoutePath(policy.path)}`;
      expect(coveredMap.get(key), `RBAC matrix missing or mismatched for ${key}`).toBe(
        policy.permission,
      );
    }

    for (const endpoint of endpoints) {
      const acmePath = endpoint.pathTemplate.replace(':orgId', acmeId);

      for (const role of ROLES) {
        const session = acmeSessions[role];
        let req = request(app)[endpoint.method](acmePath).set('Cookie', session.cookie);
        if (endpoint.method === 'post' || endpoint.method === 'put') {
          req = req.set('Origin', WEB_ORIGIN).set('X-CSRF-Token', session.csrfToken);
          if (endpoint.body) {
            req = req.send(endpoint.body(role));
          }
        }
        const res = await req;
        if (can(role, endpoint.action)) {
          expect(res.status, `Expected ${role} to pass ${endpoint.action}`).toBe(
            endpoint.expectedSuccessStatus ?? 200,
          );
        } else {
          expect(res.status, `Expected ${role} to be forbidden on ${endpoint.action}`).toBe(403);
          expect(res.body.code).toBe('forbidden');
        }
      }

      let nonMemberReq = request(app)
        [endpoint.method](acmePath)
        .set('Cookie', nonMemberSession.cookie);
      if (endpoint.method === 'post' || endpoint.method === 'put') {
        nonMemberReq = nonMemberReq
          .set('Origin', WEB_ORIGIN)
          .set('X-CSRF-Token', nonMemberSession.csrfToken);
        if (endpoint.body) {
          nonMemberReq = nonMemberReq.send(endpoint.body('admin'));
        }
      }
      const nonMemberRes = await nonMemberReq;
      expect(nonMemberRes.status).toBe(404);
      expect(nonMemberRes.body.code).toBe('not_found');
    }
  });

  it('i) supports sign-in and /me for all 4 Acme roles and Northwind admin', async () => {
    const { app } = makeApp();
    const logins = [
      'admin@acme.test',
      'analyst@acme.test',
      'reviewer@acme.test',
      'auditor@acme.test',
      'admin@northwind.test',
    ];

    for (const email of logins) {
      const session = await loginAs(app, email);
      const me = await request(app).get('/api/v1/me').set('Cookie', session.cookie);
      expect(me.status).toBe(200);
      expect(me.body.user.email).toBe(email);
      expect(me.body.memberships.length).toBeGreaterThanOrEqual(1);
    }
  });

  it('j) redacts cookies, passwords, and CSRF tokens from logs', async () => {
    const { app, logChunks } = makeApp();
    const s = await loginAs(app, 'analyst@acme.test');

    await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', s.cookie)
      .set('Origin', WEB_ORIGIN)
      .set('X-CSRF-Token', s.csrfToken);

    const allLogs = logChunks.join('');
    expect(allLogs.length).toBeGreaterThan(0);
    expect(allLogs).not.toContain(TEST_PASSWORD);
    expect(allLogs).not.toContain(s.sid);
    expect(allLogs).not.toContain(s.csrfToken);
  });

  it('k) audit-events returns actorEmail and actorDisplayName when actor_id is present and null for system events', async () => {
    const client = await ownerPool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.org_id', $1, true)", [acmeId]);
      await client.query(
        `INSERT INTO audit_events (org_id, actor_id, action, entity_type, entity_id, request_id)
         VALUES ($1, $2::uuid, 'membership.granted', 'membership', $3, 'req-actor-test')`,
        [acmeId, userIds['admin@acme.test'], userIds['admin@acme.test']],
      );
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    const { app } = makeApp();
    const auditorSession = await loginAs(app, 'auditor@acme.test');

    const res = await request(app)
      .get(`/api/v1/orgs/${acmeId}/audit-events`)
      .set('Cookie', auditorSession.cookie);

    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(2);

    const actorEvent = res.body.items.find(
      (item: { action: string }) => item.action === 'membership.granted',
    );
    expect(actorEvent).toMatchObject({
      actorId: userIds['admin@acme.test'],
      actorEmail: 'admin@acme.test',
      actorDisplayName: 'admin',
      action: 'membership.granted',
    });

    const systemEvent = res.body.items.find(
      (item: { action: string }) => item.action === 'acme.seeded',
    );
    expect(systemEvent).toMatchObject({
      actorId: null,
      actorEmail: null,
      actorDisplayName: null,
      action: 'acme.seeded',
    });
  });
});

