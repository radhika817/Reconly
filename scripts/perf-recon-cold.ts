import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { ENGINE_VERSION, runEngine } from '@reconly/engine';
import { DEFAULT_RULE_SET, type ReconRunSummary } from '@reconly/shared';
import { Pool } from 'pg';
import { withTenant } from '../apps/api/src/db/tenant.js';
import {
  syncExceptionsForRun,
  type SyncExceptionGroupInput,
} from '../apps/api/src/modules/exceptions/exceptions.repo.js';
import {
  RECON_INSERT_CHUNK,
  loadTransactionsInScope,
} from '../apps/api/src/modules/recon/recon.repo.js';
import { getTestDbConfig } from '../apps/api/src/test/test-db.js';

const AUTOVACUUM_TABLES = [
  'raw_records',
  'transactions',
  'recon_runs',
  'match_groups',
  'match_group_members',
  'exceptions',
  'exception_events',
] as const;

async function main() {
  if (process.env.NODE_ENV === 'production') {
    console.error('Refusing to run perf:recon:cold in NODE_ENV=production');
    process.exit(1);
  }

  const cfg = getTestDbConfig();
  const ownerPool = new Pool({ connectionString: cfg.ownerTestUrl });
  const appPool = new Pool({ connectionString: cfg.appTestUrl });

  const orgId = '10000000-0000-4000-8000-000000000001';
  const userId = randomUUID();
  const gwId = randomUUID();
  const bkId = randomUUID();
  const batchGwId = randomUUID();
  const batchBkId = randomUUID();
  const runId = randomUUID();

  try {
    await ownerPool.query(
      'TRUNCATE exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
    );

    for (const tbl of AUTOVACUUM_TABLES) {
      await ownerPool.query(`ALTER TABLE ${tbl} SET (autovacuum_enabled = false)`);
    }

    await ownerPool.query(
      `INSERT INTO organizations (id, name, default_currency, timezone)
       VALUES ($1, 'Cold Scale Org', 'INR', 'Asia/Kolkata')`,
      [orgId],
    );
    await ownerPool.query(
      `INSERT INTO users (id, email, password_hash, display_name)
       VALUES ($1, 'cold@acme.test', 'hash', 'Cold Scale User')`,
      [userId],
    );
    await ownerPool.query(
      `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'analyst')`,
      [orgId, userId],
    );
    const rsRes = await ownerPool.query<{ id: string }>(
      `INSERT INTO rule_sets (org_id, version, config, config_hash, note, created_by)
       VALUES ($1, 1, $2::jsonb, $3, 'Cold v1', $4) RETURNING id`,
      [orgId, JSON.stringify(DEFAULT_RULE_SET), '0'.repeat(64), userId],
    );
    const ruleSetId = rsRes.rows[0]!.id;
    await ownerPool.query(
      `INSERT INTO data_sources (id, org_id, kind, name, created_by)
       VALUES ($1, $3, 'gateway', 'Cold GW', $4), ($2, $3, 'bank', 'Cold Bank', $4)`,
      [gwId, bkId, orgId, userId],
    );
    await ownerPool.query(
      `INSERT INTO import_batches (id, org_id, source_id, file_sha256, storage_key, original_filename, size_bytes, status, uploaded_by)
       VALUES ($1, $3, $4, $5, 'k1', 'gw.csv', 10, 'committed', $6),
              ($2, $3, $7, $8, 'k2', 'bk.csv', 10, 'committed', $6)`,
      [batchGwId, batchBkId, orgId, gwId, 'a'.repeat(64), userId, bkId, 'b'.repeat(64)],
    );

    // 100k gateway + 100k bank = 200k transactions (realistic mix: 85% matched, 10% mismatch, 5% missing)
    await ownerPool.query(
      `WITH gw_raw AS (
         INSERT INTO raw_records (org_id, source_id, batch_id, row_number, payload, row_hash)
         SELECT
           $1::uuid, $2::uuid, $3::uuid, g + 1, '{}'::jsonb,
           encode(sha256(('gw-' || g)::bytea), 'hex')
         FROM generate_series(1, 100000) AS g
         RETURNING id, row_number
       )
       INSERT INTO transactions (
         org_id, source_id, batch_id, raw_record_id, kind, direction, reference,
         amount_minor, currency, gross_minor, fee_minor, tax_minor, net_minor,
         occurred_at, occurred_at_precision, value_date
       )
       SELECT
         $1::uuid, $2::uuid, $3::uuid, id, 'payment', 'credit',
         'REF-' || lpad((row_number - 1)::text, 7, '0'),
         ((row_number % 500) + 10) * 1000, 'INR',
         ((row_number % 500) + 10) * 1000,
         CASE WHEN (row_number - 1) BETWEEN 90001 AND 95000 THEN 100 ELSE 0 END,
         0,
         ((row_number % 500) + 10) * 1000 - CASE WHEN (row_number - 1) BETWEEN 90001 AND 95000 THEN 100 ELSE 0 END,
         '2026-03-10T10:00:00Z'::timestamptz + ((row_number % 1000) || ' seconds')::interval,
         'datetime', '2026-03-10'::date
       FROM gw_raw`,
      [orgId, gwId, batchGwId],
    );

    await ownerPool.query(
      `WITH bk_raw AS (
         INSERT INTO raw_records (org_id, source_id, batch_id, row_number, payload, row_hash)
         SELECT
           $1::uuid, $2::uuid, $3::uuid, g + 1, '{}'::jsonb,
           encode(sha256(('bk-' || g)::bytea), 'hex')
         FROM generate_series(1, 100000) AS g
         RETURNING id, row_number
       )
       INSERT INTO transactions (
         org_id, source_id, batch_id, raw_record_id, kind, direction, reference,
         amount_minor, currency, gross_minor, fee_minor, tax_minor, net_minor,
         occurred_at, occurred_at_precision, value_date
       )
       SELECT
         $1::uuid, $2::uuid, $3::uuid, id, 'bank_credit', 'credit',
         CASE
           WHEN (row_number - 1) > 95000 THEN 'BKONLY-' || lpad((row_number - 1)::text, 7, '0')
           ELSE 'REF-' || lpad((row_number - 1)::text, 7, '0')
         END,
         CASE
           WHEN (row_number - 1) BETWEEN 85001 AND 90000 THEN ((row_number % 500) + 10) * 1000 - 500
           WHEN (row_number - 1) BETWEEN 90001 AND 95000 THEN ((row_number % 500) + 10) * 1000 - 50
           WHEN (row_number - 1) > 95000 THEN 9000000 + row_number
           ELSE ((row_number % 500) + 10) * 1000
         END,
         'INR',
         NULL, NULL, NULL, NULL,
         '2026-03-10T12:00:00Z'::timestamptz + ((row_number % 1000) || ' seconds')::interval,
         'datetime', '2026-03-10'::date
       FROM bk_raw`,
      [orgId, bkId, batchBkId],
    );

    await ownerPool.query(
      `INSERT INTO recon_runs (id, org_id, rule_set_id, engine_version, scope, as_of, status, created_by)
       VALUES ($1, $2, $3, $4, '{"dateFrom":null,"dateTo":null,"gatewaySourceIds":null,"bankSourceIds":null}'::jsonb, '2026-03-31', 'running', $5)`,
      [runId, orgId, ruleSetId, ENGINE_VERSION, userId],
    );

    const ctx = { orgId, userId, role: 'analyst' as const };
    const scope = { dateFrom: null, dateTo: null, gatewaySourceIds: null, bankSourceIds: null };

    const t0 = performance.now();
    const { transactions, inputFingerprint } = await loadTransactionsInScope(
      appPool,
      ctx,
      scope,
      { ruleSetConfigHash: '0'.repeat(64), engineVersion: ENGINE_VERSION, asOf: '2026-03-31' },
    );
    const t1 = performance.now();

    const engineRes = runEngine(transactions, DEFAULT_RULE_SET, '2026-03-31');
    const t2 = performance.now();

    let tWriteDone = t2;
    let tSyncDone = t2;
    let excCounts: unknown = null;

    await withTenant(appPool, ctx, async (client) => {
      await client.query(
        `UPDATE recon_runs
         SET status = 'succeeded',
             input_fingerprint = $3,
             transaction_count = $4,
             summary = $5::jsonb,
             finished_at = now()
         WHERE org_id = $1 AND id = $2`,
        [
          orgId,
          runId,
          inputFingerprint,
          String(transactions.length),
          JSON.stringify(engineRes.summary satisfies ReconRunSummary),
        ],
      );

      const groupsWithIds: SyncExceptionGroupInput[] = [];
      for (let offset = 0; offset < engineRes.groups.length; offset += RECON_INSERT_CHUNK) {
        const chunk = engineRes.groups.slice(offset, offset + RECON_INSERT_CHUNK);
        const insertedGroups = await client.query<{ id: string; group_index: number }>(
          `INSERT INTO match_groups (
             org_id, run_id, group_index, outcome, rule_id, stage,
             confidence_class, currency, evidence, expected_minor, observed_minor, diff_minor
           )
           SELECT
             $1::uuid, $2::uuid, t.group_index, t.outcome, t.rule_id, t.stage,
             t.confidence_class, 'INR', t.evidence, t.expected_minor, t.observed_minor, t.diff_minor
           FROM UNNEST($3::int[], $4::text[], $5::text[], $6::int[], $7::text[], $8::jsonb[], $9::bigint[], $10::bigint[], $11::bigint[])
           AS t(group_index, outcome, rule_id, stage, confidence_class, evidence, expected_minor, observed_minor, diff_minor)
           RETURNING id, group_index`,
          [
            orgId,
            runId,
            chunk.map((_, idx) => offset + idx),
            chunk.map((g) => g.outcome),
            chunk.map((g) => g.ruleId),
            chunk.map((g) => g.stage),
            chunk.map((g) => g.confidenceClass),
            chunk.map((g) => JSON.stringify(g.evidence)),
            chunk.map((g) => g.expectedMinor.toString()),
            chunk.map((g) => g.observedMinor.toString()),
            chunk.map((g) => g.diffMinor.toString()),
          ],
        );
        const byIdx = new Map<number, string>();
        for (const r of insertedGroups.rows) byIdx.set(r.group_index, r.id);
        const gIds: string[] = [];
        const tIds: string[] = [];
        const roles: string[] = [];
        for (let i = 0; i < chunk.length; i++) {
          const gid = byIdx.get(offset + i)!;
          const g = chunk[i]!;
          groupsWithIds.push({
            id: gid,
            outcome: g.outcome,
            expectedMinor: g.expectedMinor,
            observedMinor: g.observedMinor,
            diffMinor: g.diffMinor,
            memberTxIds: g.members.map((m) => m.transactionId),
          });
          for (const m of g.members) {
            gIds.push(gid);
            tIds.push(m.transactionId);
            roles.push(m.role);
          }
        }
        for (let mOff = 0; mOff < gIds.length; mOff += RECON_INSERT_CHUNK) {
          await client.query(
            `INSERT INTO match_group_members (group_id, org_id, transaction_id, role)
             SELECT t.group_id, $1::uuid, t.transaction_id, t.role
             FROM UNNEST($2::uuid[], $3::uuid[], $4::text[]) AS t(group_id, transaction_id, role)`,
            [
              orgId,
              gIds.slice(mOff, mOff + RECON_INSERT_CHUNK),
              tIds.slice(mOff, mOff + RECON_INSERT_CHUNK),
              roles.slice(mOff, mOff + RECON_INSERT_CHUNK),
            ],
          );
        }
      }
      tWriteDone = performance.now();

      excCounts = await syncExceptionsForRun(client, {
        orgId,
        runId,
        groups: groupsWithIds,
        inScopeTxIds: new Set(transactions.map((t) => t.id)),
      });
      tSyncDone = performance.now();
    });

    const totalMs = Math.round(tSyncDone - t0);
    const rssMiB = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
    console.log(
      JSON.stringify(
        {
          transactions: transactions.length,
          groups: engineRes.groups.length,
          loadMs: Math.round(t1 - t0),
          engineMs: Math.round(t2 - t1),
          writeMs: Math.round(tWriteDone - t2),
          exceptionSyncMs: Math.round(tSyncDone - tWriteDone),
          totalMs,
          rssMiB,
          exceptions: excCounts,
        },
        null,
        2,
      ),
    );

    if (totalMs > 120_000) {
      throw new Error(`Cold recon run exceeded 120s budget (${totalMs} ms)`);
    }
  } finally {
    await ownerPool
      .query(
        'TRUNCATE exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
      )
      .catch(() => undefined);
    for (const tbl of AUTOVACUUM_TABLES) {
      await ownerPool.query(`ALTER TABLE ${tbl} SET (autovacuum_enabled = true)`).catch(() => undefined);
    }
    await appPool.end();
    await ownerPool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

