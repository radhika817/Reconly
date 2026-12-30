import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { formatBackupTimestamp, sha256File, type BackupSidecar } from './lib.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');

export async function createBackup(opts: {
  databaseUrl: string;
  backupsDir?: string;
  withStorage?: boolean;
  storageDir?: string;
}): Promise<{ dumpPath: string; sidecarPath: string; sidecar: BackupSidecar }> {
  const backupsDir = path.resolve(
    opts.backupsDir ?? process.env.BACKUPS_DIR ?? path.join(REPO_ROOT, 'backups'),
  );
  fs.mkdirSync(backupsDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(backupsDir, 0o700);

  const parsed = new URL(opts.databaseUrl);
  const dbName = parsed.pathname.replace(/^\//, '');
  if (!dbName) {
    throw new Error('Database URL must include a database name');
  }

  const stamp = formatBackupTimestamp(new Date());
  const stem = `reconly-${dbName}-${stamp}`;
  const dumpFile = `${stem}.dump`;
  const dumpPath = path.join(backupsDir, dumpFile);
  const sidecarPath = path.join(backupsDir, `${stem}.json`);

  if (fs.existsSync(dumpPath) || fs.existsSync(sidecarPath)) {
    throw new Error(`Refusing to overwrite existing backup: ${dumpPath}`);
  }

  const pgEnv = {
    ...process.env,
    PGPASSWORD: decodeURIComponent(parsed.password || ''),
  };
  const pgArgs = [
    '-h',
    parsed.hostname,
    '-p',
    parsed.port || '5432',
    '-U',
    decodeURIComponent(parsed.username),
    '-d',
    dbName,
    '-Fc',
    '-f',
    dumpPath,
  ];

  let method = 'docker compose exec pg_dump';
  try {
    const dumpBytes = execFileSync(
      'docker',
      [
        'compose',
        'exec',
        '-T',
        '-e',
        `PGPASSWORD=${decodeURIComponent(parsed.password || '')}`,
        'postgres',
        'pg_dump',
        '-U',
        decodeURIComponent(parsed.username),
        '-d',
        dbName,
        '-Fc',
      ],
      { cwd: REPO_ROOT, maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    fs.writeFileSync(dumpPath, dumpBytes, { mode: 0o600 });
  } catch {
    method = 'local pg_dump';
    execFileSync('pg_dump', pgArgs, { env: pgEnv, stdio: 'pipe' });
  }
  fs.chmodSync(dumpPath, 0o600);

  const pool = new Pool({ connectionString: opts.databaseUrl });
  try {
    const migRes = await pool.query<{ name: string }>(
      'SELECT name FROM pgmigrations ORDER BY id ASC',
    );
    const tblRes = await pool.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename ASC`,
    );
    const tableRowCounts: Record<string, number> = {};
    for (const row of tblRes.rows) {
      const cRes = await pool.query<{ c: number }>(
        `SELECT count(*)::int AS c FROM public."${row.tablename.replace(/"/g, '""')}"`,
      );
      tableRowCounts[row.tablename] = cRes.rows[0]?.c ?? 0;
    }

    const dumpStat = fs.statSync(dumpPath);
    const dumpSha = await sha256File(dumpPath);

    const sidecar: BackupSidecar = {
      version: 1,
      database: dbName,
      createdAt: new Date().toISOString(),
      method,
      dumpFile,
      sizeBytes: dumpStat.size,
      sha256: dumpSha,
      migrations: migRes.rows.map((r) => r.name),
      tableRowCounts,
    };

    if (opts.withStorage) {
      const storageDir = path.resolve(opts.storageDir ?? process.env.STORAGE_DIR ?? './.storage');
      const archiveFile = `${stem}-storage.tar.gz`;
      const archivePath = path.join(backupsDir, archiveFile);
      const targets = ['imports', 'exports'].filter((d) =>
        fs.existsSync(path.join(storageDir, d)),
      );
      if (targets.length > 0) {
        execFileSync('tar', ['-czf', archivePath, '-C', storageDir, ...targets], {
          stdio: 'pipe',
        });
        fs.chmodSync(archivePath, 0o600);
        sidecar.storageArchive = {
          file: archiveFile,
          sizeBytes: fs.statSync(archivePath).size,
          sha256: await sha256File(archivePath),
        };
      }
    }

    fs.writeFileSync(sidecarPath, `${JSON.stringify(sidecar, null, 2)}\n`, { mode: 0o600 });
    fs.chmodSync(sidecarPath, 0o600);
    return { dumpPath, sidecarPath, sidecar };
  } finally {
    await pool.end();
  }
}

async function main(): Promise<void> {
  const withStorage = process.argv.includes('--with-storage');
  const urlFlagIdx = process.argv.indexOf('--database-url-env');
  const envVarName =
    urlFlagIdx !== -1 && process.argv[urlFlagIdx + 1]
      ? process.argv[urlFlagIdx + 1]!
      : 'MIGRATION_DATABASE_URL';
  const databaseUrl = process.env[envVarName];
  if (!databaseUrl) {
    throw new Error(`Environment variable ${envVarName} is not set`);
  }

  const res = await createBackup({ databaseUrl, withStorage });
  console.log(
    JSON.stringify(
      {
        dumpFile: res.sidecar.dumpFile,
        database: res.sidecar.database,
        method: res.sidecar.method,
        sizeBytes: res.sidecar.sizeBytes,
        sha256: res.sidecar.sha256,
        migrationsCount: res.sidecar.migrations.length,
        tablesCount: Object.keys(res.sidecar.tableRowCounts).length,
        storageArchive: res.sidecar.storageArchive ?? null,
      },
      null,
      2,
    ),
  );
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
