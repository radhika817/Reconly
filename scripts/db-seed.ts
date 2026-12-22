import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { Role } from '@reconly/shared';
import dotenv from 'dotenv';
import { Pool } from 'pg';
import { hashPassword } from '../apps/api/src/modules/auth/password.service.js';

dotenv.config({ path: fileURLToPath(new URL('../.env', import.meta.url)), override: true });

interface SeedOrgSpec {
  id: string;
  name: string;
  defaultCurrency: string;
  timezone: string;
}

interface SeedUserSpec {
  email: string;
  displayName: string;
}

interface SeedMembershipSpec {
  email: string;
  orgName: string;
  role: Role;
}

const SEED_ORGS: SeedOrgSpec[] = [
  {
    id: '10000000-0000-4000-8000-000000000001',
    name: 'Acme Payments Pvt Ltd',
    defaultCurrency: 'INR',
    timezone: 'Asia/Kolkata',
  },
  {
    id: '10000000-0000-4000-8000-000000000002',
    name: 'Northwind Retail',
    defaultCurrency: 'INR',
    timezone: 'Asia/Kolkata',
  },
];

const SEED_USERS: SeedUserSpec[] = [
  { email: 'admin@acme.test', displayName: 'Acme Admin' },
  { email: 'analyst@acme.test', displayName: 'Acme Analyst' },
  { email: 'reviewer@acme.test', displayName: 'Acme Reviewer' },
  { email: 'auditor@acme.test', displayName: 'Acme Auditor' },
  { email: 'admin@northwind.test', displayName: 'Northwind Admin' },
  { email: 'multi@reconly.test', displayName: 'Multi-Org User' },
];

const SEED_MEMBERSHIPS: SeedMembershipSpec[] = [
  { email: 'admin@acme.test', orgName: 'Acme Payments Pvt Ltd', role: 'admin' },
  { email: 'analyst@acme.test', orgName: 'Acme Payments Pvt Ltd', role: 'analyst' },
  { email: 'reviewer@acme.test', orgName: 'Acme Payments Pvt Ltd', role: 'reviewer' },
  { email: 'auditor@acme.test', orgName: 'Acme Payments Pvt Ltd', role: 'auditor' },
  { email: 'admin@northwind.test', orgName: 'Northwind Retail', role: 'admin' },
  { email: 'multi@reconly.test', orgName: 'Acme Payments Pvt Ltd', role: 'analyst' },
  { email: 'multi@reconly.test', orgName: 'Northwind Retail', role: 'reviewer' },
];

interface SeedDataSourceSpec {
  orgName: string;
  name: string;
  kind: 'gateway' | 'bank';
  createdByEmail: string;
}

const SEED_DATA_SOURCES: SeedDataSourceSpec[] = [
  { orgName: 'Acme Payments Pvt Ltd', name: 'Demo Gateway', kind: 'gateway', createdByEmail: 'admin@acme.test' },
  { orgName: 'Acme Payments Pvt Ltd', name: 'Demo Bank', kind: 'bank', createdByEmail: 'admin@acme.test' },
  { orgName: 'Northwind Retail', name: 'Northwind Gateway', kind: 'gateway', createdByEmail: 'admin@northwind.test' },
  { orgName: 'Northwind Retail', name: 'Northwind Bank', kind: 'bank', createdByEmail: 'admin@northwind.test' },
];

export async function runSeed(migrationDatabaseUrl: string, seedPassword: string): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run db:seed when NODE_ENV=production');
  }
  if (!migrationDatabaseUrl) {
    throw new Error('MIGRATION_DATABASE_URL is required');
  }
  if (!seedPassword) {
    throw new Error('SEED_USER_PASSWORD is required');
  }

  const pool = new Pool({ connectionString: migrationDatabaseUrl });
  const passwordHash = await hashPassword(seedPassword);

  try {
    // 1. Seed global users idempotently
    const userIds = new Map<string, string>();
    for (const u of SEED_USERS) {
      const normalizedEmail = u.email.trim().toLowerCase();
      const existing = await pool.query<{ id: string }>(
        'SELECT id FROM users WHERE email = $1',
        [normalizedEmail],
      );
      if (existing.rows[0]) {
        userIds.set(normalizedEmail, existing.rows[0].id);
      } else {
        const inserted = await pool.query<{ id: string }>(
          `INSERT INTO users (email, display_name, password_hash, is_active)
           VALUES ($1, $2, $3, true)
           RETURNING id`,
          [normalizedEmail, u.displayName, passwordHash],
        );
        userIds.set(normalizedEmail, inserted.rows[0]!.id);
      }
    }

    // 2. Seed organizations idempotently within RLS-scoped transactions
    const orgIds = new Map<string, string>();
    for (const org of SEED_ORGS) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.org_id', $1, true)", [org.id]);
        const existing = await client.query<{ id: string }>(
          'SELECT id FROM organizations WHERE id = $1',
          [org.id],
        );
        if (!existing.rows[0]) {
          await client.query(
            `INSERT INTO organizations (id, name, default_currency, timezone)
             VALUES ($1, $2, $3, $4)`,
            [org.id, org.name, org.defaultCurrency, org.timezone],
          );
        }
        await client.query('COMMIT');
        orgIds.set(org.name, org.id);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    }

    // 3. Seed memberships + audit_events idempotently inside RLS-scoped transactions
    const requestId = `seed-${randomUUID()}`;
    for (const m of SEED_MEMBERSHIPS) {
      const userId = userIds.get(m.email.toLowerCase());
      const orgId = orgIds.get(m.orgName);
      if (!userId || !orgId) {
        throw new Error(`Missing user or org for membership (${m.email}, ${m.orgName})`);
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          "SELECT set_config('app.org_id', $1, true), set_config('app.user_id', $2, true)",
          [orgId, userId],
        );

        const existing = await client.query<{ role: string }>(
          'SELECT role FROM memberships WHERE user_id = $1 AND org_id = $2',
          [userId, orgId],
        );

        if (!existing.rows[0]) {
          await client.query(
            `INSERT INTO memberships (user_id, org_id, role)
             VALUES ($1, $2, $3)`,
            [userId, orgId, m.role],
          );

          await client.query(
            `INSERT INTO audit_events (org_id, actor_id, action, entity_type, entity_id, before, after, request_id)
             VALUES ($1, NULL, 'membership.seeded', 'membership', $2, NULL, $3, $4)`,
            [
              orgId,
              `${userId}:${orgId}`,
              JSON.stringify({ userId, orgId, role: m.role }),
              requestId,
            ],
          );
        }

        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    }

    // 4. Seed data_sources + audit_events idempotently inside RLS-scoped transactions
    for (const src of SEED_DATA_SOURCES) {
      const orgId = orgIds.get(src.orgName);
      const userId = userIds.get(src.createdByEmail.toLowerCase());
      if (!orgId || !userId) {
        throw new Error(`Missing org or user for data source (${src.orgName}, ${src.name})`);
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          "SELECT set_config('app.org_id', $1, true), set_config('app.user_id', $2, true)",
          [orgId, userId],
        );

        const inserted = await client.query<{ id: string }>(
          `INSERT INTO data_sources (org_id, kind, name, created_by)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (org_id, name) DO NOTHING
           RETURNING id`,
          [orgId, src.kind, src.name, userId],
        );

        if (inserted.rows[0]) {
          await client.query(
            `INSERT INTO audit_events (org_id, actor_id, action, entity_type, entity_id, before, after, request_id)
             VALUES ($1, $2, 'source.created', 'data_source', $3, NULL, $4, $5)`,
            [
              orgId,
              userId,
              inserted.rows[0].id,
              JSON.stringify({ kind: src.kind, name: src.name }),
              requestId,
            ],
          );
        }

        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    }

    const counts = await pool.query<{
      orgs: string;
      users: string;
      memberships: string;
      audits: string;
      dataSources: string;
    }>(
      `SELECT
        (SELECT COUNT(*)::text FROM organizations) AS orgs,
        (SELECT COUNT(*)::text FROM users) AS users,
        (SELECT COUNT(*)::text FROM memberships) AS memberships,
        (SELECT COUNT(*)::text FROM audit_events) AS audits,
        (SELECT COUNT(*)::text FROM data_sources) AS "dataSources"`,
    );

    const summaryRows = SEED_MEMBERSHIPS.map((m) => ({
      email: m.email,
      organization: m.orgName,
      role: m.role,
    }));

    console.table(summaryRows);
    console.log('Database row counts:', counts.rows[0]);
  } finally {
    await pool.end();
  }
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const migrationUrl = process.env.MIGRATION_DATABASE_URL ?? '';
  const seedPassword = process.env.SEED_USER_PASSWORD ?? '';
  runSeed(migrationUrl, seedPassword).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : 'Database seed failed';
    console.error(message);
    process.exit(1);
  });
}

