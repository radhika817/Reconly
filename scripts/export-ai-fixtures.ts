import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_RULE_SET } from '@reconly/shared';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../apps/api/src/http/app.js';
import {
  createAiSession,
  mintToolToken,
  startAssistantMessage,
} from '../apps/api/src/modules/ai-tools/ai-session.service.js';
import { hashPassword } from '../apps/api/src/modules/auth/password.service.js';
import { getTestDbConfig } from '../apps/api/src/test/test-db.js';

const AI_SECRET = 'fixture-export-ai-token-secret-32-chars';
const FIXED_TIME = '2026-04-01T10:00:00.000Z';

function normalizeTimestamps(value: unknown): unknown {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    return FIXED_TIME;
  }
  if (Array.isArray(value)) {
    return value.map(normalizeTimestamps);
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'toolCallId') {
        out[k] = '00000000-0000-4000-8000-0000000000aa';
      } else {
        out[k] = normalizeTimestamps(v);
      }
    }
    return out;
  }
  return value;
}

async function main(): Promise<void> {
  const cfg = getTestDbConfig();
  const ownerPool = new Pool({ connectionString: cfg.ownerTestUrl });
  const appPool = new Pool({ connectionString: cfg.appTestUrl });
  const fixedNow = new Date(FIXED_TIME);

  const app = createApp({
    checkDb: async () => true,
    pool: appPool,
    env: {
      NODE_ENV: 'test',
      WEB_ORIGIN: 'http://localhost:5173',
      SESSION_IDLE_MINUTES: 30,
      SESSION_ABSOLUTE_HOURS: 12,
      TRUST_PROXY: false,
      AI_TOKEN_SECRET: AI_SECRET,
      AI_MAX_TOOL_CALLS_PER_MESSAGE: 8,
    },
    disableIpRateLimit: true,
    now: () => fixedNow,
  });

  try {
    await ownerPool.query(
      'TRUNCATE ai_tool_calls, ai_messages, ai_sessions, exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
    );

    const pwHash = await hashPassword('FixturePass123!');
    const orgId = '10000000-0000-4000-8000-000000000001';
    const userId = '20000000-0000-4000-8000-000000000001';
    const gwSourceId = '30000000-0000-4000-8000-000000000001';
    const bkSourceId = '30000000-0000-4000-8000-000000000002';
    const gwBatchId = '40000000-0000-4000-8000-000000000001';
    const bkBatchId = '40000000-0000-4000-8000-000000000002';
    const ruleSetId = '50000000-0000-4000-8000-000000000001';
    const runId = '60000000-0000-4000-8000-000000000001';

    await ownerPool.query(
      `INSERT INTO organizations (id, name, default_currency, timezone) VALUES ($1, 'Acme Fixtures', 'INR', 'Asia/Kolkata')`,
      [orgId],
    );
    await ownerPool.query(
      `INSERT INTO users (id, email, display_name, password_hash, is_active) VALUES ($1, 'analyst@acme.test', 'Acme Analyst', $2, true)`,
      [userId, pwHash],
    );
    await ownerPool.query(
      `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'analyst')`,
      [orgId, userId],
    );
    await ownerPool.query(
      `INSERT INTO data_sources (id, org_id, kind, name, created_by)
       VALUES ($1, $3, 'gateway', 'Demo Gateway', $4), ($2, $3, 'bank', 'Demo Bank', $4)`,
      [gwSourceId, bkSourceId, orgId, userId],
    );

    const report = {
      totalRecords: 10,
      validRecords: 10,
      rejectedRecords: 0,
      warningRecords: 0,
      duplicateRecords: 0,
      issueCounts: [],
      samples: [],
      samplesTruncated: false,
      allRecordsRejected: false,
    };

    await ownerPool.query(
      `INSERT INTO import_batches (id, org_id, source_id, original_filename, storage_key, file_sha256, size_bytes, status, row_count, valid_row_count, error_count, duplicate_row_count, committed_row_count, skipped_existing_count, skipped_rejected_count, validation_report, uploaded_by, created_at, previewed_at, mapped_at, validated_at, committed_at)
       VALUES
         ($1, $3, $4, 'gateway.csv', 'imports/gw', repeat('a', 64), 1024, 'committed', 10, 10, 0, 0, 10, 0, 0, $6::jsonb, $7, $8, $8, $8, $8, $8),
         ($2, $3, $5, 'bank.csv', 'imports/bk', repeat('b', 64), 512, 'committed', 5, 5, 0, 0, 5, 0, 0, $6::jsonb, $7, $8, $8, $8, $8, $8)`,
      [gwBatchId, bkBatchId, orgId, gwSourceId, bkSourceId, JSON.stringify(report), userId, FIXED_TIME],
    );

    await ownerPool.query(
      `INSERT INTO rule_sets (id, org_id, version, config, config_hash, created_by) VALUES ($1, $2, 1, $3::jsonb, repeat('1', 64), $4)`,
      [ruleSetId, orgId, JSON.stringify(DEFAULT_RULE_SET), userId],
    );

    const summary = {
      MATCHED: 10,
      FEE_OR_TAX_DIFFERENCE: 1,
      AMOUNT_MISMATCH: 0,
      AMBIGUOUS: 1,
      REQUIRES_REVIEW: 1,
      MISSING_IN_BANK: 1,
      MISSING_IN_GATEWAY: 0,
      PENDING_OR_DELAYED: 0,
      DUPLICATE: 1,
    };
    const scope = { dateFrom: null, dateTo: null, gatewaySourceIds: null, bankSourceIds: null };

    await ownerPool.query(
      `INSERT INTO recon_runs (id, org_id, rule_set_id, engine_version, scope, as_of, input_fingerprint, status, transaction_count, summary, created_by, created_at, started_at, finished_at)
       VALUES ($1, $2, $3, '1.0.0', $4::jsonb, '2026-03-31', repeat('f', 64), 'succeeded', 8, $5::jsonb, $6, $7, $7, $7)`,
      [runId, orgId, ruleSetId, JSON.stringify(scope), JSON.stringify(summary), userId, FIXED_TIME],
    );

    const rawIds = Array.from({ length: 8 }, (_, i) => `70000000-0000-4000-8000-00000000000${i + 1}`);
    const txIds = Array.from({ length: 8 }, (_, i) => `80000000-0000-4000-8000-00000000000${i + 1}`);
    for (let i = 0; i < 8; i++) {
      const isBank = i === 1 || i === 7;
      await ownerPool.query(
        `INSERT INTO raw_records (id, org_id, source_id, batch_id, row_number, payload, row_hash)
         VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, $6)`,
        [rawIds[i], orgId, isBank ? bkSourceId : gwSourceId, isBank ? bkBatchId : gwBatchId, i + 2, `${i}`.repeat(64)],
      );
    }

    const txSeeds = [
      { id: txIds[0], raw: rawIds[0], src: gwSourceId, batch: gwBatchId, kind: 'payment', ref: 'PAY-FEE-100', amt: 10000, fee: 200, tax: 36, net: 9764, desc: 'Gateway fee payment' },
      { id: txIds[1], raw: rawIds[1], src: bkSourceId, batch: bkBatchId, kind: 'bank_credit', ref: 'PAY-FEE-100', amt: 9764, fee: null, tax: null, net: null, desc: 'Bank settlement net of fee+tax' },
      { id: txIds[2], raw: rawIds[2], src: gwSourceId, batch: gwBatchId, kind: 'payment', ref: 'PAY-AMB-200', amt: 5000, fee: 0, tax: 0, net: 5000, desc: 'Ambiguous payment' },
      { id: txIds[3], raw: rawIds[3], src: gwSourceId, batch: gwBatchId, kind: 'payment', ref: 'PAY-DUP-300', amt: 7500, fee: 0, tax: 0, net: 7500, desc: 'Duplicate payment 1' },
      { id: txIds[4], raw: rawIds[4], src: gwSourceId, batch: gwBatchId, kind: 'payment', ref: 'PAY-DUP-300', amt: 7500, fee: 0, tax: 0, net: 7500, desc: 'Duplicate payment 2' },
      { id: txIds[5], raw: rawIds[5], src: gwSourceId, batch: gwBatchId, kind: 'payment', ref: 'PAY-MISS-400', amt: 42000, fee: 0, tax: 0, net: 42000, desc: 'Missing in bank' },
      { id: txIds[6], raw: rawIds[6], src: gwSourceId, batch: gwBatchId, kind: 'payment', ref: 'PAY-REV-500', amt: 15000, fee: 0, tax: 0, net: 15000, desc: 'Candidate gw' },
      { id: txIds[7], raw: rawIds[7], src: bkSourceId, batch: bkBatchId, kind: 'bank_credit', ref: 'PAY-REV-501', amt: 14850, fee: null, tax: null, net: null, desc: 'Candidate bank' },
    ];

    for (const t of txSeeds) {
      await ownerPool.query(
        `INSERT INTO transactions (id, org_id, source_id, batch_id, raw_record_id, kind, direction, reference, amount_minor, currency, gross_minor, fee_minor, tax_minor, net_minor, occurred_at, occurred_at_precision, value_date, description, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'credit', $7, $8, 'INR', $9, $10, $11, $12, '2026-03-20T10:00:00Z', 'datetime', '2026-03-20', $13, 'captured')`,
        [t.id, orgId, t.src, t.batch, t.raw, t.kind, t.ref, t.amt, t.kind === 'payment' ? t.amt : null, t.fee, t.tax, t.net, t.desc],
      );
    }

    const cases = [
      { name: 'fee_difference', gid: '90000000-0000-4000-8000-000000000001', eid: 'a0000000-0000-4000-8000-000000000001', outcome: 'FEE_OR_TAX_DIFFERENCE', rule: 'stage1.exact_reference', stage: 1, exp: 10000, obs: 9764, diff: -236, ev: { fee: '200', tax: '36' }, members: [[txIds[0]!, 'gateway'], [txIds[1]!, 'bank']] },
      { name: 'ambiguous_pair', gid: '90000000-0000-4000-8000-000000000002', eid: 'a0000000-0000-4000-8000-000000000002', outcome: 'AMBIGUOUS', rule: 'stage2.amount_date_window', stage: 2, exp: 5000, obs: 0, diff: -5000, ev: { windowDays: 3 }, members: [[txIds[2]!, 'candidate']] },
      { name: 'duplicate', gid: '90000000-0000-4000-8000-000000000003', eid: 'a0000000-0000-4000-8000-000000000003', outcome: 'DUPLICATE', rule: 'stage5.duplicate', stage: 5, exp: 7500, obs: 0, diff: -7500, ev: { duplicateCount: 2 }, members: [[txIds[3]!, 'gateway'], [txIds[4]!, 'gateway']] },
      { name: 'missing_in_bank', gid: '90000000-0000-4000-8000-000000000004', eid: 'a0000000-0000-4000-8000-000000000004', outcome: 'MISSING_IN_BANK', rule: 'stage5.missing_in_bank', stage: 5, exp: 42000, obs: 0, diff: -42000, ev: { ageDays: 11 }, members: [[txIds[5]!, 'gateway']] },
      { name: 'candidate_suggestion', gid: '90000000-0000-4000-8000-000000000005', eid: 'a0000000-0000-4000-8000-000000000005', outcome: 'REQUIRES_REVIEW', rule: 'stage4.candidate', stage: 4, exp: 15000, obs: 14850, diff: -150, ev: { candidates: [{ gatewayTransactionId: txIds[6], bankTransactionId: txIds[7], totalScoreBps: 8600, amountScoreBps: 9500, dateScoreBps: 8000, referenceScoreBps: 7400 }] }, members: [[txIds[6]!, 'candidate'], [txIds[7]!, 'candidate']] },
    ];

    for (let idx = 0; idx < cases.length; idx++) {
      const c = cases[idx]!;
      await ownerPool.query(
        `INSERT INTO match_groups (id, org_id, run_id, group_index, outcome, rule_id, stage, confidence_class, evidence, expected_minor, observed_minor, diff_minor, currency)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'deterministic', $8::jsonb, $9, $10, $11, 'INR')`,
        [c.gid, orgId, runId, idx, c.outcome, c.rule, c.stage, JSON.stringify(c.ev), c.exp, c.obs, c.diff],
      );
      for (const [txId, role] of c.members) {
        await ownerPool.query(
          `INSERT INTO match_group_members (group_id, org_id, transaction_id, role) VALUES ($1, $2, $3, $4)`,
          [c.gid, orgId, txId, role],
        );
      }
      await ownerPool.query(
        `INSERT INTO exceptions (id, org_id, match_group_id, outcome, severity, status, opened_run_id, last_run_id, fingerprint, basis_minor)
         VALUES ($1, $2, $3, $4, 'medium', 'open', $5, $5, $6, $7)`,
        [c.eid, orgId, c.gid, c.outcome, runId, `${idx + 1}`.repeat(64), Math.abs(c.diff)],
      );
    }

    const outDir = path.resolve('services/ai-service/tests/fixtures');
    fs.mkdirSync(outDir, { recursive: true });
    const ctx = { orgId, userId, role: 'analyst' as const };

    for (const c of cases) {
      const session = await createAiSession(appPool, ctx, c.eid);
      const msg = await startAssistantMessage(appPool, ctx, session.id, `Investigate ${c.name}`);
      const token = mintToolToken(
        { userId, orgId, sessionId: session.id, messageId: msg.assistantMessageId, exceptionId: c.eid },
        AI_SECRET,
        300,
        () => fixedNow,
      );

      const getDetails = await request(app)
        .get(`/api/v1/orgs/${orgId}/ai-tools/exceptions/${c.eid}`)
        .set('Authorization', `Bearer ${token}`);
      const getTxs = await request(app)
        .get(`/api/v1/orgs/${orgId}/ai-tools/exceptions/${c.eid}/transactions`)
        .set('Authorization', `Bearer ${token}`);
      const getRule = await request(app)
        .get(`/api/v1/orgs/${orgId}/ai-tools/exceptions/${c.eid}/rule-explanation`)
        .set('Authorization', `Bearer ${token}`);
      const getRun = await request(app)
        .get(`/api/v1/orgs/${orgId}/ai-tools/runs/${runId}/summary`)
        .set('Authorization', `Bearer ${token}`);
      const getSearch = await request(app)
        .get(`/api/v1/orgs/${orgId}/ai-tools/transactions/search?currency=INR&limit=10`)
        .set('Authorization', `Bearer ${token}`);
      const getImport = await request(app)
        .get(`/api/v1/orgs/${orgId}/ai-tools/imports/${gwBatchId}/summary`)
        .set('Authorization', `Bearer ${token}`);

      const fixture = {
        case: c.name,
        org_id: orgId,
        exception_id: c.eid,
        run_id: runId,
        batch_id: gwBatchId,
        envelopes: {
          get_exception_details: normalizeTimestamps(getDetails.body),
          get_related_transactions: normalizeTimestamps(getTxs.body),
          get_matching_rule_explanation: normalizeTimestamps(getRule.body),
          get_reconciliation_run_summary: normalizeTimestamps(getRun.body),
          search_transactions: normalizeTimestamps(getSearch.body),
          get_source_import_summary: normalizeTimestamps(getImport.body),
        },
      };

      fs.writeFileSync(
        path.join(outDir, `${c.name}.json`),
        JSON.stringify(fixture, null, 2) + '\n',
        'utf8',
      );
      console.log(`Wrote fixture ${c.name}.json`);
    }
  } finally {
    await appPool.end();
    await ownerPool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

