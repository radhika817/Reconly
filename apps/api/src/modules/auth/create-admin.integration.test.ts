import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getTestDbConfig } from '../../test/test-db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../../..');

const cfg = getTestDbConfig();
let pool: Pool;

beforeAll(() => {
  pool = new Pool({ connectionString: cfg.ownerTestUrl });
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await pool.query(
    `TRUNCATE TABLE
       audit_events,
       rule_set_activations,
       rule_sets,
       memberships,
       sessions,
       auth_events,
       users,
       organizations
     CASCADE`,
  );
});

describe('deploy:create-admin (reconly_test)', () => {
  it('enforces password policy, creates org/admin/rule-set/audits, is idempotent, and blocks second user without --allow-additional', async () => {
    const { createAdminUser } = (await import(
      pathToFileURL(path.join(REPO_ROOT, 'scripts/deploy/create-admin.ts')).href
    )) as {
      createAdminUser: (opts: {
        migrationDatabaseUrl: string;
        adminEmail: string;
        adminPassword: string;
        orgName: string;
        orgCurrency?: string;
        orgTimezone?: string;
        allowAdditional?: boolean;
      }) => Promise<{
        created: boolean;
        userId: string;
        orgId: string;
        email: string;
        orgName: string;
        ruleSetId: string;
      }>;
    };
    await expect(
      createAdminUser({
        migrationDatabaseUrl: cfg.ownerTestUrl,
        adminEmail: 'boss@example.test',
        adminPassword: 'short',
        orgName: 'Prod Org',
      }),
    ).rejects.toThrow(/at least 12 characters/);

    await expect(
      createAdminUser({
        migrationDatabaseUrl: cfg.ownerTestUrl,
        adminEmail: 'boss@example.test',
        adminPassword: 'password12345',
        orgName: 'Prod Org',
      }),
    ).rejects.toThrow(/disallowed/);

    const first = await createAdminUser({
      migrationDatabaseUrl: cfg.ownerTestUrl,
      adminEmail: 'Boss@Example.Test',
      adminPassword: 'Str0ng!ProdPassword99',
      orgName: 'Prod Org',
      orgCurrency: 'USD',
      orgTimezone: 'UTC',
    });

    expect(first.created).toBe(true);
    expect(first.email).toBe('boss@example.test');

    // Idempotent rerun for same email
    const second = await createAdminUser({
      migrationDatabaseUrl: cfg.ownerTestUrl,
      adminEmail: 'boss@example.test',
      adminPassword: 'Str0ng!ProdPassword99',
      orgName: 'Prod Org',
    });
    expect(second.created).toBe(false);
    expect(second.orgId).toBe(first.orgId);

    // Refuses a second distinct user unless allowAdditional is true
    await expect(
      createAdminUser({
        migrationDatabaseUrl: cfg.ownerTestUrl,
        adminEmail: 'other@example.test',
        adminPassword: 'An0ther!ProdPassword99',
        orgName: 'Second Org',
      }),
    ).rejects.toThrow(/already exist/);

    // Verify rule set v1 active and audit events written inside org RLS
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.org_id', $1, true)", [first.orgId]);
      const rs = await client.query<{ version: number }>(
        'SELECT rs.version FROM rule_set_activations rsa JOIN rule_sets rs ON rs.id = rsa.rule_set_id WHERE rsa.org_id = $1 ORDER BY rsa.activated_at DESC LIMIT 1',
        [first.orgId],
      );
      expect(rs.rows[0]?.version).toBe(1);

      const audits = await client.query<{ action: string }>(
        'SELECT action FROM audit_events WHERE org_id = $1 ORDER BY created_at ASC',
        [first.orgId],
      );
      const actions = audits.rows.map((r) => r.action);
      expect(actions).toContain('organization.created');
      expect(actions).toContain('membership.created');
      expect(actions).toContain('rule_set.created');
      expect(actions).toContain('rule_set.activated');
      await client.query('COMMIT');
    } finally {
      client.release();
    }
  });
});
