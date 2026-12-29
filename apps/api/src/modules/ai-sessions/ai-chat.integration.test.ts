import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { DEFAULT_RULE_SET, aiInvestigateResponseSchema } from '@reconly/shared';
import type { Express } from 'express';
import { Pool } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../http/app.js';
import { getTestDbConfig } from '../../test/test-db.js';
import { verifyAiToken } from '../ai-tools/token.js';
import { hashPassword } from '../auth/password.service.js';

const AI_SECRET = 'chat-integration-test-ai-secret-32-chars';

describe('Phase 6 Step 6c: AI chat endpoint, SSE stream, budgets, and defense-in-depth (reconly_test)', () => {
  let ownerPool: Pool;
  let appPool: Pool;
  let app: Express;
  let apiServer: http.Server;
  let apiBaseUrl: string;
  let mockServer: http.Server;
  let mockBaseUrl: string;

  let mockBehavior: 'happy' | 'slow_happy' | 'bad_citation' | 'error_500' | 'timeout' = 'happy';
  let mockCallCount = 0;
  let lastReceivedTokenClaims: { orgId: string; exceptionId: string } | null = null;

  const orgAId = '10000000-0000-4000-8000-000000000001';
  const orgBId = '10000000-0000-4000-8000-000000000002';
  const analyst1Id = '20000000-0000-4000-8000-000000000001';
  const analyst2Id = '20000000-0000-4000-8000-000000000002';
  const auditorId = '20000000-0000-4000-8000-000000000003';
  const adminBId = '20000000-0000-4000-8000-000000000004';
  const excAId = 'a0000000-0000-4000-8000-000000000001';
  const excBId = 'a0000000-0000-4000-8000-000000000099';

  function buildMockServer(): Promise<http.Server> {
    const srv = http.createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/v1/investigate') {
        res.statusCode = 404;
        res.end();
        return;
      }
      mockCallCount += 1;
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        exception_id: string;
        org_id: string;
        message_id: string;
        token: string;
        question: string;
      };

      const verified = verifyAiToken(body.token, AI_SECRET);
      if (verified.ok) {
        lastReceivedTokenClaims = {
          orgId: verified.claims.orgId,
          exceptionId: verified.claims.exceptionId,
        };
      }

      if (mockBehavior === 'error_500') {
        res.statusCode = 500;
        res.end(JSON.stringify({ code: 'internal_error' }));
        return;
      }

      if (mockBehavior === 'timeout') {
        await new Promise((r) => setTimeout(r, 4500));
        res.statusCode = 200;
        res.end('{}');
        return;
      }

      if (mockBehavior === 'slow_happy') {
        await new Promise((r) => setTimeout(r, 2200));
      }

      // Call the real API /ai-tools endpoint with the received scoped token
      const toolRes = await fetch(
        `${apiBaseUrl}/api/v1/orgs/${body.org_id}/ai-tools/exceptions/${body.exception_id}`,
        { headers: { Authorization: `Bearer ${body.token}` } },
      );
      const toolEnv = (await toolRes.json()) as { toolCallId: string };

      const citedId =
        mockBehavior === 'bad_citation'
          ? '99999999-9999-4999-8999-999999999999'
          : toolEnv.toolCallId;

      const payload = aiInvestigateResponseSchema.parse({
        status: 'ok',
        answer: {
          summary: 'Exception is MISSING_IN_BANK.',
          findings: [
            {
              claim: 'Outcome is MISSING_IN_BANK.',
              evidence: [{ tool_call_id: citedId, field: 'data.outcome' }],
            },
          ],
          possible_causes: [
            {
              cause: 'Settlement delayed.',
              likelihood: 'high',
              supporting_findings: [0],
            },
          ],
          next_steps: ['Check bank statement.'],
          draft_note: 'Missing in bank.',
          limitations: [],
        },
        resolved_citations: [
          {
            finding_index: 0,
            tool_call_id: citedId,
            field: 'data.outcome',
            value: 'MISSING_IN_BANK',
          },
        ],
        tool_calls: [
          {
            tool: 'get_exception_details',
            status: 'ok',
            toolCallId: toolEnv.toolCallId,
            truncated: false,
          },
        ],
        usage: { input_tokens: 120, output_tokens: 80 },
        model: 'demo-scripted',
        prompt_version: 'v1',
        latency_ms: 42,
      });

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(payload));
    });

    return new Promise((resolve) => {
      srv.listen(0, '127.0.0.1', () => resolve(srv));
    });
  }

  beforeAll(async () => {
    const cfg = getTestDbConfig();
    ownerPool = new Pool({ connectionString: cfg.ownerTestUrl });
    appPool = new Pool({ connectionString: cfg.appTestUrl });

    mockServer = await buildMockServer();
    const mockAddr = mockServer.address() as AddressInfo;
    mockBaseUrl = `http://127.0.0.1:${mockAddr.port}`;

    app = createApp({
      checkDb: async () => true,
      pool: appPool,
      env: {
        NODE_ENV: 'test',
        WEB_ORIGIN: 'http://localhost:5173',
        SESSION_IDLE_MINUTES: 30,
        SESSION_ABSOLUTE_HOURS: 12,
        TRUST_PROXY: false,
        AI_TOKEN_SECRET: AI_SECRET,
        AI_TOKEN_TTL_SECONDS: 300,
        AI_MAX_TOOL_CALLS_PER_MESSAGE: 8,
        AI_SERVICE_URL: mockBaseUrl,
        AI_SERVICE_TIMEOUT_SECONDS: 4,
        AI_RATE_LIMIT_PER_USER_PER_MINUTE: 3,
        AI_DAILY_TOKEN_BUDGET_PER_ORG: 1000,
        AI_MAX_PENDING_PER_USER: 1,
      },
      disableIpRateLimit: true,
    });

    apiServer = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const apiAddr = apiServer.address() as AddressInfo;
    apiBaseUrl = `http://127.0.0.1:${apiAddr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => apiServer.close(() => r()));
    await new Promise<void>((r) => mockServer.close(() => r()));
    await appPool.end();
    await ownerPool.end();
  });

  beforeEach(async () => {
    mockBehavior = 'happy';
    mockCallCount = 0;
    lastReceivedTokenClaims = null;
    await ownerPool.query(
      'TRUNCATE ai_tool_calls, ai_messages, ai_sessions, exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
    );

    const pwHash = await hashPassword('TestPass123!');
    const gwSrc = '30000000-0000-4000-8000-000000000001';
    const gwSrcB = '30000000-0000-4000-8000-000000000002';
    const batchA = '40000000-0000-4000-8000-000000000001';
    const batchB = '40000000-0000-4000-8000-000000000002';
    const rsA = '50000000-0000-4000-8000-000000000001';
    const rsB = '50000000-0000-4000-8000-000000000002';
    const runA = '60000000-0000-4000-8000-000000000001';
    const runB = '60000000-0000-4000-8000-000000000002';
    const rawA = '70000000-0000-4000-8000-000000000001';
    const rawB = '70000000-0000-4000-8000-000000000002';
    const txA = '80000000-0000-4000-8000-000000000001';
    const txB = '80000000-0000-4000-8000-000000000002';
    const grpA = '90000000-0000-4000-8000-000000000001';
    const grpB = '90000000-0000-4000-8000-000000000002';

    await ownerPool.query(
      `INSERT INTO organizations (id, name, default_currency, timezone)
       VALUES ($1, 'Org A', 'INR', 'Asia/Kolkata'), ($2, 'Org B', 'INR', 'Asia/Kolkata')`,
      [orgAId, orgBId],
    );
    await ownerPool.query(
      `INSERT INTO users (id, email, display_name, password_hash, is_active)
       VALUES
         ($1, 'analyst1@test.local', 'Analyst 1', $5, true),
         ($2, 'analyst2@test.local', 'Analyst 2', $5, true),
         ($3, 'auditor@test.local', 'Auditor', $5, true),
         ($4, 'adminb@test.local', 'Admin B', $5, true)`,
      [analyst1Id, analyst2Id, auditorId, adminBId, pwHash],
    );
    await ownerPool.query(
      `INSERT INTO memberships (org_id, user_id, role)
       VALUES ($1, $3, 'analyst'), ($1, $4, 'analyst'), ($1, $5, 'auditor'), ($2, $6, 'admin')`,
      [orgAId, orgBId, analyst1Id, analyst2Id, auditorId, adminBId],
    );
    await ownerPool.query(
      `INSERT INTO data_sources (id, org_id, kind, name, created_by)
       VALUES ($1, $3, 'gateway', 'GW A', $5), ($2, $4, 'gateway', 'GW B', $6)`,
      [gwSrc, gwSrcB, orgAId, orgBId, analyst1Id, adminBId],
    );
    await ownerPool.query(
      `INSERT INTO import_batches (id, org_id, source_id, original_filename, storage_key, file_sha256, size_bytes, status, uploaded_by)
       VALUES ($1, $3, $5, 'a.csv', 'k/a', repeat('a', 64), 10, 'committed', $7), ($2, $4, $6, 'b.csv', 'k/b', repeat('b', 64), 10, 'committed', $8)`,
      [batchA, batchB, orgAId, orgBId, gwSrc, gwSrcB, analyst1Id, adminBId],
    );
    await ownerPool.query(
      `INSERT INTO rule_sets (id, org_id, version, config, config_hash, created_by)
       VALUES ($1, $3, 1, $5::jsonb, repeat('1', 64), $6), ($2, $4, 1, $5::jsonb, repeat('2', 64), $7)`,
      [rsA, rsB, orgAId, orgBId, JSON.stringify(DEFAULT_RULE_SET), analyst1Id, adminBId],
    );
    const scope = { dateFrom: null, dateTo: null, gatewaySourceIds: null, bankSourceIds: null };
    const summary = {
      MATCHED: 0, FEE_OR_TAX_DIFFERENCE: 0, AMOUNT_MISMATCH: 0, AMBIGUOUS: 0,
      REQUIRES_REVIEW: 0, MISSING_IN_BANK: 1, MISSING_IN_GATEWAY: 0, PENDING_OR_DELAYED: 0, DUPLICATE: 0,
    };
    await ownerPool.query(
      `INSERT INTO recon_runs (id, org_id, rule_set_id, engine_version, scope, as_of, input_fingerprint, status, transaction_count, summary, created_by)
       VALUES ($1, $3, $5, '1.0.0', $7::jsonb, '2026-03-31', repeat('c', 64), 'succeeded', 1, $8::jsonb, $9),
              ($2, $4, $6, '1.0.0', $7::jsonb, '2026-03-31', repeat('d', 64), 'succeeded', 1, $8::jsonb, $10)`,
      [runA, runB, orgAId, orgBId, rsA, rsB, JSON.stringify(scope), JSON.stringify(summary), analyst1Id, adminBId],
    );
    await ownerPool.query(
      `INSERT INTO raw_records (id, org_id, source_id, batch_id, row_number, payload, row_hash)
       VALUES ($1, $3, $5, $7, 2, '{}'::jsonb, repeat('e', 64)), ($2, $4, $6, $8, 2, '{}'::jsonb, repeat('f', 64))`,
      [rawA, rawB, orgAId, orgBId, gwSrc, gwSrcB, batchA, batchB],
    );
    await ownerPool.query(
      `INSERT INTO transactions (id, org_id, source_id, batch_id, raw_record_id, kind, direction, reference, amount_minor, currency, occurred_at, occurred_at_precision, value_date)
       VALUES ($1, $3, $5, $7, $9, 'payment', 'credit', 'PAY-1', 10000, 'INR', '2026-03-20T10:00:00Z', 'datetime', '2026-03-20'),
              ($2, $4, $6, $8, $10, 'payment', 'credit', 'PAY-B', 20000, 'INR', '2026-03-20T10:00:00Z', 'datetime', '2026-03-20')`,
      [txA, txB, orgAId, orgBId, gwSrc, gwSrcB, batchA, batchB, rawA, rawB],
    );
    await ownerPool.query(
      `INSERT INTO match_groups (id, org_id, run_id, group_index, outcome, rule_id, stage, confidence_class, evidence, expected_minor, observed_minor, diff_minor, currency)
       VALUES ($1, $3, $5, 0, 'MISSING_IN_BANK', 'stage5.missing_in_bank', 5, 'high', '{}'::jsonb, 10000, 0, -10000, 'INR'),
              ($2, $4, $6, 0, 'MISSING_IN_BANK', 'stage5.missing_in_bank', 5, 'high', '{}'::jsonb, 20000, 0, -20000, 'INR')`,
      [grpA, grpB, orgAId, orgBId, runA, runB],
    );
    await ownerPool.query(
      `INSERT INTO match_group_members (group_id, org_id, transaction_id, role) VALUES ($1, $3, $5, 'gateway'), ($2, $4, $6, 'gateway')`,
      [grpA, grpB, orgAId, orgBId, txA, txB],
    );
    await ownerPool.query(
      `INSERT INTO exceptions (id, org_id, match_group_id, outcome, severity, status, opened_run_id, last_run_id, fingerprint, basis_minor)
       VALUES ($1, $3, $5, 'MISSING_IN_BANK', 'medium', 'open', $7, $7, repeat('1', 64), 10000),
              ($2, $4, $6, 'MISSING_IN_BANK', 'medium', 'open', $8, $8, repeat('2', 64), 20000)`,
      [excAId, excBId, orgAId, orgBId, grpA, grpB, runA, runB],
    );
  });

  async function loginAs(email: string) {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', 'http://localhost:5173')
      .send({ email, password: 'TestPass123!' });
    expect(res.status).toBe(200);
    return {
      cookie: res.headers['set-cookie']!,
      csrf: res.body.csrfToken as string,
    };
  }

  it('happy path stores structured answer, verifies citations, checks token claims, and hides question text from audit events', async () => {
    const auth = await loginAs('analyst1@test.local');
    const marker = 'UNIQUE_QUESTION_MARKER_7744';

    const res = await request(app)
      .post(`/api/v1/orgs/${orgAId}/exceptions/${excAId}/ai/messages`)
      .set('Cookie', auth.cookie)
      .set('Origin', 'http://localhost:5173')
      .set('X-CSRF-Token', auth.csrf)
      .set('Idempotency-Key', 'key-happy-1')
      .send({ question: `Why failed? ${marker}` });

    expect(res.status).toBe(200);
    expect(res.body.assistantMessage.status).toBe('complete');
    expect(res.body.assistantMessage.model).toBe('demo-scripted');
    expect(res.body.assistantMessage.inputTokens).toBe(120);
    expect(res.body.assistantMessage.outputTokens).toBe(80);
    expect(lastReceivedTokenClaims).toEqual({ orgId: orgAId, exceptionId: excAId });

    // Idempotency replay does not call AI service again
    const replay = await request(app)
      .post(`/api/v1/orgs/${orgAId}/exceptions/${excAId}/ai/messages`)
      .set('Cookie', auth.cookie)
      .set('Origin', 'http://localhost:5173')
      .set('X-CSRF-Token', auth.csrf)
      .set('Idempotency-Key', 'key-happy-1')
      .send({ question: `Why failed? ${marker}` });
    expect(replay.status).toBe(200);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(mockCallCount).toBe(1);

    // Question text appears nowhere in audit_events
    const auditRes = await ownerPool.query(`SELECT after FROM audit_events WHERE org_id = $1`, [orgAId]);
    expect(JSON.stringify(auditRes.rows)).not.toContain(marker);

    // History is per-user: analyst2 sees empty list
    const auth2 = await loginAs('analyst2@test.local');
    const hist2 = await request(app)
      .get(`/api/v1/orgs/${orgAId}/exceptions/${excAId}/ai/messages`)
      .set('Cookie', auth2.cookie);
    expect(hist2.status).toBe(200);
    expect(hist2.body.items).toEqual([]);

    // Auditor gets 403; non-member / cross-org gets 404
    const aud = await loginAs('auditor@test.local');
    const audRes = await request(app)
      .get(`/api/v1/orgs/${orgAId}/exceptions/${excAId}/ai/messages`)
      .set('Cookie', aud.cookie);
    expect(audRes.status).toBe(403);

    const cross = await request(app)
      .get(`/api/v1/orgs/${orgAId}/exceptions/${excBId}/ai/messages`)
      .set('Cookie', auth.cookie);
    expect(cross.status).toBe(404);
  });

  it('rejects unlogged cited tool_call_id as failed ai_response_invalid and returns insufficient_evidence', async () => {
    mockBehavior = 'bad_citation';
    const auth = await loginAs('analyst1@test.local');

    const res = await request(app)
      .post(`/api/v1/orgs/${orgAId}/exceptions/${excAId}/ai/messages`)
      .set('Cookie', auth.cookie)
      .set('Origin', 'http://localhost:5173')
      .set('X-CSRF-Token', auth.csrf)
      .send({ question: 'Check this' });

    expect(res.status).toBe(200);
    expect(res.body.assistantMessage.status).toBe('failed');
    expect(res.body.assistantMessage.failureCode).toBe('ai_response_invalid');
    expect(res.body.assistantMessage.structured.status).toBe('insufficient_evidence');
  });

  it('handles AI service 500 and timeout with 503 ai_unavailable, keeping rest of API working', async () => {
    const auth = await loginAs('analyst1@test.local');

    mockBehavior = 'error_500';
    const errRes = await request(app)
      .post(`/api/v1/orgs/${orgAId}/exceptions/${excAId}/ai/messages`)
      .set('Cookie', auth.cookie)
      .set('Origin', 'http://localhost:5173')
      .set('X-CSRF-Token', auth.csrf)
      .send({ question: 'q1' });
    expect(errRes.status).toBe(503);
    expect(errRes.body.code).toBe('ai_unavailable');

    mockBehavior = 'timeout';
    const timeoutRes = await request(app)
      .post(`/api/v1/orgs/${orgAId}/exceptions/${excAId}/ai/messages`)
      .set('Cookie', auth.cookie)
      .set('Origin', 'http://localhost:5173')
      .set('X-CSRF-Token', auth.csrf)
      .send({ question: 'q2' });
    expect(timeoutRes.status).toBe(503);
    expect(timeoutRes.body.code).toBe('ai_unavailable');

    // Rest of API still works
    const excRes = await request(app)
      .get(`/api/v1/orgs/${orgAId}/exceptions/${excAId}`)
      .set('Cookie', auth.cookie);
    expect(excRes.status).toBe(200);
  });

  it('enforces pending limit, stale pending recovery, per-minute rate limit, and daily org token budget', async () => {
    const auth = await loginAs('analyst1@test.local');

    // Create a session + fresh pending message -> blocks new request with 429 ai_rate_limited
    const sess = await ownerPool.query<{ id: string }>(
      `INSERT INTO ai_sessions (org_id, exception_id, user_id) VALUES ($1, $2, $3) RETURNING id`,
      [orgAId, excAId, analyst1Id],
    );
    const pendingMsg = await ownerPool.query<{ id: string }>(
      `INSERT INTO ai_messages (org_id, session_id, role, status) VALUES ($1, $2, 'assistant', 'pending') RETURNING id`,
      [orgAId, sess.rows[0]!.id],
    );

    const blocked = await request(app)
      .post(`/api/v1/orgs/${orgAId}/exceptions/${excAId}/ai/messages`)
      .set('Cookie', auth.cookie)
      .set('Origin', 'http://localhost:5173')
      .set('X-CSRF-Token', auth.csrf)
      .send({ question: 'while pending' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('ai_rate_limited');

    // Make that pending message stale (> timeout 1s + 30s) -> recovered automatically and succeeds
    await ownerPool.query(
      `UPDATE ai_messages SET created_at = now() - interval '60 seconds' WHERE id = $1`,
      [pendingMsg.rows[0]!.id],
    );
    const recovered = await request(app)
      .post(`/api/v1/orgs/${orgAId}/exceptions/${excAId}/ai/messages`)
      .set('Cookie', auth.cookie)
      .set('Origin', 'http://localhost:5173')
      .set('X-CSRF-Token', auth.csrf)
      .send({ question: 'after stale recovery' });
    expect(recovered.status).toBe(200);

    // Exhaust daily org token budget (>= 1000)
    await ownerPool.query(
      `INSERT INTO ai_messages (org_id, session_id, role, status, input_tokens, output_tokens)
       VALUES ($1, $2, 'assistant', 'complete', 900, 200)`,
      [orgAId, sess.rows[0]!.id],
    );
    const budgetErr = await request(app)
      .post(`/api/v1/orgs/${orgAId}/exceptions/${excAId}/ai/messages`)
      .set('Cookie', auth.cookie)
      .set('Origin', 'http://localhost:5173')
      .set('X-CSRF-Token', auth.csrf)
      .send({ question: 'over budget' });
    expect(budgetErr.status).toBe(429);
    expect(budgetErr.body.code).toBe('ai_budget_exceeded');
  });

  it('streams started, working, and answer SSE events and still stores result if client disconnects early', async () => {
    const auth = await loginAs('analyst1@test.local');
    mockBehavior = 'slow_happy';

    const sseRes = await fetch(`${apiBaseUrl}/api/v1/orgs/${orgAId}/exceptions/${excAId}/ai/messages`, {
      method: 'POST',
      headers: {
        Cookie: Array.isArray(auth.cookie) ? auth.cookie.join('; ') : String(auth.cookie),
        Origin: 'http://localhost:5173',
        'X-CSRF-Token': auth.csrf,
        Accept: 'text/event-stream',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ question: 'Stream this please' }),
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
    const text = await sseRes.text();
    expect(text).toContain('event: started');
    expect(text).toContain('event: working');
    expect(text).toContain('event: answer');

    // Client disconnect mid-wait still stores the completed message
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 150);
    const discRes = await fetch(
      `${apiBaseUrl}/api/v1/orgs/${orgAId}/exceptions/${excAId}/ai/messages`,
      {
        method: 'POST',
        headers: {
          Cookie: Array.isArray(auth.cookie) ? auth.cookie.join('; ') : String(auth.cookie),
          Origin: 'http://localhost:5173',
          'X-CSRF-Token': auth.csrf,
          Accept: 'text/event-stream',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ question: 'Disconnect mid wait' }),
        signal: ac.signal,
      },
    );
    await expect(discRes.text()).rejects.toThrow();

    // Wait for slow_happy (2.2s) to finish storing
    await new Promise((r) => setTimeout(r, 2400));
    const hist = await request(app)
      .get(`/api/v1/orgs/${orgAId}/exceptions/${excAId}/ai/messages`)
      .set('Cookie', auth.cookie);
    expect(hist.status).toBe(200);
    const assistantMsgs = hist.body.items.filter((m: { role: string }) => m.role === 'assistant');
    expect(assistantMsgs).toHaveLength(2);
    expect(assistantMsgs[1].status).toBe('complete');
  });
});
