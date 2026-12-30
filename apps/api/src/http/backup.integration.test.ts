import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getTestDbConfig } from '../test/test-db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../..');

describe('backup and restore drill integration (reconly_test)', () => {
  const cfg = getTestDbConfig();
  let ownerPool: Pool;
  let backupDir: string;

  beforeAll(async () => {
    ownerPool = new Pool({ connectionString: cfg.ownerTestUrl });
    backupDir = mkdtempSync(path.join(os.tmpdir(), 'reconly-bkp-int-'));
    await ownerPool.query(
      'TRUNCATE ai_tool_calls, ai_messages, ai_sessions, exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations',
    );
    await ownerPool.query(
      `INSERT INTO organizations (id, name, default_currency, timezone)
       VALUES ('10000000-0000-4000-8000-000000000001', 'Backup Drill Org', 'INR', 'Asia/Kolkata')`,
    );
  });

  afterAll(async () => {
    await ownerPool.end();
    rmSync(backupDir, { recursive: true, force: true });
  });

  it('dumps reconly_test, restores into a scratch _test database, verifies counts/RLS/grants, and drops scratch DB', () => {
    const tsxBin = path.join(REPO_ROOT, 'node_modules/.bin/tsx');
    const env = {
      ...process.env,
      BACKUPS_DIR: backupDir,
      TEST_MIGRATION_DATABASE_URL: cfg.ownerTestUrl,
      APP_DB_PASSWORD: cfg.appPassword,
    };

    const createOut = execFileSync(
      tsxBin,
      ['scripts/backup/create.ts', '--database-url-env', 'TEST_MIGRATION_DATABASE_URL'],
      { cwd: REPO_ROOT, env, encoding: 'utf8' },
    );
    const meta = JSON.parse(createOut) as { dumpFile: string; database: string };
    expect(meta.database).toBe('reconly_test');

    const dumpFiles = readdirSync(backupDir).filter((f) => f.endsWith('.dump'));
    expect(dumpFiles).toHaveLength(1);
    const dumpPath = path.join(backupDir, dumpFiles[0]!);

    const restoreOut = execFileSync(
      tsxBin,
      [
        'scripts/backup/restore-test.ts',
        '--dump',
        dumpPath,
        '--database-url-env',
        'TEST_MIGRATION_DATABASE_URL',
      ],
      { cwd: REPO_ROOT, env, encoding: 'utf8' },
    );
    expect(restoreOut).toContain('[PASS] dump_sha256');
    expect(restoreOut).toContain('[PASS] migrations_match');
    expect(restoreOut).toContain('[PASS] table_row_counts');
    expect(restoreOut).toContain('[PASS] forced_rls_enforced');
    expect(restoreOut).toContain('[PASS] append_only_grants');
  }, 30_000);
});
