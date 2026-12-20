import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Client } from 'pg';

dotenv.config({ path: fileURLToPath(new URL('../.env', import.meta.url)), override: true });

const APP_ROLE = 'reconly_app';

export async function bootstrapDatabase(
  migrationDatabaseUrl: string,
  appDbPassword: string,
): Promise<void> {
  if (!migrationDatabaseUrl) {
    throw new Error('MIGRATION_DATABASE_URL is required');
  }
  if (!appDbPassword) {
    throw new Error('APP_DB_PASSWORD is required');
  }

  const client = new Client({ connectionString: migrationDatabaseUrl });
  await client.connect();

  try {
    const escapedPassword = client.escapeLiteral(appDbPassword);

    const roleCheck = await client.query<{ exists: boolean }>(
      'SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname = $1) AS exists',
      [APP_ROLE],
    );

    const exists = roleCheck.rows[0]?.exists ?? false;
    if (exists) {
      await client.query(
        `ALTER ROLE ${APP_ROLE} WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD ${escapedPassword}`,
      );
      console.log(`Updated role "${APP_ROLE}".`);
    } else {
      await client.query(
        `CREATE ROLE ${APP_ROLE} WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD ${escapedPassword}`,
      );
      console.log(`Created role "${APP_ROLE}".`);
    }

    const dbRes = await client.query<{ current_db: string }>('SELECT current_database() AS current_db');
    const dbName = dbRes.rows[0]?.current_db;
    if (!dbName) {
      throw new Error('Unable to determine current database name');
    }

    const escapedDb = client.escapeIdentifier(dbName);
    await client.query(`GRANT CONNECT ON DATABASE ${escapedDb} TO ${APP_ROLE}`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${APP_ROLE}`);
    console.log(`Granted CONNECT on ${dbName} and USAGE on schema public to "${APP_ROLE}".`);
  } finally {
    await client.end();
  }
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const migrationUrl = process.env.MIGRATION_DATABASE_URL ?? '';
  const appPassword = process.env.APP_DB_PASSWORD ?? '';
  bootstrapDatabase(migrationUrl, appPassword).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : 'Database bootstrap failed';
    console.error(message);
    process.exit(1);
  });
}

