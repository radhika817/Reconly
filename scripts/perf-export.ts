import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { handleExportsGenerateJob } from '../apps/api/src/modules/exports/exports.job.js';
import type { JobHandlerContext } from '../apps/api/src/modules/jobs/jobs.registry.js';
import { LocalFileStore } from '../apps/api/src/storage/file-store.js';
import { getTestDbConfig } from '../apps/api/src/test/test-db.js';

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to run perf-export in NODE_ENV=production');
  process.exit(1);
}

async function seedTransactions(ownerPool: Pool, orgId: string, userId: string, sourceId: string, batchId: string, rawId: string, count: number): Promise<void> {
  const BATCH_SIZE = 10_000;
  for (let offset = 0; offset < count; offset += BATCH_SIZE) {
    const n = Math.min(BATCH_SIZE, count - offset);
    await ownerPool.query(
      `INSERT INTO transactions (
         id, org_id, source_id, batch_id, raw_record_id, kind, direction,
         external_id, reference, amount_minor, currency, gross_minor, fee_minor, tax_minor, net_minor,
         occurred_at, occurred_at_precision, value_date, description, status
       )
       SELECT
         gen_random_uuid(),
         $1::uuid,
         $2::uuid,
         $3::uuid,
         $4::uuid,
         'payment',
         'credit',
         'EXT-' || ($5::int + gs),
         'PAY-' || lpad(($5::int + gs)::text, 8, '0'),
         10000 + (($5::int + gs) % 5000),
         'INR',
         10000 + (($5::int + gs) % 5000),
         200,
         36,
         9764 + (($5::int + gs) % 5000),
         '2026-03-20T10:00:00Z'::timestamptz + (($5::int + gs) * interval '1 second'),
         'datetime',
         '2026-03-20'::date,
         'Perf export row',
         'captured'
       FROM generate_series(1, $6::int) AS gs`,
      [orgId, sourceId, batchId, rawId, offset, n],
    );
  }
}

async function measureExport(
  ownerPool: Pool,
  appPool: Pool,
  fileStore: LocalFileStore,
  orgId: string,
  userId: string,
  rowCount: number,
): Promise<{ rows: number; durationMs: number; peakRssMb: number; peakHeapMb: number }> {
  const exportId = randomUUID();
  await ownerPool.query(
    `INSERT INTO exports (id, org_id, kind, params, status, filename, created_by)
     VALUES ($1, $2, 'transactions', '{}'::jsonb, 'queued', 'perf-export.csv', $3)`,
    [exportId, orgId, userId],
  );

  const jobCtx: JobHandlerContext = {
    ctx: { orgId, userId, role: 'admin' },
    job: {
      id: randomUUID(),
      type: 'exports.generate',
      status: 'running',
      requestId: randomUUID(),
      orgId,
      createdBy: userId,
    } as unknown as JobHandlerContext['job'],
    setProgress: async () => undefined,
    isCancelled: async () => false,
  };

  let peakRss = process.memoryUsage().rss;
  let peakHeap = process.memoryUsage().heapUsed;
  const timer = setInterval(() => {
    const m = process.memoryUsage();
    if (m.rss > peakRss) peakRss = m.rss;
    if (m.heapUsed > peakHeap) peakHeap = m.heapUsed;
  }, 250);

  const started = performance.now();
  try {
    await handleExportsGenerateJob(
      jobCtx,
      { orgId, userId, exportId },
      { pool: appPool, fileStore, exportTtlHours: 24, exportMaxRows: 1_000_000 },
    );
  } finally {
    clearInterval(timer);
  }
  const durationMs = Math.round(performance.now() - started);
  const mEnd = process.memoryUsage();
  if (mEnd.rss > peakRss) peakRss = mEnd.rss;
  if (mEnd.heapUsed > peakHeap) peakHeap = mEnd.heapUsed;

  return {
    rows: rowCount,
    durationMs,
    peakRssMb: Number((peakRss / (1024 * 1024)).toFixed(1)),
    peakHeapMb: Number((peakHeap / (1024 * 1024)).toFixed(1)),
  };
}

async function main(): Promise<void> {
  const cfg = getTestDbConfig();
  const ownerPool = new Pool({ connectionString: cfg.ownerTestUrl });
  const appPool = new Pool({ connectionString: cfg.appTestUrl });
  const storageRoot = await mkdtemp(path.join(os.tmpdir(), 'reconly-perf-export-'));
  const fileStore = new LocalFileStore(storageRoot);

  try {
    const sizes = [100_000, 200_000, 400_000];
    const results: Array<{ rows: number; durationMs: number; peakRssMb: number; peakHeapMb: number }> = [];

    for (const size of sizes) {
      await ownerPool.query(
        'TRUNCATE ai_tool_calls, ai_messages, ai_sessions, exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
      );
      const orgId = randomUUID();
      const userId = randomUUID();
      const sourceId = randomUUID();
      const batchId = randomUUID();
      const rawId = randomUUID();

      await ownerPool.query(
        `INSERT INTO organizations (id, name, default_currency, timezone) VALUES ($1, 'Perf Export Org', 'INR', 'Asia/Kolkata')`,
        [orgId],
      );
      await ownerPool.query(
        `INSERT INTO users (id, email, display_name, password_hash, is_active) VALUES ($1, 'perf@export.test', 'Perf User', 'hash', true)`,
        [userId],
      );
      await ownerPool.query(
        `INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'admin')`,
        [orgId, userId],
      );
      await ownerPool.query(
        `INSERT INTO data_sources (id, org_id, kind, name, created_by) VALUES ($1, $2, 'gateway', 'Perf Gateway', $3)`,
        [sourceId, orgId, userId],
      );
      await ownerPool.query(
        `INSERT INTO import_batches (id, org_id, source_id, original_filename, storage_key, size_bytes, file_sha256, status, uploaded_by)
         VALUES ($1, $2, $3, 'perf.csv', 'imports/perf', 100, $4, 'committed', $5)`,
        [batchId, orgId, sourceId, 'a'.repeat(64), userId],
      );
      await ownerPool.query(
        `INSERT INTO raw_records (id, org_id, source_id, batch_id, row_number, payload, row_hash)
         VALUES ($1, $2, $3, $4, 2, '{}'::jsonb, $5)`,
        [rawId, orgId, sourceId, batchId, 'b'.repeat(64)],
      );

      await seedTransactions(ownerPool, orgId, userId, sourceId, batchId, rawId, size);
      if (global.gc) global.gc();

      const res = await measureExport(ownerPool, appPool, fileStore, orgId, userId, size);
      results.push(res);
      console.log(`EXPORT_PERF|rows=${res.rows}|durationMs=${res.durationMs}|peakRssMb=${res.peakRssMb}|peakHeapMb=${res.peakHeapMb}`);
    }
  } finally {
    await appPool.end();
    await ownerPool.end();
    await rm(storageRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
