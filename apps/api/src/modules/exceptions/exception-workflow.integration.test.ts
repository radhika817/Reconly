import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import {
  DEFAULT_RULE_SET,
  exceptionDetailResponseSchema,
  exceptionsListResponseSchema,
  hashRuleSet,
  type MatchGroupOutcomeSchema,
} from '@reconly/shared';
import type { Express } from 'express';
import { Pool } from 'pg';
import pino from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withTenant } from '../../db/tenant.js';
import { createApp } from '../../http/app.js';
import { getTestDbConfig } from '../../test/test-db.js';
import * as passwordService from '../auth/password.service.js';
import { computeExceptionFingerprint, syncExceptionsForRun } from './exceptions.repo.js';
import { approveExceptionDecision } from './exception-workflow.repo.js';

const WEB_ORIGIN = 'http://localhost:5173';
const TEST_PASSWORD = 'TestPassword123!';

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

describe('Exception workflow & four-eyes integration', () => {
  let ownerPool: Pool;
  let appPool: Pool;
  let app: Express;
  const logLines: string[] = [];

  let acmeId = '';
  let northwindId = '';
  let adminId = '';
  let analystId = '';
  let reviewerId = '';
  let auditorId = '';
  let northwindAdminId = '';
  let ruleSetId = '';
  let sourceId = '';

  beforeAll(async () => {
    const cfg = getTestDbConfig();
    ownerPool = new Pool({ connectionString: cfg.ownerTestUrl });
    appPool = new Pool({ connectionString: cfg.appTestUrl });

    const logStream = new Writable({
      write(chunk, _enc, cb) {
        logLines.push(chunk.toString('utf8'));
        cb();
      },
    });

    app = createApp({
      checkDb: async () => true,
      pool: appPool,
      logger: pino({ level: 'info' }, logStream),
      disableIpRateLimit: true,
      env: {
        NODE_ENV: 'test',
        WEB_ORIGIN,
        SESSION_IDLE_MINUTES: 30,
        SESSION_ABSOLUTE_HOURS: 12,
        TRUST_PROXY: false,
        STORAGE_DIR: '/tmp/reconly-unused-workflow-test',
        MAX_UPLOAD_BYTES: 52_428_800,
        MAX_UPLOAD_LINES_HARD: 400_000,
      },
    });
  });

  afterAll(async () => {
    await appPool.end();
    await ownerPool.end();
  });

  beforeEach(async () => {
    logLines.length = 0;
    await ownerPool.query(
      'TRUNCATE ai_tool_calls, ai_messages, ai_sessions, exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
    );

    const passwordHash = await passwordService.hashPassword(TEST_PASSWORD);

    const orgRes = await ownerPool.query<{ id: string }>(
      `INSERT INTO organizations (name, default_currency, timezone)
       VALUES ('Acme Corp', 'INR', 'Asia/Kolkata'), ('Northwind', 'INR', 'Asia/Kolkata')
       RETURNING id`,
    );
    acmeId = orgRes.rows[0]!.id;
    northwindId = orgRes.rows[1]!.id;

    const usersRes = await ownerPool.query<{ id: string; email: string }>(
      `INSERT INTO users (email, password_hash, display_name)
       VALUES
         ('admin@acme.test', $1, 'Acme Admin'),
         ('analyst@acme.test', $1, 'Acme Analyst'),
         ('reviewer@acme.test', $1, 'Acme Reviewer'),
         ('auditor@acme.test', $1, 'Acme Auditor'),
         ('admin@northwind.test', $1, 'Northwind Admin')
       RETURNING id, email`,
      [passwordHash],
    );
    const byEmail = new Map(usersRes.rows.map((r) => [r.email, r.id]));
    adminId = byEmail.get('admin@acme.test')!;
    analystId = byEmail.get('analyst@acme.test')!;
    reviewerId = byEmail.get('reviewer@acme.test')!;
    auditorId = byEmail.get('auditor@acme.test')!;
    northwindAdminId = byEmail.get('admin@northwind.test')!;

    await ownerPool.query(
      `INSERT INTO memberships (org_id, user_id, role)
       VALUES
         ($1, $2, 'admin'),
         ($1, $3, 'analyst'),
         ($1, $4, 'reviewer'),
         ($1, $5, 'auditor'),
         ($6, $7, 'admin')`,
      [acmeId, adminId, analystId, reviewerId, auditorId, northwindId, northwindAdminId],
    );

    const customConfig = {
      ...DEFAULT_RULE_SET,
      version: 1,
      approval: { reviewerRequiredAboveMinor: '10000' },
    };
    const { version: _v, ...withoutVersion } = customConfig;
    const configHash = hashRuleSet(withoutVersion);
    const rsRes = await ownerPool.query<{ id: string }>(
      `INSERT INTO rule_sets (org_id, version, config, config_hash, note, created_by)
       VALUES ($1, 1, $2::jsonb, $3, 'test rule set', $4)
       RETURNING id`,
      [acmeId, JSON.stringify(customConfig), configHash, adminId],
    );
    ruleSetId = rsRes.rows[0]!.id;
    await ownerPool.query(
      `INSERT INTO rule_set_activations (org_id, rule_set_id, activated_by, reason)
       VALUES ($1, $2, $3, 'initial')`,
      [acmeId, ruleSetId, adminId],
    );

    const srcRes = await ownerPool.query<{ id: string }>(
      `INSERT INTO data_sources (org_id, name, kind, created_by)
       VALUES ($1, 'Gateway A', 'gateway', $2)
       RETURNING id`,
      [acmeId, adminId],
    );
    sourceId = srcRes.rows[0]!.id;
  });

  async function seedException(params: {
    basisMinor: bigint;
    outcome?: MatchGroupOutcomeSchema;
    externalId?: string;
  }): Promise<{
    exceptionId: string;
    runId: string;
    txId: string;
    groupId: string;
  }> {
    const batchId = randomUUID();
    const rawId = randomUUID();
    const txId = randomUUID();
    const runId = randomUUID();
    const groupId = randomUUID();
    const extId = params.externalId ?? `gw-${randomUUID().slice(0, 8)}`;
    const outcome = params.outcome ?? 'MISSING_IN_BANK';

    await ownerPool.query(
      `INSERT INTO import_batches (id, org_id, source_id, file_sha256, storage_key, original_filename, size_bytes, status, uploaded_by)
       VALUES ($1, $2, $3, $4, 'test/gw.csv', 'gw.csv', 100, 'committed', $5)`,
      [batchId, acmeId, sourceId, randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, ''), analystId],
    );

    await ownerPool.query(
      `INSERT INTO raw_records (id, org_id, source_id, batch_id, row_number, payload, row_hash)
       VALUES ($1, $2, $3, $4, 2, '{}'::jsonb, $5)`,
      [rawId, acmeId, sourceId, batchId, randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '')],
    );

    await ownerPool.query(
      `INSERT INTO transactions (
         id, org_id, source_id, batch_id, raw_record_id, kind, direction,
         external_id, reference, amount_minor, currency, occurred_at, occurred_at_precision, value_date
       )
       VALUES ($1, $2, $3, $4, $5, 'payment', 'credit', $6, $6, $7::bigint, 'INR', '2026-03-30T10:00:00Z', 'datetime', '2026-03-30')`,
      [txId, acmeId, sourceId, batchId, rawId, extId, params.basisMinor.toString()],
    );

    await ownerPool.query(
      `INSERT INTO recon_runs (
         id, org_id, rule_set_id, engine_version, scope, as_of, input_fingerprint,
         status, transaction_count, created_by, started_at, finished_at
       )
       VALUES ($1, $2, $3, '1.0.0', '{"dateFrom":null,"dateTo":null,"gatewaySourceIds":null,"bankSourceIds":null}'::jsonb, '2026-03-31', $4, 'succeeded', 1, $5, now(), now())`,
      [runId, acmeId, ruleSetId, randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, ''), analystId],
    );

    await ownerPool.query(
      `INSERT INTO match_groups (
         id, org_id, run_id, group_index, outcome, rule_id, stage, confidence_class,
         currency, evidence, expected_minor, observed_minor, diff_minor
       )
       VALUES ($1, $2, $3, 0, $4, 'stage5.unmatched', 5, 'high', 'INR', '{}'::jsonb, $5::bigint, 0, $6::bigint)`,
      [groupId, acmeId, runId, outcome, params.basisMinor.toString(), (-params.basisMinor).toString()],
    );

    await ownerPool.query(
      `INSERT INTO match_group_members (group_id, org_id, transaction_id, role)
       VALUES ($1, $2, $3, 'gateway')`,
      [groupId, acmeId, txId],
    );

    const fp = computeExceptionFingerprint([txId]);
    const exRes = await ownerPool.query<{ id: string }>(
      `INSERT INTO exceptions (
         org_id, match_group_id, outcome, severity, status, fingerprint,
         opened_run_id, last_run_id, basis_minor
       )
       VALUES ($1, $2, $3, 'low', 'open', $4, $5, $5, $6::bigint)
       RETURNING id`,
      [acmeId, groupId, outcome, fp, runId, params.basisMinor.toString()],
    );

    return { exceptionId: exRes.rows[0]!.id, runId, txId, groupId };
  }

  it('a) executes full workflow lifecycle: assignees, assign/unassign, start, notes, propose, approve, reject, exclude, reopen, and filters', async () => {
    const analyst = await loginAs(app, 'analyst@acme.test');
    const reviewer = await loginAs(app, 'reviewer@acme.test');

    // 1. GET /assignees returns only admin and analyst (roles with exceptions.work)
    const assigneesRes = await request(app)
      .get(`/api/v1/orgs/${acmeId}/assignees`)
      .set('Cookie', analyst.cookie);
    expect(assigneesRes.status).toBe(200);
    const assigneeEmails = (assigneesRes.body.items as Array<{ email: string }>).map((a) => a.email);
    expect(assigneeEmails).toContain('admin@acme.test');
    expect(assigneeEmails).toContain('analyst@acme.test');
    expect(assigneeEmails).not.toContain('reviewer@acme.test');
    expect(assigneeEmails).not.toContain('auditor@acme.test');

    // 2. Seed an above-threshold exception (15000 > 10000)
    const { exceptionId } = await seedException({ basisMinor: 15000n });

    // 3. Assign to analyst (moves open -> in_investigation)
    const assignRes = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/assign`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('If-Match', '1')
      .send({ assigneeId: analystId });
    expect(assignRes.status).toBe(200);
    const afterAssign = exceptionDetailResponseSchema.parse(assignRes.body);
    expect(afterAssign.exception.status).toBe('in_investigation');
    expect(afterAssign.exception.assigneeId).toBe(analystId);
    expect(afterAssign.exception.assignee?.email).toBe('analyst@acme.test');
    expect(afterAssign.exception.version).toBe(2);

    // Filter assigneeId=me
    const myListRes = await request(app)
      .get(`/api/v1/orgs/${acmeId}/exceptions?assigneeId=me`)
      .set('Cookie', analyst.cookie);
    expect(myListRes.status).toBe(200);
    const myList = exceptionsListResponseSchema.parse(myListRes.body);
    expect(myList.items.map((i) => i.id)).toEqual([exceptionId]);

    // 4. Add note (with secret marker to check leakage later)
    const secretNote = 'SENSITIVE_NOTE_BODY_DO_NOT_AUDIT_999';
    const noteRes = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/notes`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('If-Match', '2')
      .send({ note: secretNote });
    expect(noteRes.status).toBe(200);
    expect(noteRes.body.exception.version).toBe(3);

    // 5. Propose exclude (15000 > 10000 -> pending_approval)
    const proposeRes = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/propose`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('If-Match', '3')
      .send({ action: 'exclude', reasonCode: 'test_transaction', note: 'sandbox test row' });
    expect(proposeRes.status).toBe(200);
    const afterPropose = exceptionDetailResponseSchema.parse(proposeRes.body);
    expect(afterPropose.exception.status).toBe('pending_approval');
    expect(afterPropose.pendingDecision?.kind).toBe('proposal');
    expect(afterPropose.pendingDecision?.requiresApproval).toBe(true);
    expect(afterPropose.exception.version).toBe(4);

    // Filter pending=approval
    const pendingRes = await request(app)
      .get(`/api/v1/orgs/${acmeId}/exceptions?pending=approval`)
      .set('Cookie', reviewer.cookie);
    expect(pendingRes.status).toBe(200);
    expect(pendingRes.body.items.map((i: { id: string }) => i.id)).toEqual([exceptionId]);

    // Reviewer sees approve and reject in availableActions
    const reviewerView = await request(app)
      .get(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}`)
      .set('Cookie', reviewer.cookie);
    expect(reviewerView.status).toBe(200);
    expect(reviewerView.body.availableActions).toContain('approve');
    expect(reviewerView.body.availableActions).toContain('reject');

    // 6. Reviewer rejects -> back to in_investigation
    const rejectRes = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/reject`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', reviewer.cookie)
      .set('X-CSRF-Token', reviewer.csrfToken)
      .set('If-Match', '4')
      .send({ reason: 'Need bank statement screenshot' });
    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body.exception.status).toBe('in_investigation');
    expect(rejectRes.body.exception.pendingDecisionId).toBeNull();
    expect(rejectRes.body.exception.version).toBe(5);

    // 7. Analyst re-proposes exclude, Reviewer approves -> outcome becomes IGNORED_OR_EXCLUDED
    const propose2 = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/propose`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('If-Match', '5')
      .send({ action: 'exclude', reasonCode: 'test_transaction' });
    expect(propose2.status).toBe(200);

    const approveRes = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/approve`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', reviewer.cookie)
      .set('X-CSRF-Token', reviewer.csrfToken)
      .set('If-Match', '6')
      .send({ note: 'Confirmed test transaction' });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.exception.status).toBe('resolved');
    expect(approveRes.body.exception.resolutionKind).toBe('human');
    expect(approveRes.body.exception.resolutionAction).toBe('exclude');
    expect(approveRes.body.exception.resolutionReason).toBe('test_transaction');
    expect(approveRes.body.exception.outcome).toBe('IGNORED_OR_EXCLUDED');

    // 8. Reopen restores original outcome MISSING_IN_BANK
    const reopenRes = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/reopen`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('If-Match', String(approveRes.body.exception.version))
      .send({ reason: 'Actually production traffic' });
    expect(reopenRes.status).toBe(200);
    expect(reopenRes.body.exception.status).toBe('open');
    expect(reopenRes.body.exception.outcome).toBe('MISSING_IN_BANK');
    expect(reopenRes.body.exception.resolutionKind).toBeNull();
    expect(reopenRes.body.exception.resolutionAction).toBeNull();
    expect(reopenRes.body.exception.resolutionReason).toBeNull();

    // 9. Explicit start transition on open exception
    const startRes = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/start`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('If-Match', String(reopenRes.body.exception.version))
      .send({});
    expect(startRes.status).toBe(200);
    expect(startRes.body.exception.status).toBe('in_investigation');

    // 10. Note leakage check: secretNote must NEVER appear in audit_events or Pino logs
    const auditRes = await ownerPool.query<{ after: unknown; before: unknown }>(
      `SELECT before, after FROM audit_events WHERE org_id = $1`,
      [acmeId],
    );
    const auditSerialized = JSON.stringify(auditRes.rows);
    expect(auditSerialized).not.toContain(secretNote);
    expect(auditSerialized).toContain(`"noteLength":${secretNote.length}`);
    expect(logLines.join('\n')).not.toContain(secretNote);
  });

  it('b) enforces approval threshold boundary strictly (> vs >=): equal resolves directly, +1 requires approval', async () => {
    const analyst = await loginAs(app, 'analyst@acme.test');

    // Threshold is 10000
    const { exceptionId: eqId } = await seedException({ basisMinor: 10000n });
    const { exceptionId: aboveId } = await seedException({ basisMinor: 10001n });

    // basis === threshold -> direct resolution in one transaction (even from 'open')
    const eqRes = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${eqId}/propose`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('If-Match', '1')
      .send({ action: 'resolve', reasonCode: 'fee_explained' });
    expect(eqRes.status).toBe(200);
    expect(eqRes.body.exception.status).toBe('resolved');
    expect(eqRes.body.exception.resolutionKind).toBe('human');
    expect(eqRes.body.decisions[0].kind).toBe('direct');
    expect(eqRes.body.decisions[0].requiresApproval).toBe(false);

    // basis === threshold + 1 -> pending_approval
    const aboveRes = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${aboveId}/propose`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('If-Match', '1')
      .send({ action: 'resolve', reasonCode: 'fee_explained' });
    expect(aboveRes.status).toBe(200);
    expect(aboveRes.body.exception.status).toBe('pending_approval');
    expect(aboveRes.body.pendingDecision.requiresApproval).toBe(true);
  });

  it('c) enforces four-eyes at both service layer and database trigger', async () => {
    const analyst = await loginAs(app, 'analyst@acme.test');
    const { exceptionId } = await seedException({ basisMinor: 20000n });

    const proposeRes = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/propose`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('If-Match', '1')
      .send({ action: 'resolve', reasonCode: 'bank_error_corrected' });
    expect(proposeRes.status).toBe(200);
    const proposalId = proposeRes.body.exception.pendingDecisionId as string;

    // 1. Service layer check + HTTP check after role change to reviewer
    await expect(
      withTenant(appPool, { orgId: acmeId, userId: analystId, role: 'reviewer' }, (client) =>
        approveExceptionDecision(client, {
          orgId: acmeId,
          exceptionId,
          actorId: analystId,
          expectedVersion: 2,
          requestId: 'req-4eyes',
        }),
      ),
    ).rejects.toMatchObject({ status: 403, code: 'four_eyes_violation' });

    await ownerPool.query(
      `UPDATE memberships SET role = 'reviewer' WHERE org_id = $1 AND user_id = $2`,
      [acmeId, analystId],
    );
    const promotedAnalyst = await loginAs(app, 'analyst@acme.test');
    const httpSelfApprove = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/approve`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', promotedAnalyst.cookie)
      .set('X-CSRF-Token', promotedAnalyst.csrfToken)
      .set('If-Match', '2')
      .send({});
    expect(httpSelfApprove.status).toBe(403);
    expect(httpSelfApprove.body.code).toBe('four_eyes_violation');

    // 2. Database trigger check (direct SQL insert bypassing service)
    await expect(
      ownerPool.query(
        `INSERT INTO decisions (
           org_id, exception_id, kind, action, reason_code, actor_id,
           proposal_id, requires_approval, basis_minor, threshold_minor, original_outcome
         )
         VALUES ($1, $2, 'approval', 'resolve', 'bank_error_corrected', $3, $4, true, 20000, 10000, 'MISSING_IN_BANK')`,
        [acmeId, exceptionId, analystId, proposalId],
      ),
    ).rejects.toThrow(/four_eyes_violation/);

    // 3. Unique index uq_decisions_proposal_decided_once prevents double decision
    await ownerPool.query(
      `INSERT INTO decisions (
         org_id, exception_id, kind, action, reason_code, actor_id,
         proposal_id, requires_approval, basis_minor, threshold_minor, original_outcome
       )
       VALUES ($1, $2, 'approval', 'resolve', 'bank_error_corrected', $3, $4, true, 20000, 10000, 'MISSING_IN_BANK')`,
      [acmeId, exceptionId, reviewerId, proposalId],
    );
    await expect(
      ownerPool.query(
        `INSERT INTO decisions (
           org_id, exception_id, kind, action, reason_code, actor_id,
           proposal_id, requires_approval, basis_minor, threshold_minor, original_outcome
         )
         VALUES ($1, $2, 'rejection', 'resolve', 'bank_error_corrected', $3, $4, true, 20000, 10000, 'MISSING_IN_BANK')`,
        [acmeId, exceptionId, reviewerId, proposalId],
      ),
    ).rejects.toThrow(/duplicate key|uq_decisions_proposal_decided_once/i);
  });

  it('d) enforces If-Match precondition, optimistic concurrency on concurrent approves, and Idempotency-Key replay', async () => {
    const analyst = await loginAs(app, 'analyst@acme.test');
    const reviewer = await loginAs(app, 'reviewer@acme.test');
    const { exceptionId } = await seedException({ basisMinor: 25000n });

    // Missing If-Match -> 428
    const missingIfMatch = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/start`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .send({});
    expect(missingIfMatch.status).toBe(428);
    expect(missingIfMatch.body.code).toBe('precondition_required');

    // Stale If-Match -> 409 version_conflict
    const staleIfMatch = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/start`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('If-Match', '99')
      .send({});
    expect(staleIfMatch.status).toBe(409);
    expect(staleIfMatch.body.code).toBe('version_conflict');

    // Idempotency-Key replay on propose
    const idemKey = `idem-propose-${randomUUID()}`;
    const p1 = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/propose`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('If-Match', '1')
      .set('Idempotency-Key', idemKey)
      .send({ action: 'resolve', reasonCode: 'other', note: 'explained via other' });
    expect(p1.status).toBe(200);

    const p2 = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/propose`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('If-Match', '1')
      .set('Idempotency-Key', idemKey)
      .send({ action: 'resolve', reasonCode: 'other', note: 'explained via other' });
    expect(p2.status).toBe(200);
    expect(p2.headers['idempotent-replayed']).toBe('true');
    expect(p2.body.exception.version).toBe(p1.body.exception.version);

    // Concurrent approves -> one 200, one 409
    const [a1, a2] = await Promise.all([
      request(app)
        .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/approve`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', reviewer.cookie)
        .set('X-CSRF-Token', reviewer.csrfToken)
        .set('If-Match', '2')
        .send({}),
      request(app)
        .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/approve`)
        .set('Origin', WEB_ORIGIN)
        .set('Cookie', reviewer.cookie)
        .set('X-CSRF-Token', reviewer.csrfToken)
        .set('If-Match', '2')
        .send({}),
    ]);
    const statuses = [a1.status, a2.status].sort();
    expect(statuses).toEqual([200, 409]);
  });

  it('e) clears pending_decision_id when syncExceptionsForRun auto-resolves a pending_approval exception', async () => {
    const analyst = await loginAs(app, 'analyst@acme.test');
    const reviewer = await loginAs(app, 'reviewer@acme.test');
    const { exceptionId, txId } = await seedException({ basisMinor: 25000n });

    // Propose -> pending_approval
    const proposeRes = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/propose`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('If-Match', '1')
      .send({ action: 'resolve', reasonCode: 'timing_difference_settled' });
    expect(proposeRes.status).toBe(200);
    expect(proposeRes.body.exception.status).toBe('pending_approval');

    // Reconcile again where txId is now MATCHED
    const run2Id = randomUUID();
    const group2Id = randomUUID();
    await ownerPool.query(
      `INSERT INTO recon_runs (
         id, org_id, rule_set_id, engine_version, scope, as_of, input_fingerprint,
         status, transaction_count, created_by, started_at, finished_at
       )
       VALUES ($1, $2, $3, '1.0.0', '{"dateFrom":null,"dateTo":null,"gatewaySourceIds":null,"bankSourceIds":null}'::jsonb, '2026-04-01', $4, 'succeeded', 1, $5, now(), now())`,
      [run2Id, acmeId, ruleSetId, randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, ''), analystId],
    );
    await ownerPool.query(
      `INSERT INTO match_groups (
         id, org_id, run_id, group_index, outcome, rule_id, stage, confidence_class,
         currency, evidence, expected_minor, observed_minor, diff_minor
       )
       VALUES ($1, $2, $3, 0, 'MATCHED', 'stage1.exact_reference', 1, 'high', 'INR', '{}'::jsonb, 25000, 25000, 0)`,
      [group2Id, acmeId, run2Id],
    );
    await ownerPool.query(
      `INSERT INTO match_group_members (group_id, org_id, transaction_id, role)
       VALUES ($1, $2, $3, 'gateway')`,
      [group2Id, acmeId, txId],
    );

    await withTenant(appPool, { orgId: acmeId, userId: analystId, role: 'analyst' }, (client) =>
      syncExceptionsForRun(client, {
        orgId: acmeId,
        runId: run2Id,
        inScopeTxIds: new Set([txId]),
        groups: [
          {
            id: group2Id,
            outcome: 'MATCHED',
            expectedMinor: 25000n,
            observedMinor: 25000n,
            diffMinor: 0n,
            memberTxIds: [txId],
          },
        ],
      }),
    );

    const detailAfterSync = await request(app)
      .get(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}`)
      .set('Cookie', reviewer.cookie);
    expect(detailAfterSync.status).toBe(200);
    expect(detailAfterSync.body.exception.status).toBe('resolved');
    expect(detailAfterSync.body.exception.resolutionKind).toBe('auto_resolved_by_match');
    expect(detailAfterSync.body.exception.pendingDecisionId).toBeNull();

    // Approve must now fail with 409 exception_state_invalid
    const approveAfterSync = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/approve`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', reviewer.cookie)
      .set('X-CSRF-Token', reviewer.csrfToken)
      .set('If-Match', String(detailAfterSync.body.exception.version))
      .send({});
    expect(approveAfterSync.status).toBe(409);
    expect(approveAfterSync.body.code).toBe('exception_state_invalid');

    // Reopen on auto-resolved exception must also fail with 409
    const reopenAuto = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/reopen`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('If-Match', String(detailAfterSync.body.exception.version))
      .send({ reason: 'try reopen auto' });
    expect(reopenAuto.status).toBe(409);
    expect(reopenAuto.body.code).toBe('exception_state_invalid');

    // Human-resolved excluded exception is never changed beyond relinking by a subsequent run
    const { exceptionId: humanExId, txId: humanTxId } = await seedException({
      basisMinor: 5000n,
      outcome: 'MISSING_IN_BANK',
    });
    const excludeRes = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${humanExId}/propose`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('If-Match', '1')
      .send({ action: 'exclude', reasonCode: 'test_transaction' });
    expect(excludeRes.status).toBe(200);
    expect(excludeRes.body.exception.status).toBe('resolved');
    expect(excludeRes.body.exception.outcome).toBe('IGNORED_OR_EXCLUDED');

    const run3Id = randomUUID();
    const group3Id = randomUUID();
    await ownerPool.query(
      `INSERT INTO recon_runs (
         id, org_id, rule_set_id, engine_version, scope, as_of, input_fingerprint,
         status, transaction_count, created_by, started_at, finished_at
       )
       VALUES ($1, $2, $3, '1.0.0', '{"dateFrom":null,"dateTo":null,"gatewaySourceIds":null,"bankSourceIds":null}'::jsonb, '2026-04-02', $4, 'succeeded', 1, $5, now(), now())`,
      [run3Id, acmeId, ruleSetId, randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, ''), analystId],
    );
    await ownerPool.query(
      `INSERT INTO match_groups (
         id, org_id, run_id, group_index, outcome, rule_id, stage, confidence_class,
         currency, evidence, expected_minor, observed_minor, diff_minor
       )
       VALUES ($1, $2, $3, 0, 'MISSING_IN_BANK', 'stage5.unmatched', 5, 'high', 'INR', '{}'::jsonb, 5000, 0, -5000)`,
      [group3Id, acmeId, run3Id],
    );
    await ownerPool.query(
      `INSERT INTO match_group_members (group_id, org_id, transaction_id, role)
       VALUES ($1, $2, $3, 'gateway')`,
      [group3Id, acmeId, humanTxId],
    );

    await withTenant(appPool, { orgId: acmeId, userId: analystId, role: 'analyst' }, (client) =>
      syncExceptionsForRun(client, {
        orgId: acmeId,
        runId: run3Id,
        inScopeTxIds: new Set([humanTxId]),
        groups: [
          {
            id: group3Id,
            outcome: 'MISSING_IN_BANK',
            expectedMinor: 5000n,
            observedMinor: 0n,
            diffMinor: -5000n,
            memberTxIds: [humanTxId],
          },
        ],
      }),
    );

    const afterRun3 = await request(app)
      .get(`/api/v1/orgs/${acmeId}/exceptions/${humanExId}`)
      .set('Cookie', analyst.cookie);
    expect(afterRun3.status).toBe(200);
    expect(afterRun3.body.exception.status).toBe('resolved');
    expect(afterRun3.body.exception.resolutionKind).toBe('human');
    expect(afterRun3.body.exception.resolutionAction).toBe('exclude');
    expect(afterRun3.body.exception.resolutionReason).toBe('test_transaction');
    expect(afterRun3.body.exception.outcome).toBe('IGNORED_OR_EXCLUDED');
    expect(afterRun3.body.exception.lastRunId).toBe(run3Id);
    expect(afterRun3.body.exception.matchGroupId).toBe(group3Id);
  });

  it('f) validates inputs, enforces decisions immutability/RLS, and isolates tenants', async () => {
    const analyst = await loginAs(app, 'analyst@acme.test');
    const nwAdmin = await loginAs(app, 'admin@northwind.test');
    const { exceptionId } = await seedException({ basisMinor: 5000n });

    // Invalid reasonCode for resolve
    const badReason = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/propose`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('If-Match', '1')
      .send({ action: 'resolve', reasonCode: 'test_transaction' });
    expect(badReason.status).toBe(422);
    expect(badReason.body.code).toBe('validation_failed');

    // "other" requires a note of at least 3 chars
    const otherNoNote = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/propose`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('If-Match', '1')
      .send({ action: 'resolve', reasonCode: 'other' });
    expect(otherNoNote.status).toBe(422);
    expect(otherNoNote.body.code).toBe('validation_failed');

    // Assigning a reviewer (lacks exceptions.work) fails with 422
    const badAssignee = await request(app)
      .post(`/api/v1/orgs/${acmeId}/exceptions/${exceptionId}/assign`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', analyst.cookie)
      .set('X-CSRF-Token', analyst.csrfToken)
      .set('If-Match', '1')
      .send({ assigneeId: reviewerId });
    expect(badAssignee.status).toBe(422);
    expect(badAssignee.body.code).toBe('validation_failed');

    // Cross-tenant isolation: Northwind admin cannot access Acme exception
    const crossTenant = await request(app)
      .post(`/api/v1/orgs/${northwindId}/exceptions/${exceptionId}/start`)
      .set('Origin', WEB_ORIGIN)
      .set('Cookie', nwAdmin.cookie)
      .set('X-CSRF-Token', nwAdmin.csrfToken)
      .set('If-Match', '1')
      .send({});
    expect(crossTenant.status).toBe(404);

    // decisions table: reconly_app cannot UPDATE, DELETE, or TRUNCATE
    await expect(appPool.query(`UPDATE decisions SET note = 'x'`)).rejects.toThrow(
      /permission denied/i,
    );
    await expect(appPool.query(`DELETE FROM decisions`)).rejects.toThrow(/permission denied/i);
    await expect(appPool.query(`TRUNCATE decisions`)).rejects.toThrow(/permission denied/i);

    // RLS fails closed without app.org_id
    const noCtx = await appPool.query(`SELECT id FROM decisions`);
    expect(noCtx.rows).toHaveLength(0);
  });
});

