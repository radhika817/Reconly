import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

dotenv.config({ path: fileURLToPath(new URL('../../../../.env', import.meta.url)), override: true });

export interface TestDbConfig {
  ownerAdminUrl: string;
  ownerTestUrl: string;
  appTestUrl: string;
  testDbName: string;
  appPassword: string;
}

function assertTestDbName(urlString: string, label: string): string {
  const parsed = new URL(urlString);
  const dbName = parsed.pathname.replace(/^\//, '');
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run integration tests: ${label} database "${dbName}" does not end with "_test".`,
    );
  }
  return dbName;
}

export function getTestDbConfig(): TestDbConfig {
  const pgUser = process.env.POSTGRES_USER ?? 'reconly';
  const pgPassword = process.env.POSTGRES_PASSWORD ?? 'reconly_dev_password';
  const pgPort = process.env.POSTGRES_PORT ?? '5432';
  const appPassword = process.env.APP_DB_PASSWORD ?? 'reconly_app_dev_password';
  const testDbName = 'reconly_test';

  const ownerTestUrl =
    process.env.TEST_MIGRATION_DATABASE_URL ??
    `postgresql://${encodeURIComponent(pgUser)}:${encodeURIComponent(pgPassword)}@localhost:${pgPort}/${testDbName}`;

  const appTestUrl =
    process.env.TEST_DATABASE_URL ??
    `postgresql://reconly_app:${encodeURIComponent(appPassword)}@localhost:${pgPort}/${testDbName}`;

  const resolvedOwnerDb = assertTestDbName(ownerTestUrl, 'TEST_MIGRATION_DATABASE_URL');
  const resolvedAppDb = assertTestDbName(appTestUrl, 'TEST_DATABASE_URL');

  if (resolvedOwnerDb !== resolvedAppDb) {
    throw new Error(
      `TEST_MIGRATION_DATABASE_URL (${resolvedOwnerDb}) and TEST_DATABASE_URL (${resolvedAppDb}) must point to the same database.`,
    );
  }

  const adminParsed = new URL(ownerTestUrl);
  adminParsed.pathname = '/postgres';

  return {
    ownerAdminUrl: adminParsed.toString(),
    ownerTestUrl,
    appTestUrl,
    testDbName: resolvedOwnerDb,
    appPassword,
  };
}

