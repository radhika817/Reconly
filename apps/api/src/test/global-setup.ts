import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { getTestDbConfig } from './test-db.js';

export async function setup(): Promise<void> {
  const cfg = getTestDbConfig();

  // 1. Ensure reconly_test database exists using the owner admin connection
  const adminClient = new Client({ connectionString: cfg.ownerAdminUrl });
  try {
    await adminClient.connect();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Integration tests require PostgreSQL to be running (${cfg.ownerAdminUrl}): ${msg}`,
    );
  }

  try {
    const existsRes = await adminClient.query<{ exists: boolean }>(
      'SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname = $1) AS exists',
      [cfg.testDbName],
    );
    if (!existsRes.rows[0]?.exists) {
      await adminClient.query(`CREATE DATABASE ${adminClient.escapeIdentifier(cfg.testDbName)}`);
    }
  } finally {
    await adminClient.end();
  }

  // 2. Bootstrap reconly_app role on reconly_test
  const rootDir = resolve(fileURLToPath(new URL('../../../..', import.meta.url)));
  execFileSync('npx', ['tsx', 'scripts/db-bootstrap.ts'], {
    cwd: rootDir,
    env: {
      ...process.env,
      MIGRATION_DATABASE_URL: cfg.ownerTestUrl,
      APP_DB_PASSWORD: cfg.appPassword,
    },
    stdio: 'pipe',
  });

  // 3. Run forward-only SQL migrations on reconly_test
  execFileSync(
    'npx',
    [
      'node-pg-migrate',
      'up',
      '--migrations-dir',
      'database/migrations',
      '--database-url-var',
      'MIGRATION_DATABASE_URL',
    ],
    {
      cwd: rootDir,
      env: {
        ...process.env,
        MIGRATION_DATABASE_URL: cfg.ownerTestUrl,
      },
      stdio: 'pipe',
    },
  );
}

