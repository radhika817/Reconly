import type { Pool, PoolClient } from 'pg';
import { PgBoss, type SendOptions } from 'pg-boss';

export function createQueueClient(connectionString: string): PgBoss {
  return new PgBoss({
    connectionString,
    migrate: false,
    createSchema: false,
    persistQueueStats: false,
    persistWarnings: false,
    superviseIntervalSeconds: 2,
  });
}

/**
 * Verifies that the pgboss schema has been installed via owner-run SQL migrations.
 * The runtime worker never runs DDL and refuses to start if the schema is missing.
 */
export async function assertQueueSchemaMigrated(pool: Pool): Promise<void> {
  const res = await pool.query<{ version: string }>(
    `SELECT version::text AS version FROM pgboss.version LIMIT 1`,
  ).catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(
      `pgboss queue schema is not migrated or inaccessible to the app role. Run "npm run db:migrate" as owner first. (${msg})`,
    );
  });

  if (!res.rows[0]?.version) {
    throw new Error(
      'pgboss.version table is empty. Run "npm run db:migrate" as owner before starting the worker.',
    );
  }
}

export async function sendWithClient(
  boss: PgBoss,
  queueName: string,
  data: object,
  client: PoolClient,
  options?: Omit<SendOptions, 'db'>,
): Promise<string | null> {
  return boss.send(queueName, data, {
    ...options,
    db: {
      executeSql: (text: string, values?: unknown[]) => client.query(text, values),
    },
  });
}

