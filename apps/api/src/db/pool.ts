import { Pool } from 'pg';

export type DbHealthCheck = () => Promise<boolean>;

export function createPool(databaseUrl: string): Pool {
  return new Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}

export function createDbHealthCheck(pool: Pool): DbHealthCheck {
  return async () => {
    try {
      await pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  };
}

