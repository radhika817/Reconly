import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ENGINE_VERSION } from '@reconly/engine';
import { DEFAULT_RULE_SET } from '@reconly/shared';
import type { Express } from 'express';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import * as passwordService from '../modules/auth/password.service.js';
import { createQueueClient } from '../modules/jobs/jobs.queue.js';
import { getTestDbConfig } from '../test/test-db.js';

const WEB_ORIGIN = 'http://localhost:5173';
const TEST_PASSWORD = 'TestPassword123!';
const IDENTICAL_TS = '2026-03-15T10:20:30.456789Z';
const ROW_COUNT = 125;

async function loginAs(app: Express, email: string) {
  const res = await request(app)
    .post('/api/v1/auth/login')
    .set('Origin', WEB_ORIGIN)
    .send({ email, password: TEST_PASSWORD });
  expect(res.status).toBe(200);
  return {
    cookie: res.headers['set-cookie'] as unknown as string[],
    userId: res.body.user.id as string,
  };
}

async function fetchAllPages<T extends { id: string }>(
  app: Express,
  cookie: string[],
  baseUrl: string,
): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | null = null;
  do {
    const url: string = cursor
      ? `${baseUrl}?limit=50&cursor=${encodeURIComponent(cursor)}`
      : `${baseUrl}?limit=50`;
    const res = await request(app).get(url).set('Cookie', cookie);
    expect(res.status).toBe(200);
    all.push(...(res.body.items as T[]));
    cursor = (res.body.nextCursor as string | null) ?? null;
  } while (cursor !== null);
  return all;
}

describe('Microsecond cursor pagination across all timestamp-ordered endpoints', () => {
  let ownerPool: Pool;
  let appPool: Pool;
  let boss: ReturnType<typeof createQueueClient>;
  let acmeId: string;
  let passwordHash: string;
  let storageDir: string;
  let auditorId: string;

  beforeAll(async () => {
    const cfg = getTestDbConfig();
    ownerPool = new Pool({ connectionString: cfg.ownerTestUrl });
    appPool = new Pool({ connectionString: cfg.appTestUrl });
    boss = createQueueClient(cfg.appTestUrl);
    await boss.start();
    passwordHash = await passwordService.hashPassword(TEST_PASSWORD);
  });

  beforeEach(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'reconly-cursor-test-'));
    await ownerPool.query(
      'TRUNCATE ai_tool_calls, ai_messages, ai_sessions, exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
    );
    acmeId = '10000000-0000-4000-8000-000000000001';
    await ownerPool.query(
      `INSERT INTO organizations (id, name, default_currency, timezone)
       VALUES ($1, 'Acme Payments Pvt Ltd', 'INR', 'Asia/Kolkata')`,
      [acmeId],
    );
    const uRes = await ownerPool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, display_name)
       VALUES ('auditor@acme.test', $1, 'Acme Auditor') RETURNING id`,
      [passwordHash],
    );
    auditorId = uRes.rows[0]!.id;
    await ownerPool.query(
      `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'auditor')`,
      [acmeId, auditorId],
    );
  });

  afterAll(async () => {
    await boss.stop({ graceful: false }).catch(() => undefined);
    await appPool.end();
    await ownerPool.end();
  });

  function buildApp() {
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

  it('pages 125 identical-timestamp rows without skips on audit-events, imports, jobs, and recon-runs', async () => {
    const app = buildApp();
    const auditor = await loginAs(app, 'auditor@acme.test');

    // 1. audit_events (125 rows with IDENTICAL_TS)
    await ownerPool.query(
      `INSERT INTO audit_events (org_id, actor_id, action, entity_type, entity_id, request_id, created_at)
       SELECT $1, $2, 'cursor.test', 'test', gen_random_uuid()::text, 'req-' || g, $3::timestamptz
       FROM generate_series(1, $4) AS g`,
      [acmeId, auditorId, IDENTICAL_TS, ROW_COUNT],
    );
    const auditItems = await fetchAllPages<{ id: string }>(
      app,
      auditor.cookie,
      `/api/v1/orgs/${acmeId}/audit-events`,
    );
    expect(auditItems.length).toBe(ROW_COUNT);
    expect(new Set(auditItems.map((i) => i.id)).size).toBe(ROW_COUNT);
    for (let i = 1; i < auditItems.length; i++) {
      expect(auditItems[i - 1]!.id > auditItems[i]!.id).toBe(true);
    }

    // 2. import_batches (125 rows with IDENTICAL_TS)
    const srcRes = await ownerPool.query<{ id: string }>(
      `INSERT INTO data_sources (org_id, kind, name, created_by)
       VALUES ($1, 'gateway', 'Cursor GW', $2) RETURNING id`,
      [acmeId, auditorId],
    );
    const sourceId = srcRes.rows[0]!.id;
    await ownerPool.query(
      `INSERT INTO import_batches (
         org_id, source_id, file_sha256, storage_key, original_filename,
         size_bytes, status, uploaded_by, created_at, updated_at
       )
       SELECT
         $1, $2, encode(sha256(('f-' || g)::bytea), 'hex'), 'k-' || g, 'f-' || g || '.csv',
         10, 'uploaded', $3, $4::timestamptz, $4::timestamptz
       FROM generate_series(1, $5) AS g`,
      [acmeId, sourceId, auditorId, IDENTICAL_TS, ROW_COUNT],
    );
    const importItems = await fetchAllPages<{ id: string }>(
      app,
      auditor.cookie,
      `/api/v1/orgs/${acmeId}/imports`,
    );
    expect(importItems.length).toBe(ROW_COUNT);
    expect(new Set(importItems.map((i) => i.id)).size).toBe(ROW_COUNT);
    for (let i = 1; i < importItems.length; i++) {
      expect(importItems[i - 1]!.id > importItems[i]!.id).toBe(true);
    }

    // 3. jobs (125 rows with IDENTICAL_TS)
    await ownerPool.query(
      `INSERT INTO jobs (org_id, type, status, request_id, created_by, created_at)
       SELECT $1, 'system.echo', 'succeeded', 'req-' || g, $2, $3::timestamptz
       FROM generate_series(1, $4) AS g`,
      [acmeId, auditorId, IDENTICAL_TS, ROW_COUNT],
    );
    const jobItems = await fetchAllPages<{ id: string }>(
      app,
      auditor.cookie,
      `/api/v1/orgs/${acmeId}/jobs`,
    );
    expect(jobItems.length).toBe(ROW_COUNT);
    expect(new Set(jobItems.map((i) => i.id)).size).toBe(ROW_COUNT);
    for (let i = 1; i < jobItems.length; i++) {
      expect(jobItems[i - 1]!.id > jobItems[i]!.id).toBe(true);
    }

    // 4. recon_runs (125 rows with IDENTICAL_TS)
    const rsRes = await ownerPool.query<{ id: string }>(
      `INSERT INTO rule_sets (org_id, version, config, config_hash, note, created_by)
       VALUES ($1, 1, $2::jsonb, $3, 'Cursor v1', $4) RETURNING id`,
      [acmeId, JSON.stringify(DEFAULT_RULE_SET), '0'.repeat(64), auditorId],
    );
    await ownerPool.query(
      `INSERT INTO recon_runs (
         org_id, rule_set_id, engine_version, scope, as_of, status, created_by, created_at
       )
       SELECT
         $1, $2, $3, '{"dateFrom":null,"dateTo":null,"gatewaySourceIds":null,"bankSourceIds":null}'::jsonb,
         '2026-03-31', 'queued', $4, $5::timestamptz
       FROM generate_series(1, $6) AS g`,
      [acmeId, rsRes.rows[0]!.id, ENGINE_VERSION, auditorId, IDENTICAL_TS, ROW_COUNT],
    );
    const runItems = await fetchAllPages<{ id: string }>(
      app,
      auditor.cookie,
      `/api/v1/orgs/${acmeId}/recon-runs`,
    );
    expect(runItems.length).toBe(ROW_COUNT);
    expect(new Set(runItems.map((i) => i.id)).size).toBe(ROW_COUNT);
    for (let i = 1; i < runItems.length; i++) {
      expect(runItems[i - 1]!.id > runItems[i]!.id).toBe(true);
    }

    await rm(storageDir, { recursive: true, force: true });
  });
});

