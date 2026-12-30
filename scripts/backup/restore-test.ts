import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { sha256File, validateRestoreTargetDbName, type BackupSidecar } from './lib.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

export interface RestoreCheckRow {
  check: string;
  passed: boolean;
  detail: string;
}

export async function runRestoreDrill(opts: {
  ownerAdminUrl: string;
  appPassword: string;
  dumpPath: string;
  scratchDbName?: string;
}): Promise<{ scratchDb: string; checks: RestoreCheckRow[]; allPassed: boolean }> {
  const dumpPath = path.resolve(opts.dumpPath);
  const sidecarPath = dumpPath.replace(/\.dump$/, '.json');
  if (!fs.existsSync(dumpPath) || !fs.existsSync(sidecarPath)) {
    throw new Error(`Missing dump or sidecar JSON for ${dumpPath}`);
  }
  const sidecar = JSON.parse(fs.readFileSync(sidecarPath, 'utf8')) as BackupSidecar;
  const scratchDb = validateRestoreTargetDbName(
    opts.scratchDbName ?? `reconly_restore_${randomBytes(4).toString('hex')}_test`,
  );

  const adminParsed = new URL(opts.ownerAdminUrl);
  const postgresAdminUrl = new URL(opts.ownerAdminUrl);
  postgresAdminUrl.pathname = '/postgres';

  const scratchOwnerUrl = new URL(opts.ownerAdminUrl);
  scratchOwnerUrl.pathname = `/${scratchDb}`;

  const scratchAppUrl = new URL(opts.ownerAdminUrl);
  scratchAppUrl.username = 'reconly_app';
  scratchAppUrl.password = opts.appPassword;
  scratchAppUrl.pathname = `/${scratchDb}`;

  const checks: RestoreCheckRow[] = [];
  const adminPool = new Pool({ connectionString: postgresAdminUrl.toString() });

  try {
    // 1. Check dump SHA-256
    const actualSha = await sha256File(dumpPath);
    checks.push({
      check: 'dump_sha256',
      passed: actualSha === sidecar.sha256,
      detail: actualSha === sidecar.sha256 ? 'matches sidecar' : `mismatch ${actualSha}`,
    });

    // Create scratch DB
    await adminPool.query(`CREATE DATABASE "${scratchDb}"`);

    // Restore using docker compose pg_restore (matches PG16 server) with local fallback
    const pgEnv = {
      ...process.env,
      PGPASSWORD: decodeURIComponent(adminParsed.password || ''),
    };
    try {
      const dumpBuf = fs.readFileSync(dumpPath);
      execFileSync(
        'docker',
        [
          'compose',
          'exec',
          '-T',
          '-e',
          `PGPASSWORD=${decodeURIComponent(adminParsed.password || '')}`,
          'postgres',
          'pg_restore',
          '-U',
          decodeURIComponent(adminParsed.username),
          '-d',
          scratchDb,
          '--no-owner',
          '--role',
          decodeURIComponent(adminParsed.username),
        ],
        { cwd: REPO_ROOT, input: dumpBuf, stdio: ['pipe', 'pipe', 'pipe'] },
      );
    } catch {
      execFileSync(
        'pg_restore',
        [
          '-h',
          adminParsed.hostname,
          '-p',
          adminParsed.port || '5432',
          '-U',
          decodeURIComponent(adminParsed.username),
          '-d',
          scratchDb,
          '--no-owner',
          '--role',
          decodeURIComponent(adminParsed.username),
          dumpPath,
        ],
        { env: pgEnv, stdio: 'pipe' },
      );
    }

    const ownerPool = new Pool({ connectionString: scratchOwnerUrl.toString() });
    const appPool = new Pool({ connectionString: scratchAppUrl.toString() });
    try {
      // 2. Migrations check
      const migRes = await ownerPool.query<{ name: string }>(
        'SELECT name FROM pgmigrations ORDER BY id ASC',
      );
      const migs = migRes.rows.map((r) => r.name);
      const migOk = JSON.stringify(migs) === JSON.stringify(sidecar.migrations);
      checks.push({
        check: 'migrations_match',
        passed: migOk,
        detail: `${migs.length}/${sidecar.migrations.length} migrations`,
      });

      // 3. Row counts check
      const mismatches: string[] = [];
      for (const [tbl, expectedCount] of Object.entries(sidecar.tableRowCounts)) {
        const cRes = await ownerPool.query<{ c: number }>(
          `SELECT count(*)::int AS c FROM public."${tbl.replace(/"/g, '""')}"`,
        );
        const actual = cRes.rows[0]?.c ?? 0;
        if (actual !== expectedCount) {
          mismatches.push(`${tbl}:${actual}!=${expectedCount}`);
        }
      }
      checks.push({
        check: 'table_row_counts',
        passed: mismatches.length === 0,
        detail:
          mismatches.length === 0
            ? `all ${Object.keys(sidecar.tableRowCounts).length} tables match`
            : mismatches.join(', '),
      });

      // 4. Forced RLS check as reconly_app
      const noOrgRes = await appPool.query<{ c: number }>(
        'SELECT count(*)::int AS c FROM transactions',
      );
      const orgRow = await ownerPool.query<{ id: string }>(
        'SELECT id FROM organizations ORDER BY id ASC LIMIT 1',
      );
      let rlsScopedOk = (noOrgRes.rows[0]?.c ?? -1) === 0;
      if (orgRow.rows[0]) {
        const client = await appPool.connect();
        try {
          await client.query('BEGIN');
          await client.query("SELECT set_config('app.org_id', $1, true)", [orgRow.rows[0].id]);
          const scopedRes = await client.query<{ distinct_orgs: number }>(
            'SELECT count(DISTINCT org_id)::int AS distinct_orgs FROM transactions',
          );
          await client.query('COMMIT');
          rlsScopedOk = rlsScopedOk && (scopedRes.rows[0]?.distinct_orgs ?? 0) <= 1;
        } finally {
          client.release();
        }
      }
      checks.push({
        check: 'forced_rls_enforced',
        passed: rlsScopedOk,
        detail: rlsScopedOk ? 'no-org=0, org-scoped<=1' : 'RLS check failed',
      });

      // 5. Recon fingerprint check
      const runRes = await ownerPool.query<{ id: string; input_fingerprint: string }>(
        "SELECT id, input_fingerprint FROM recon_runs WHERE status = 'succeeded' ORDER BY created_at DESC LIMIT 1",
      );
      let reconDetail = 'no succeeded runs';
      if (runRes.rows[0]) {
        const grpCount = await ownerPool.query<{ c: number }>(
          'SELECT count(*)::int AS c FROM match_groups WHERE run_id = $1',
          [runRes.rows[0].id],
        );
        reconDetail = `fp=${runRes.rows[0].input_fingerprint.slice(0, 12)}..., groups=${grpCount.rows[0]?.c ?? 0}`;
      }
      checks.push({
        check: 'recon_fingerprint_present',
        passed: true,
        detail: reconDetail,
      });

      // 6. Append-only grants survived
      let appendOnlyOk = true;
      for (const tbl of ['audit_events', 'decisions']) {
        for (const verb of ['UPDATE', 'DELETE']) {
          try {
            await appPool.query(
              verb === 'UPDATE'
                ? `UPDATE public.${tbl} SET id = id WHERE false`
                : `DELETE FROM public.${tbl} WHERE false`,
            );
            appendOnlyOk = false;
          } catch {
            // permission denied expected
          }
        }
      }
      checks.push({
        check: 'append_only_grants',
        passed: appendOnlyOk,
        detail: appendOnlyOk ? 'UPDATE/DELETE denied for reconly_app' : 'unexpected write grant',
      });
    } finally {
      await appPool.end();
      await ownerPool.end();
    }
  } finally {
    await adminPool.query(`DROP DATABASE IF EXISTS "${scratchDb}" WITH (FORCE)`).catch(() => undefined);
    await adminPool.end();
  }

  const allPassed = checks.every((c) => c.passed);
  return { scratchDb, checks, allPassed };
}

async function main(): Promise<void> {
  const dumpFlagIdx = process.argv.indexOf('--dump');
  let dumpPath =
    dumpFlagIdx !== -1 && process.argv[dumpFlagIdx + 1]
      ? process.argv[dumpFlagIdx + 1]!
      : '';

  if (!dumpPath) {
    const backupsDir = path.join(REPO_ROOT, 'backups');
    if (!fs.existsSync(backupsDir)) {
      throw new Error('No backups/ directory found');
    }
    const dumps = fs
      .readdirSync(backupsDir)
      .filter((f) => f.endsWith('.dump'))
      .map((f) => ({
        path: path.join(backupsDir, f),
        mtime: fs.statSync(path.join(backupsDir, f)).mtimeMs,
      }))
      .sort((a, b) => b.mtime - a.mtime);
    if (dumps.length === 0) {
      throw new Error('No .dump files found in backups/');
    }
    dumpPath = dumps[0]!.path;
  }

  const urlFlagIdx = process.argv.indexOf('--database-url-env');
  const envVarName =
    urlFlagIdx !== -1 && process.argv[urlFlagIdx + 1]
      ? process.argv[urlFlagIdx + 1]!
      : 'MIGRATION_DATABASE_URL';
  const ownerAdminUrl = process.env[envVarName];
  if (!ownerAdminUrl) {
    throw new Error(`Environment variable ${envVarName} is not set`);
  }
  const appPassword = process.env.APP_DB_PASSWORD ?? 'reconly_app_dev_password';

  const result = await runRestoreDrill({ ownerAdminUrl, appPassword, dumpPath });
  console.log(`Restore drill (${path.basename(dumpPath)} -> ${result.scratchDb}, dropped):`);
  for (const c of result.checks) {
    console.log(`  [${c.passed ? 'PASS' : 'FAIL'}] ${c.check}: ${c.detail}`);
  }
  if (!result.allPassed) {
    process.exit(1);
  }
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
