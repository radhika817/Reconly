import 'dotenv/config';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENGINE_VERSION, runEngine } from '@reconly/engine';
import { DEFAULT_RULE_SET, type ReconRunSummary } from '@reconly/shared';
import { Pool } from 'pg';
import { withTenant } from '../../apps/api/src/db/tenant.js';
import * as passwordService from '../../apps/api/src/modules/auth/password.service.js';
import {
  syncExceptionsForRun,
  type SyncExceptionGroupInput,
} from '../../apps/api/src/modules/exceptions/exceptions.repo.js';
import {
  RECON_INSERT_CHUNK,
  loadTransactionsInScope,
} from '../../apps/api/src/modules/recon/recon.repo.js';
import { getTestDbConfig } from '../../apps/api/src/test/test-db.js';

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to run load:prepare in NODE_ENV=production');
  process.exit(1);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const RESULTS_DIR = path.join(REPO_ROOT, 'load/results');
export const LOAD_TEST_PASSWORD = 'LoadTestPassword123!';

async function seedDatasetForOrg(params: {
  ownerPool: Pool;
  appPool: Pool;
  orgId: string;
  userId: string;
  gwCount: number;
  bkCount: number;
  prefix: string;
}): Promise<{ runId: string; sampleRefs: string[]; exceptionIds: string[] }> {
  const { ownerPool, appPool, orgId, userId, gwCount, bkCount, prefix } = params;
  const gwId = randomUUID();
  const bkId = randomUUID();
  const batchGwId = randomUUID();
  const batchBkId = randomUUID();
  const runId = randomUUID();

  const sha = (tag: string) => createHash('sha256').update(`${prefix}:${tag}`).digest('hex');

  const rsRes = await ownerPool.query<{ id: string }>(
    `INSERT INTO rule_sets (org_id, version, config, config_hash, note, created_by)
     VALUES ($1, 1, $2::jsonb, $3, 'Load v1', $4) RETURNING id`,
    [orgId, JSON.stringify(DEFAULT_RULE_SET), sha('rs'), userId],
  );
  const ruleSetId = rsRes.rows[0]!.id;
  await ownerPool.query(
    `INSERT INTO rule_set_activations (org_id, rule_set_id, activated_by, reason)
     VALUES ($1, $2, $3, 'Initial load setup')`,
    [orgId, ruleSetId, userId],
  );
  await ownerPool.query(
    `INSERT INTO data_sources (id, org_id, kind, name, created_by)
     VALUES ($1, $3, 'gateway', 'Load Gateway', $4), ($2, $3, 'bank', 'Load Bank', $4)`,
    [gwId, bkId, orgId, userId],
  );
  await ownerPool.query(
    `INSERT INTO import_batches (id, org_id, source_id, file_sha256, storage_key, original_filename, size_bytes, status, row_count, valid_row_count, committed_row_count, uploaded_by, committed_at)
     VALUES ($1, $3, $4, $5, 'imports/load-gw', 'gw.csv', 1024, 'committed', $9, $9, $9, $6, now()),
            ($2, $3, $7, $8, 'imports/load-bk', 'bk.csv', 1024, 'committed', $10, $10, $10, $6, now())`,
    [batchGwId, batchBkId, orgId, gwId, sha('gw'), userId, bkId, sha('bk'), gwCount, bkCount],
  );

  // Bulk insert gateway + bank raw_records and transactions (85% matched, 10% amount/fee diff, 5% unmatched)
  await ownerPool.query(
    `WITH gw_raw AS (
       INSERT INTO raw_records (org_id, source_id, batch_id, row_number, payload, row_hash)
       SELECT
         $1::uuid, $2::uuid, $3::uuid, gs + 1, '{}'::jsonb,
         md5($5 || ':gw:' || gs::text) || md5($5 || ':gw2:' || gs::text)
       FROM generate_series(1, $4::int) AS gs
       RETURNING id, row_number
     )
     INSERT INTO transactions (
       org_id, source_id, batch_id, raw_record_id, kind, direction,
       external_id, reference, amount_minor, currency, gross_minor, fee_minor, tax_minor, net_minor,
       occurred_at, occurred_at_precision, value_date, description, status
     )
     SELECT
       $1::uuid, $2::uuid, $3::uuid, gr.id, 'payment', 'credit',
       $5 || '-GW-' || gr.row_number,
       'PAY-' || $5 || '-' || lpad((gr.row_number - 1)::text, 7, '0'),
       10000 + ((gr.row_number - 1) % 50000),
       'INR',
       10000 + ((gr.row_number - 1) % 50000),
       200, 36,
       9764 + ((gr.row_number - 1) % 50000),
       '2026-03-20T00:00:00Z'::timestamptz + ((gr.row_number - 1) * interval '1 second'),
       'datetime',
       '2026-03-20'::date,
       'Load gateway payment',
       'captured'
     FROM gw_raw gr`,
    [orgId, gwId, batchGwId, gwCount, prefix],
  );

  await ownerPool.query(
    `WITH bk_raw AS (
       INSERT INTO raw_records (org_id, source_id, batch_id, row_number, payload, row_hash)
       SELECT
         $1::uuid, $2::uuid, $3::uuid, gs + 1, '{}'::jsonb,
         md5($5 || ':bk:' || gs::text) || md5($5 || ':bk2:' || gs::text)
       FROM generate_series(1, $4::int) AS gs
       RETURNING id, row_number
     )
     INSERT INTO transactions (
       org_id, source_id, batch_id, raw_record_id, kind, direction,
       external_id, reference, amount_minor, currency,
       occurred_at, occurred_at_precision, value_date, description, status
     )
     SELECT
       $1::uuid, $2::uuid, $3::uuid, br.id, 'bank_credit', 'credit',
       $5 || '-BK-' || br.row_number,
       CASE
         WHEN (br.row_number - 1) % 20 = 19 THEN 'ORPHAN-' || $5 || '-' || (br.row_number - 1)
         ELSE 'PAY-' || $5 || '-' || lpad((br.row_number - 1)::text, 7, '0')
       END,
       CASE
         WHEN (br.row_number - 1) % 20 = 18 THEN 10000 + ((br.row_number - 1) % 50000) - 100
         WHEN (br.row_number - 1) % 20 = 19 THEN 77777 + (br.row_number - 1)
         ELSE 10000 + ((br.row_number - 1) % 50000)
       END,
       'INR',
       '2026-03-21T00:00:00Z'::timestamptz + ((br.row_number - 1) * interval '1 second'),
       'datetime',
       '2026-03-21'::date,
       'Load bank credit',
       'settled'
     FROM bk_raw br`,
    [orgId, bkId, batchBkId, bkCount, prefix],
  );

  // Execute real reconciliation engine + persist groups + sync exceptions
  const ctx = { orgId, userId, role: 'admin' as const };
  const { transactions: txs, inputFingerprint } = await loadTransactionsInScope(
    appPool,
    ctx,
    {},
    { ruleSetConfigHash: sha('rs'), engineVersion: ENGINE_VERSION, asOf: '2026-03-31' },
  );
  const engineRes = runEngine(txs, DEFAULT_RULE_SET, '2026-03-31');

  const summary: ReconRunSummary = {
    MATCHED: 0,
    FEE_OR_TAX_DIFFERENCE: 0,
    AMOUNT_MISMATCH: 0,
    AMBIGUOUS: 0,
    REQUIRES_REVIEW: 0,
    DUPLICATE: 0,
    MISSING_IN_BANK: 0,
    MISSING_IN_GATEWAY: 0,
    PENDING_OR_DELAYED: 0,
    NO_MATCH: 0,
    exceptions: { opened: 0, reappeared: 0, autoResolved: 0, superseded: 0, openTotal: 0 },
  };
  for (const g of engineRes.groups) {
    summary[g.outcome] = (summary[g.outcome] ?? 0) + 1;
  }

  await ownerPool.query(
    `INSERT INTO recon_runs (id, org_id, rule_set_id, engine_version, scope, as_of, input_fingerprint, status, transaction_count, summary, created_by, started_at, finished_at)
     VALUES ($1, $2, $3, $4, '{"dateFrom":null,"dateTo":null,"gatewaySourceIds":null,"bankSourceIds":null}'::jsonb, '2026-03-31', $5, 'succeeded', $6, $7::jsonb, $8, now(), now())`,
    [runId, orgId, ruleSetId, ENGINE_VERSION, inputFingerprint, txs.length, JSON.stringify(summary), userId],
  );

  const inScopeIds = txs.map((t) => t.id);
  const syncGroups: SyncExceptionGroupInput[] = [];

  await withTenant(appPool, ctx, async (client) => {
    for (let offset = 0; offset < engineRes.groups.length; offset += RECON_INSERT_CHUNK) {
      const slice = engineRes.groups.slice(offset, offset + RECON_INSERT_CHUNK);
      const groupRows = await client.query<{ id: string; group_index: number }>(
        `INSERT INTO match_groups (
           org_id, run_id, group_index, outcome, rule_id, stage, confidence_class,
           evidence, expected_minor, observed_minor, diff_minor, currency
         )
         SELECT
           $1, $2, x.group_index, x.outcome, x.rule_id, x.stage, x.confidence_class,
           x.evidence, x.expected_minor, x.observed_minor, x.diff_minor, 'INR'
         FROM jsonb_to_recordset($3::jsonb) AS x(
           group_index int, outcome text, rule_id text, stage int, confidence_class text,
           evidence jsonb, expected_minor bigint, observed_minor bigint, diff_minor bigint
         )
         RETURNING id, group_index`,
        [
          orgId,
          runId,
          JSON.stringify(
            slice.map((g, i) => ({
              group_index: offset + i,
              outcome: g.outcome,
              rule_id: g.ruleId,
              stage: g.stage,
              confidence_class: g.confidenceClass,
              evidence: g.evidence,
              expected_minor: g.expectedMinor.toString(),
              observed_minor: g.observedMinor.toString(),
              diff_minor: g.diffMinor.toString(),
            })),
          ),
        ],
      );

      const idByIndex = new Map(groupRows.rows.map((r) => [r.group_index, r.id]));
      const memberRows: Array<{ group_id: string; transaction_id: string; role: string }> = [];
      for (let i = 0; i < slice.length; i++) {
        const g = slice[i]!;
        const gid = idByIndex.get(offset + i)!;
        for (const m of g.members) {
          memberRows.push({ group_id: gid, transaction_id: m.transactionId, role: m.role });
        }
        syncGroups.push({
          id: gid,
          outcome: g.outcome,
          expectedMinor: g.expectedMinor,
          observedMinor: g.observedMinor,
          diffMinor: g.diffMinor,
          memberTxIds: g.members.map((m) => m.transactionId),
        });
      }

      await client.query(
        `INSERT INTO match_group_members (group_id, org_id, transaction_id, role)
         SELECT x.group_id, $1, x.transaction_id, x.role
         FROM jsonb_to_recordset($2::jsonb) AS x(group_id uuid, transaction_id uuid, role text)`,
        [orgId, JSON.stringify(memberRows)],
      );
    }

    const syncCounts = await syncExceptionsForRun(client, {
      orgId,
      runId,
      reviewerRequiredAboveMinor: BigInt(DEFAULT_RULE_SET.approval.reviewerRequiredAboveMinor),
      inScopeTransactionIds: inScopeIds,
      groups: syncGroups,
    });
    summary.exceptions = syncCounts;
  });

  await ownerPool.query(`UPDATE recon_runs SET summary = $2::jsonb WHERE id = $1`, [
    runId,
    JSON.stringify(summary),
  ]);

  const excRes = await ownerPool.query<{ id: string }>(
    `SELECT id FROM exceptions WHERE org_id = $1 AND status = 'open' ORDER BY id ASC LIMIT 200`,
    [orgId],
  );

  return {
    runId,
    sampleRefs: [`PAY-${prefix}-0000001`, `PAY-${prefix}-0000100`, `PAY-${prefix}-0005000`],
    exceptionIds: excRes.rows.map((r) => r.id),
  };
}

async function main(): Promise<void> {
  const cfg = getTestDbConfig();
  const ownerPool = new Pool({ connectionString: cfg.ownerTestUrl });
  const appPool = new Pool({ connectionString: cfg.appTestUrl });

  try {
    await ownerPool.query(
      'TRUNCATE ai_tool_calls, ai_messages, ai_sessions, exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
    );

    const largeOrgId = '10000000-0000-4000-8000-000000000001';
    const smallOrgId = '10000000-0000-4000-8000-000000000002';

    await ownerPool.query(
      `INSERT INTO organizations (id, name, default_currency, timezone)
       VALUES ($1, 'Large Load Org', 'INR', 'Asia/Kolkata'),
              ($2, 'Small Load Org', 'INR', 'Asia/Kolkata')`,
      [largeOrgId, smallOrgId],
    );

    const pwHash = await passwordService.hashPassword(LOAD_TEST_PASSWORD);
    const roles = ['admin', 'analyst', 'analyst', 'analyst', 'analyst', 'reviewer', 'reviewer', 'auditor', 'analyst', 'analyst'] as const;
    const users: Array<{ id: string; email: string; role: string }> = [];

    for (let i = 0; i < roles.length; i++) {
      const uid = randomUUID();
      const email = `load-${i + 1}@acme.test`;
      await ownerPool.query(
        `INSERT INTO users (id, email, display_name, password_hash, is_active) VALUES ($1, $2, $3, $4, true)`,
        [uid, email, `Load User ${i + 1}`, pwHash],
      );
      await ownerPool.query(
        `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, $3)`,
        [largeOrgId, uid, roles[i]],
      );
      if (i === 0) {
        await ownerPool.query(
          `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'admin')`,
          [smallOrgId, uid],
        );
      }
      users.push({ id: uid, email, role: roles[i]! });
    }

    const t0 = performance.now();
    const large = await seedDatasetForOrg({
      ownerPool,
      appPool,
      orgId: largeOrgId,
      userId: users[0]!.id,
      gwCount: 200_000,
      bkCount: 193_000,
      prefix: 'L',
    });
    const small = await seedDatasetForOrg({
      ownerPool,
      appPool,
      orgId: smallOrgId,
      userId: users[0]!.id,
      gwCount: 150,
      bkCount: 150,
      prefix: 'S',
    });

    // Ensure PostgreSQL planner statistics are fresh after bulk load.
    await ownerPool.query('ANALYZE');

    fs.mkdirSync(RESULTS_DIR, { recursive: true });
    const prepared = {
      largeOrgId,
      smallOrgId,
      largeRunId: large.runId,
      smallRunId: small.runId,
      transactionCountLarge: 393_000,
      users,
      sampleRefs: large.sampleRefs,
      exceptionIds: large.exceptionIds,
      preparedAtMs: Math.round(performance.now() - t0),
    };
    fs.writeFileSync(path.join(RESULTS_DIR, 'prepared.json'), JSON.stringify(prepared, null, 2));
    console.log(
      `Prepared reconly_test for load testing in ${prepared.preparedAtMs}ms (largeOrg=393,000 tx, exceptions=${large.exceptionIds.length}+).`,
    );
  } finally {
    await appPool.end();
    await ownerPool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
