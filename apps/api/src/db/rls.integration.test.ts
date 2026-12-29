import { randomUUID } from 'node:crypto';
import type { TenantContext } from '@reconly/shared';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withTenant, withUser } from './tenant.js';
import { writeAuditEvent } from '../modules/audit/audit.repo.js';
import { organizationsRepo } from '../modules/organizations/organizations.repo.js';
import { getTestDbConfig } from '../test/test-db.js';

describe('PostgreSQL RLS, role separation, and tenant isolation (reconly_app)', () => {
  let ownerPool: Pool;
  let appPool: Pool;

  let orgAId: string;
  let orgBId: string;
  let userOnlyAId: string;
  let userInBothId: string;
  let userOnlyBId: string;

  let ctxA: TenantContext;
  let ctxB: TenantContext;

  beforeAll(() => {
    const cfg = getTestDbConfig();
    ownerPool = new Pool({ connectionString: cfg.ownerTestUrl });
    // max: 1 ensures connection reuse across sequential calls to test set_config non-leakage.
    appPool = new Pool({ connectionString: cfg.appTestUrl, max: 1 });
  });

  beforeEach(async () => {
    // Clean test rows as owner between tests without touching schema or migrations
    await ownerPool.query('TRUNCATE ai_tool_calls, ai_messages, ai_sessions, exports, decisions, exception_events, exceptions, match_group_members, match_groups, recon_runs, rule_set_activations, rule_sets, transactions, raw_records, import_batches, mapping_profiles, data_sources, idempotency_keys, jobs, auth_events, sessions, audit_events, memberships, users, organizations');

    orgAId = randomUUID();
    orgBId = randomUUID();
    userOnlyAId = randomUUID();
    userInBothId = randomUUID();
    userOnlyBId = randomUUID();

    await ownerPool.query(
      `INSERT INTO organizations (id, name, default_currency, timezone)
       VALUES ($1, 'Org Alpha', 'INR', 'Asia/Kolkata'),
              ($2, 'Org Beta', 'USD', 'America/New_York')`,
      [orgAId, orgBId],
    );

    await ownerPool.query(
      `INSERT INTO users (id, email, display_name)
       VALUES ($1, $2, 'Alpha Only User'),
              ($3, $4, 'Shared User'),
              ($5, $6, 'Beta Only User')`,
      [
        userOnlyAId,
        `alpha-${userOnlyAId}@example.com`,
        userInBothId,
        `shared-${userInBothId}@example.com`,
        userOnlyBId,
        `beta-${userOnlyBId}@example.com`,
      ],
    );

    await ownerPool.query(
      `INSERT INTO memberships (user_id, org_id, role)
       VALUES ($1, $2, 'admin'),
              ($3, $2, 'analyst'),
              ($3, $4, 'analyst'),
              ($5, $4, 'reviewer')`,
      [userOnlyAId, orgAId, userInBothId, orgBId, userOnlyBId],
    );

    ctxA = { userId: userOnlyAId, orgId: orgAId, role: 'admin' };
    ctxB = { userId: userOnlyBId, orgId: orgBId, role: 'reviewer' };

    await withTenant(appPool, ctxA, async (client) => {
      await writeAuditEvent(client, ctxA, {
        action: 'org.seeded',
        entityType: 'organization',
        entityId: orgAId,
        after: { name: 'Org Alpha' },
        requestId: 'req-seed-a',
      });
    });

    await withTenant(appPool, ctxB, async (client) => {
      await writeAuditEvent(client, ctxB, {
        action: 'org.seeded',
        entityType: 'organization',
        entityId: orgBId,
        after: { name: 'Org Beta' },
        requestId: 'req-seed-b',
      });
    });
  });

  afterAll(async () => {
    await appPool.end();
    await ownerPool.end();
  });

  it('a) isolates audit_events, memberships, and organizations between org A and org B, and blocks cross-org inserts', async () => {
    await withTenant(appPool, ctxA, async (client) => {
      const audits = await client.query<{ org_id: string }>('SELECT org_id FROM audit_events');
      expect(audits.rows).toHaveLength(1);
      expect(audits.rows[0]?.org_id).toBe(orgAId);

      const memberships = await client.query<{ org_id: string }>('SELECT org_id FROM memberships');
      expect(memberships.rows).toHaveLength(2);
      expect(memberships.rows.every((r) => r.org_id === orgAId)).toBe(true);

      const orgs = await client.query<{ id: string }>('SELECT id FROM organizations');
      expect(orgs.rows).toEqual([{ id: orgAId }]);
    });

    // Strict single-org user in org B sees only org B across all 3 tenant tables
    await withTenant(appPool, ctxB, async (client) => {
      const orgs = await client.query<{ id: string }>('SELECT id FROM organizations');
      expect(orgs.rows).toEqual([{ id: orgBId }]);

      const memberships = await client.query<{ org_id: string }>('SELECT org_id FROM memberships');
      expect(memberships.rows).toHaveLength(2);
      expect(memberships.rows.every((r) => r.org_id === orgBId)).toBe(true);

      const audits = await client.query<{ org_id: string }>('SELECT org_id FROM audit_events');
      expect(audits.rows).toHaveLength(1);
      expect(audits.rows[0]?.org_id).toBe(orgBId);
    });

    // Attempting to insert an audit event for org B while in org A's context must be rejected by RLS
    await expect(
      withTenant(appPool, ctxA, async (client) => {
        await client.query(
          `INSERT INTO audit_events (org_id, actor_id, action, entity_type, entity_id, request_id)
           VALUES ($1, $2, 'forged.action', 'organization', $3, 'req-forge')`,
          [orgBId, userOnlyAId, orgBId],
        );
      }),
    ).rejects.toThrow(/row-level security policy/);
  });

  it('b) fails closed (returns zero rows) when app.org_id and app.user_id are unset', async () => {
    const client = await appPool.connect();
    try {
      const orgs = await client.query('SELECT id FROM organizations');
      const memberships = await client.query('SELECT org_id FROM memberships');
      const audits = await client.query('SELECT id FROM audit_events');

      expect(orgs.rows).toHaveLength(0);
      expect(memberships.rows).toHaveLength(0);
      expect(audits.rows).toHaveLength(0);
    } finally {
      client.release();
    }
  });

  it('c) rejects UPDATE, DELETE, and TRUNCATE on audit_events for reconly_app', async () => {
    await expect(
      withTenant(appPool, ctxA, async (client) => {
        await client.query("UPDATE audit_events SET action = 'tampered'");
      }),
    ).rejects.toThrow(/permission denied/);

    await expect(
      withTenant(appPool, ctxA, async (client) => {
        await client.query('DELETE FROM audit_events');
      }),
    ).rejects.toThrow(/permission denied/);

    await expect(
      withTenant(appPool, ctxA, async (client) => {
        await client.query('TRUNCATE audit_events');
      }),
    ).rejects.toThrow(/permission denied/);
  });

  it('d) verifies reconly_app is not superuser, has no BYPASSRLS, and does not own tenant tables', async () => {
    const roleRes = await ownerPool.query<{
      rolname: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
    }>("SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'reconly_app'");

    expect(roleRes.rows).toEqual([
      { rolname: 'reconly_app', rolsuper: false, rolbypassrls: false },
    ]);

    const tablesRes = await ownerPool.query<{
      tablename: string;
      tableowner: string;
    }>(
      `SELECT tablename, tableowner
       FROM pg_tables
       WHERE schemaname = 'public'
         AND tablename IN ('organizations', 'users', 'memberships', 'audit_events')`,
    );

    expect(tablesRes.rows).toHaveLength(4);
    for (const row of tablesRes.rows) {
      expect(row.tableowner).not.toBe('reconly_app');
    }
  });

  it('e) rolls back on error and does not leak set_config to the next pooled connection use', async () => {
    await expect(
      withTenant(appPool, ctxA, async (client) => {
        await writeAuditEvent(client, ctxA, {
          action: 'should.rollback',
          entityType: 'organization',
          entityId: orgAId,
          requestId: 'req-rollback',
        });
        throw new Error('Simulated failure');
      }),
    ).rejects.toThrow('Simulated failure');

    // Verify rolled back audit event is absent
    const checkAudit = await ownerPool.query(
      "SELECT id FROM audit_events WHERE request_id = 'req-rollback'",
    );
    expect(checkAudit.rows).toHaveLength(0);

    // Next checkout on the same single-connection pool must have empty app.org_id / app.user_id
    const client = await appPool.connect();
    try {
      const settings = await client.query<{ org_id: string | null; user_id: string | null }>(
        "SELECT NULLIF(current_setting('app.org_id', true), '') AS org_id, NULLIF(current_setting('app.user_id', true), '') AS user_id",
      );
      expect(settings.rows[0]).toEqual({ org_id: null, user_id: null });

      const audits = await client.query('SELECT id FROM audit_events');
      expect(audits.rows).toHaveLength(0);
    } finally {
      client.release();
    }
  });

  it('f) commits writeAuditEvent and business change together, or rolls both back together', async () => {
    const extraUserId = randomUUID();
    await ownerPool.query(
      'INSERT INTO users (id, email, display_name) VALUES ($1, $2, $3)',
      [extraUserId, `member-${extraUserId}@example.com`, 'New Member'],
    );

    // Commit together
    await withTenant(appPool, ctxA, async (client) => {
      await client.query(
        "INSERT INTO memberships (user_id, org_id, role) VALUES ($1, $2, 'auditor')",
        [extraUserId, orgAId],
      );
      await writeAuditEvent(client, ctxA, {
        action: 'membership.created',
        entityType: 'membership',
        entityId: `${extraUserId}:${orgAId}`,
        requestId: 'req-commit-both',
      });
    });

    const committedMember = await ownerPool.query(
      'SELECT role FROM memberships WHERE user_id = $1 AND org_id = $2',
      [extraUserId, orgAId],
    );
    const committedAudit = await ownerPool.query(
      "SELECT id FROM audit_events WHERE request_id = 'req-commit-both'",
    );
    expect(committedMember.rows).toHaveLength(1);
    expect(committedAudit.rows).toHaveLength(1);

    // Fail after business write + audit write -> both roll back
    const secondUserId = randomUUID();
    await ownerPool.query(
      'INSERT INTO users (id, email, display_name) VALUES ($1, $2, $3)',
      [secondUserId, `member2-${secondUserId}@example.com`, 'Second Member'],
    );

    await expect(
      withTenant(appPool, ctxA, async (client) => {
        await client.query(
          "INSERT INTO memberships (user_id, org_id, role) VALUES ($1, $2, 'analyst')",
          [secondUserId, orgAId],
        );
        await writeAuditEvent(client, ctxA, {
          action: 'membership.created',
          entityType: 'membership',
          entityId: `${secondUserId}:${orgAId}`,
          requestId: 'req-rollback-both',
        });
        throw new Error('Abort transaction');
      }),
    ).rejects.toThrow('Abort transaction');

    const rolledBackMember = await ownerPool.query(
      'SELECT role FROM memberships WHERE user_id = $1 AND org_id = $2',
      [secondUserId, orgAId],
    );
    const rolledBackAudit = await ownerPool.query(
      "SELECT id FROM audit_events WHERE request_id = 'req-rollback-both'",
    );
    expect(rolledBackMember.rows).toHaveLength(0);
    expect(rolledBackAudit.rows).toHaveLength(0);
  });

  it('g) allows a multi-org user to see both orgs via withUser and only the active org via withTenant', async () => {
    const userOrgs = await organizationsRepo.listForUser(appPool, userInBothId);
    expect(userOrgs.map((o) => o.id).sort()).toEqual([orgAId, orgBId].sort());

    const currentOrg = await organizationsRepo.getCurrent(appPool, ctxA);
    expect(currentOrg?.id).toBe(orgAId);
    expect(currentOrg?.name).toBe('Org Alpha');

    // Also verify withUser alone cannot read audit_events
    await withUser(appPool, userInBothId, async (client) => {
      const audits = await client.query('SELECT id FROM audit_events');
      expect(audits.rows).toHaveLength(0);
    });
  });
});

