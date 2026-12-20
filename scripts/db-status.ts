import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Client } from 'pg';

dotenv.config({ path: fileURLToPath(new URL('../.env', import.meta.url)), override: true });

async function main(): Promise<void> {
  const migrationUrl = process.env.MIGRATION_DATABASE_URL;
  if (!migrationUrl) {
    throw new Error('MIGRATION_DATABASE_URL is required');
  }

  const migrationsDir = resolve(fileURLToPath(new URL('../database/migrations', import.meta.url)));
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const client = new Client({ connectionString: migrationUrl });
  await client.connect();

  try {
    const tableCheck = await client.query<{ exists: boolean }>(
      `SELECT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'pgmigrations'
      ) AS exists`,
    );

    const applied = new Set<string>();
    if (tableCheck.rows[0]?.exists) {
      const res = await client.query<{ name: string }>('SELECT name FROM pgmigrations ORDER BY id');
      for (const row of res.rows) {
        applied.add(row.name);
      }
    }

    for (const file of files) {
      const name = file.replace(/\.sql$/, '');
      const status = applied.has(name) || applied.has(file) ? 'applied' : 'pending';
      console.log(`[${status}] ${file}`);
    }
  } finally {
    await client.end();
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : 'Unable to check migration status';
  console.error(message);
  process.exit(1);
});

