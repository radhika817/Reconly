import { randomUUID } from 'node:crypto';
import { DEFAULT_RULE_SET, hashRuleSet } from '@reconly/shared';
import type { Express } from 'express';
import { Pool } from 'pg';
import pino from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../http/app.js';
import { getTestDbConfig } from '../../test/test-db.js';
import * as passwordService from '../auth/password.service.js';

const WEB_ORIGIN = 'http://localhost:5173';
const TEST_PASSWORD = 'TestPassword123!';

function makeBaseConfig() {
  const { version: _v, ...rest } = DEFAULT_RULE_SET;
  return rest;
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

describe('Rule sets & activations (integration)', () => {
  let adminPool: Pool;
  let appPool: Pool;
  let app: Express;
  let acmeId: string;
  let northwindId: string;
  let acmeAdminId: string;

  beforeAll(async () => {
    const cfg = getTestDbConfig();
    adminPool = new Pool({ connectionString: cfg.ownerTestUrl });
    appPool = new Pool({ connectionString: cfg.appTestUrl });

    app = createApp({
      pool: appPool,
      checkDb: async () => true,
      logger: pino({ level: 'silent' }),
      disableIpRateLimit: true,
      env: {
        NODE_ENV: 'test',
        WEB_ORIGIN,
        SESSION_IDLE_MINUTES: 30,
        SESSION_ABSOLUTE_HOURS: 12,
        TRUST_PROXY: false,
      },
    });
  });

  afterAll(async () => {
    await appPool.end();
    await adminPool.end();
  });

  beforeEach(async () => {
    await adminPool.query(
      'TRUNCATE ai_tool_calls, ai_messages, ai_sessions, exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, audit_events, sessions, memberships, users, organizations RESTART IDENTITY CASCADE',
    );

    const pwHash = await passwordService.hashPassword(TEST_PASSWORD);
    const acmeRes = await adminPool.query<{ id: string }>(
      `INSERT INTO organizations (name, default_currency, timezone)
       VALUES ('Acme Payments Pvt Ltd', 'INR', 'Asia/Kolkata') RETURNING id`,
    );
    acmeId = acmeRes.rows[0]!.id;

    const nwRes = await adminPool.query<{ id: string }>(
      `INSERT INTO organizations (name, default_currency, timezone)
       VALUES ('Northwind Retail', 'INR', 'Asia/Kolkata') RETURNING id`,
    );
    northwindId = nwRes.rows[0]!.id;

    const acmeAdminRes = await adminPool.query<{ id: string }>(
      `INSERT INTO users (email, display_name, password_hash)
       VALUES ('admin@acme.test', 'Acme Admin', $1) RETURNING id`,
      [pwHash],
    );
    acmeAdminId = acmeAdminRes.rows[0]!.id;
    await adminPool.query(
      `INSERT INTO memberships (user_id, org_id, role) VALUES ($1, $2, 'admin')`,
      [acmeAdminId, acmeId],
    );

    const nwAdminRes = await adminPool.query<{ id: string }>(
      `INSERT INTO users (email, display_name, password_hash)
       VALUES ('admin@northwind.test', 'NW Admin', $1) RETURNING id`,
      [pwHash],
    );
    await adminPool.query(
      `INSERT INTO memberships (user_id, org_id, role) VALUES ($1, $2, 'admin')`,
      [nwAdminRes.rows[0]!.id, northwindId],
    );
  });

  it('enforces immutability, fail-closed RLS, and composite FK isolation', async () => {
    const admin = await loginAs(app, 'admin@acme.test');
    const createRes = await request(app)
      .post(`/api/v1/orgs/${acmeId}/rule-sets`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ config: makeBaseConfig(), note: 'Initial' });
    expect(createRes.status).toBe(201);
    const ruleSetId = createRes.body.ruleSet.id as string;

    // 1. reconly_app cannot UPDATE, DELETE, or TRUNCATE rule_sets or rule_set_activations
    const appClient = await appPool.connect();
    try {
      await appClient.query('BEGIN');
      await appClient.query("SELECT set_config('app.org_id', $1, true)", [acmeId]);
      await expect(
        appClient.query('UPDATE rule_sets SET note = $1 WHERE id = $2', ['tamper', ruleSetId]),
      ).rejects.toThrow();
      await expect(
        appClient.query('DELETE FROM rule_sets WHERE id = $1', [ruleSetId]),
      ).rejects.toThrow();
      await expect(appClient.query('TRUNCATE rule_sets')).rejects.toThrow();
      await expect(appClient.query('DELETE FROM rule_set_activations')).rejects.toThrow();
      await appClient.query('ROLLBACK');
    } finally {
      appClient.release();
    }

    // 2. RLS fails closed with no app.org_id
    const noCtx = await appPool.query('SELECT count(*)::int AS cnt FROM rule_sets');
    expect(noCtx.rows[0]!.cnt).toBe(0);

    // 3. Composite FK rejects activation pointing at another org's rule set
    await expect(
      adminPool.query(
        `INSERT INTO rule_set_activations (org_id, rule_set_id, activated_by)
         VALUES ($1, $2, $3)`,
        [northwindId, ruleSetId, acmeAdminId],
      ),
    ).rejects.toThrow();
  });

  it('handles version-independent hashing, deduplication, and 10-way concurrency without gaps', async () => {
    expect(hashRuleSet({ ...DEFAULT_RULE_SET, version: 1 })).toBe(
      hashRuleSet({ ...DEFAULT_RULE_SET, version: 99 }),
    );

    const admin = await loginAs(app, 'admin@acme.test');

    // Initial create -> 201 v1
    const r1 = await request(app)
      .post(`/api/v1/orgs/${acmeId}/rule-sets`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ config: makeBaseConfig() });
    expect(r1.status).toBe(201);
    expect(r1.body.duplicate).toBe(false);
    expect(r1.body.ruleSet.version).toBe(1);

    // Identical config -> 200 duplicate: true
    const dup = await request(app)
      .post(`/api/v1/orgs/${acmeId}/rule-sets`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ config: makeBaseConfig() });
    expect(dup.status).toBe(200);
    expect(dup.body.duplicate).toBe(true);
    expect(dup.body.ruleSet.id).toBe(r1.body.ruleSet.id);

    // 10 concurrent identical creates -> all succeed, only 1 row in DB
    const identicalReqs = Array.from({ length: 10 }, () =>
      request(app)
        .post(`/api/v1/orgs/${acmeId}/rule-sets`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', admin.cookie)
        .set('X-CSRF-Token', admin.csrfToken)
        .send({
          config: {
            ...makeBaseConfig(),
            amountDate: { windowDays: 5, sameDirection: true },
          },
        }),
    );
    const identicalResults = await Promise.all(identicalReqs);
    for (const r of identicalResults) {
      expect([200, 201]).toContain(r.status);
      expect(r.body.ruleSet.version).toBe(2);
    }

    // 10 concurrent distinct creates -> versions 3..12 with no gaps or duplicates
    const distinctReqs = Array.from({ length: 10 }, (_, idx) =>
      request(app)
        .post(`/api/v1/orgs/${acmeId}/rule-sets`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', admin.cookie)
        .set('X-CSRF-Token', admin.csrfToken)
        .send({
          config: {
            ...makeBaseConfig(),
            feeAware: { toleranceMinor: String(idx + 1), groupBySettlementId: true },
          },
        }),
    );
    const distinctResults = await Promise.all(distinctReqs);
    const versions = distinctResults.map((r) => {
      expect(r.status).toBe(201);
      return r.body.ruleSet.version as number;
    });
    expect(versions.sort((a, b) => a - b)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it('supports append-only activation, no-op re-activation, rollback to older version, and audit events', async () => {
    const admin = await loginAs(app, 'admin@acme.test');

    // No active rule set initially -> 404 no_active_rule_set
    const noActive = await request(app)
      .get(`/api/v1/orgs/${acmeId}/rule-sets/active`)
      .set('Cookie', admin.cookie);
    expect(noActive.status).toBe(404);
    expect(noActive.body.code).toBe('no_active_rule_set');

    const c1 = await request(app)
      .post(`/api/v1/orgs/${acmeId}/rule-sets`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ config: makeBaseConfig() });
    const c2 = await request(app)
      .post(`/api/v1/orgs/${acmeId}/rule-sets`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({
        config: {
          ...makeBaseConfig(),
          amountDate: { windowDays: 4, sameDirection: true },
        },
      });
    const id1 = c1.body.ruleSet.id as string;
    const id2 = c2.body.ruleSet.id as string;

    // Activate v1
    const a1 = await request(app)
      .post(`/api/v1/orgs/${acmeId}/rule-sets/${id1}/activate`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ reason: 'Go live v1' });
    expect(a1.status).toBe(200);
    expect(a1.body.isActive).toBe(true);

    // Re-activate v1 -> no-op (no new activation row or audit event)
    const countBefore = await adminPool.query<{ act: string; aud: string }>(
      `SELECT
        (SELECT COUNT(*)::text FROM rule_set_activations WHERE org_id = $1) AS act,
        (SELECT COUNT(*)::text FROM audit_events WHERE org_id = $1 AND action = 'rule_set.activated') AS aud`,
      [acmeId],
    );
    const a1Again = await request(app)
      .post(`/api/v1/orgs/${acmeId}/rule-sets/${id1}/activate`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ reason: 'Redundant' });
    expect(a1Again.status).toBe(200);
    const countAfter = await adminPool.query<{ act: string; aud: string }>(
      `SELECT
        (SELECT COUNT(*)::text FROM rule_set_activations WHERE org_id = $1) AS act,
        (SELECT COUNT(*)::text FROM audit_events WHERE org_id = $1 AND action = 'rule_set.activated') AS aud`,
      [acmeId],
    );
    expect(countAfter.rows[0]).toEqual(countBefore.rows[0]);

    // Activate v2 then switch back to v1
    await request(app)
      .post(`/api/v1/orgs/${acmeId}/rule-sets/${id2}/activate`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ reason: 'Try v2' });

    await request(app)
      .post(`/api/v1/orgs/${acmeId}/rule-sets/${id1}/activate`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', admin.cookie)
      .set('X-CSRF-Token', admin.csrfToken)
      .send({ reason: 'Rollback to v1' });

    const activeRes = await request(app)
      .get(`/api/v1/orgs/${acmeId}/rule-sets/active`)
      .set('Cookie', admin.cookie);
    expect(activeRes.status).toBe(200);
    expect(activeRes.body.id).toBe(id1);
    expect(activeRes.body.version).toBe(1);

    const history = await adminPool.query<{ cnt: string }>(
      'SELECT COUNT(*)::text AS cnt FROM rule_set_activations WHERE org_id = $1',
      [acmeId],
    );
    expect(history.rows[0]!.cnt).toBe('3');

    // Audit events check
    const audits = await adminPool.query<{ action: string }>(
      'SELECT action FROM audit_events WHERE org_id = $1 ORDER BY created_at ASC',
      [acmeId],
    );
    expect(audits.rows.map((r) => r.action)).toEqual([
      'rule_set.created',
      'rule_set.created',
      'rule_set.activated',
      'rule_set.activated',
      'rule_set.activated',
    ]);
  });

  it('rejects invalid rule sets (422) and enforces tenant isolation (404)', async () => {
    const acmeAdmin = await loginAs(app, 'admin@acme.test');
    const nwAdmin = await loginAs(app, 'admin@northwind.test');

    // 1. delay.expectedDays > delay.maxDays
    const badDelay = await request(app)
      .post(`/api/v1/orgs/${acmeId}/rule-sets`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', acmeAdmin.cookie)
      .set('X-CSRF-Token', acmeAdmin.csrfToken)
      .send({
        config: {
          ...makeBaseConfig(),
          delay: { expectedDays: 8, maxDays: 7 },
        },
      });
    expect(badDelay.status).toBe(422);
    expect(badDelay.body.code).toBe('validation_failed');
    expect(badDelay.body.errors.some((e: { field: string }) => e.field.includes('delay'))).toBe(
      true,
    );

    // 2. negative/non-numeric toleranceMinor
    const badTol = await request(app)
      .post(`/api/v1/orgs/${acmeId}/rule-sets`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', acmeAdmin.cookie)
      .set('X-CSRF-Token', acmeAdmin.csrfToken)
      .send({
        config: {
          ...makeBaseConfig(),
          feeAware: { toleranceMinor: '-5', groupBySettlementId: true },
        },
      });
    expect(badTol.status).toBe(422);

    // 3. missing section
    const { approval: _missing, ...incomplete } = makeBaseConfig();
    const missingRes = await request(app)
      .post(`/api/v1/orgs/${acmeId}/rule-sets`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', acmeAdmin.cookie)
      .set('X-CSRF-Token', acmeAdmin.csrfToken)
      .send({ config: incomplete });
    expect(missingRes.status).toBe(422);

    // 4. unknown extra key
    const extraKeyRes = await request(app)
      .post(`/api/v1/orgs/${acmeId}/rule-sets`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', acmeAdmin.cookie)
      .set('X-CSRF-Token', acmeAdmin.csrfToken)
      .send({
        config: {
          ...makeBaseConfig(),
          unexpectedField: true,
        },
      });
    expect(extraKeyRes.status).toBe(422);

    // 5. Tenant isolation: Acme admin cannot access Northwind rule sets
    const nwCreate = await request(app)
      .post(`/api/v1/orgs/${northwindId}/rule-sets`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', nwAdmin.cookie)
      .set('X-CSRF-Token', nwAdmin.csrfToken)
      .send({ config: makeBaseConfig() });
    expect(nwCreate.status).toBe(201);
    const nwRuleSetId = nwCreate.body.ruleSet.id as string;

    const crossGet = await request(app)
      .get(`/api/v1/orgs/${northwindId}/rule-sets/${nwRuleSetId}`)
      .set('Cookie', acmeAdmin.cookie);
    expect(crossGet.status).toBe(404);

    const crossPost = await request(app)
      .post(`/api/v1/orgs/${northwindId}/rule-sets`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', acmeAdmin.cookie)
      .set('X-CSRF-Token', acmeAdmin.csrfToken)
      .send({ config: makeBaseConfig() });
    expect(crossPost.status).toBe(404);

    const crossAct = await request(app)
      .post(`/api/v1/orgs/${northwindId}/rule-sets/${nwRuleSetId}/activate`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', acmeAdmin.cookie)
      .set('X-CSRF-Token', acmeAdmin.csrfToken)
      .send({});
    expect(crossAct.status).toBe(404);

    // 6. Idempotency-Key replay
    const idemKey = `rs-${randomUUID()}`;
    const firstIdem = await request(app)
      .post(`/api/v1/orgs/${acmeId}/rule-sets`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', acmeAdmin.cookie)
      .set('X-CSRF-Token', acmeAdmin.csrfToken)
      .set('Idempotency-Key', idemKey)
      .send({ config: makeBaseConfig() });
    expect(firstIdem.status).toBe(201);

    const replayIdem = await request(app)
      .post(`/api/v1/orgs/${acmeId}/rule-sets`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', acmeAdmin.cookie)
      .set('X-CSRF-Token', acmeAdmin.csrfToken)
      .set('Idempotency-Key', idemKey)
      .send({ config: makeBaseConfig() });
    expect(replayIdem.status).toBe(201);
    expect(replayIdem.headers['idempotent-replayed']).toBe('true');
    expect(replayIdem.body.ruleSet.id).toBe(firstIdem.body.ruleSet.id);
  });
});
