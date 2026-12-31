import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { DEFAULT_RULE_SET, hashRuleSet } from '@reconly/shared';
import 'dotenv/config';
import { Pool } from 'pg';
import { hashPassword } from '../../apps/api/src/modules/auth/password.service.js';

const OBVIOUS_PASSWORDS = new Set([
  'password1234',
  'password12345',
  '123456789012',
  'reconly_dev_password',
  'reconly_seed_dev_password',
  'changeme1234',
  'changeme12345',
  'admin1234567',
  'qwerty123456',
  'letmein12345',
  'welcome12345',
]);

export interface CreateAdminOptions {
  migrationDatabaseUrl: string;
  adminEmail: string;
  adminPassword: string;
  orgName: string;
  orgCurrency?: string;
  orgTimezone?: string;
  allowAdditional?: boolean;
}

export interface CreateAdminResult {
  created: boolean;
  userId: string;
  orgId: string;
  email: string;
  orgName: string;
  ruleSetId: string;
}

export function validateAdminPassword(password: string, email: string): void {
  if (!password || password.length < 12) {
    throw new Error('ADMIN_PASSWORD must be at least 12 characters long.');
  }
  const lower = password.toLowerCase();
  if (OBVIOUS_PASSWORDS.has(lower)) {
    throw new Error('ADMIN_PASSWORD is too weak or on the disallowed obvious-password list.');
  }
  if (lower === email.trim().toLowerCase()) {
    throw new Error('ADMIN_PASSWORD must not equal ADMIN_EMAIL.');
  }
}

export async function createAdminUser(options: CreateAdminOptions): Promise<CreateAdminResult> {
  const email = options.adminEmail.trim().toLowerCase();
  if (!email || !email.includes('@')) {
    throw new Error('ADMIN_EMAIL must be a valid email address.');
  }
  const orgName = options.orgName.trim();
  if (!orgName) {
    throw new Error('ORG_NAME is required.');
  }
  const orgCurrency = (options.orgCurrency ?? 'INR').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(orgCurrency)) {
    throw new Error('ORG_CURRENCY must be a 3-letter uppercase ISO currency code.');
  }
  const orgTimezone = (options.orgTimezone ?? 'Asia/Kolkata').trim();
  if (!orgTimezone) {
    throw new Error('ORG_TIMEZONE must be non-empty.');
  }

  validateAdminPassword(options.adminPassword, email);

  const pool = new Pool({ connectionString: options.migrationDatabaseUrl });
  try {
    const existingUserRes = await pool.query<{ id: string }>(
      'SELECT id FROM users WHERE email = $1',
      [email],
    );
    const allUsersRes = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM users',
    );
    const totalUsers = Number(allUsersRes.rows[0]?.count ?? '0');

    if (!existingUserRes.rows[0] && totalUsers > 0 && !options.allowAdditional) {
      throw new Error(
        `Refusing to create admin: ${totalUsers} user(s) already exist. Pass --allow-additional to override.`,
      );
    }

    const requestId = `deploy-create-admin-${randomUUID()}`;
    let userId = existingUserRes.rows[0]?.id;
    let created = false;

    if (!userId) {
      const passwordHash = await hashPassword(options.adminPassword);
      const inserted = await pool.query<{ id: string }>(
        `INSERT INTO users (email, display_name, password_hash, is_active)
         VALUES ($1, $2, $3, true)
         RETURNING id`,
        [email, `${orgName} Admin`, passwordHash],
      );
      userId = inserted.rows[0]!.id;
      created = true;
    }

    // Reuse existing org for this user if already a member, otherwise create a new org
    let orgId: string | undefined;
    const existingOrgRes = await pool.query<{ org_id: string }>(
      'SELECT org_id FROM memberships WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1',
      [userId],
    );
    if (existingOrgRes.rows[0]) {
      orgId = existingOrgRes.rows[0].org_id;
    } else {
      orgId = randomUUID();
    }

    const client = await pool.connect();
    let ruleSetId = '';
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('app.org_id', $1, true), set_config('app.user_id', $2, true)",
        [orgId, userId],
      );

      const orgExists = await client.query<{ id: string }>(
        'SELECT id FROM organizations WHERE id = $1',
        [orgId],
      );
      if (!orgExists.rows[0]) {
        await client.query(
          `INSERT INTO organizations (id, name, default_currency, timezone)
           VALUES ($1, $2, $3, $4)`,
          [orgId, orgName, orgCurrency, orgTimezone],
        );
        await client.query(
          `INSERT INTO audit_events (org_id, actor_id, action, entity_type, entity_id, before, after, request_id)
           VALUES ($1, $2, 'organization.created', 'organization', $3, NULL, $4::jsonb, $5)`,
          [
            orgId,
            userId,
            orgId,
            JSON.stringify({ name: orgName, defaultCurrency: orgCurrency, timezone: orgTimezone }),
            requestId,
          ],
        );
      }

      const memExists = await client.query<{ role: string }>(
        'SELECT role FROM memberships WHERE user_id = $1 AND org_id = $2',
        [userId, orgId],
      );
      if (!memExists.rows[0]) {
        await client.query(
          `INSERT INTO memberships (user_id, org_id, role)
           VALUES ($1, $2, 'admin')`,
          [userId, orgId],
        );
        await client.query(
          `INSERT INTO audit_events (org_id, actor_id, action, entity_type, entity_id, before, after, request_id)
           VALUES ($1, $2, 'membership.created', 'membership', $3, NULL, $4::jsonb, $5)`,
          [
            orgId,
            userId,
            `${userId}:${orgId}`,
            JSON.stringify({ userId, orgId, role: 'admin' }),
            requestId,
          ],
        );
      }

      const defaultConfigHash = hashRuleSet(DEFAULT_RULE_SET);
      const insertedRuleSet = await client.query<{ id: string }>(
        `INSERT INTO rule_sets (org_id, version, config, config_hash, note, created_by)
         VALUES ($1, 1, $2::jsonb, $3, $4, $5)
         ON CONFLICT (org_id, version) DO NOTHING
         RETURNING id`,
        [orgId, JSON.stringify(DEFAULT_RULE_SET), defaultConfigHash, 'Default v1 rule set', userId],
      );
      if (insertedRuleSet.rows[0]) {
        ruleSetId = insertedRuleSet.rows[0].id;
        await client.query(
          `INSERT INTO audit_events (org_id, actor_id, action, entity_type, entity_id, before, after, request_id)
           VALUES ($1, $2, 'rule_set.created', 'rule_set', $3, NULL, $4::jsonb, $5)`,
          [
            orgId,
            userId,
            ruleSetId,
            JSON.stringify({ version: 1, configHash: defaultConfigHash, config: DEFAULT_RULE_SET }),
            requestId,
          ],
        );
      } else {
        const existingRs = await client.query<{ id: string }>(
          'SELECT id FROM rule_sets WHERE org_id = $1 AND version = 1 LIMIT 1',
          [orgId],
        );
        ruleSetId = existingRs.rows[0]!.id;
      }

      const activeRs = await client.query<{ id: string }>(
        'SELECT id FROM rule_set_activations WHERE org_id = $1 LIMIT 1',
        [orgId],
      );
      if (!activeRs.rows[0]) {
        await client.query(
          `INSERT INTO rule_set_activations (org_id, rule_set_id, activated_by, reason)
           VALUES ($1, $2, $3, $4)`,
          [orgId, ruleSetId, userId, 'Initial default activation'],
        );
        await client.query(
          `INSERT INTO audit_events (org_id, actor_id, action, entity_type, entity_id, before, after, request_id)
           VALUES ($1, $2, 'rule_set.activated', 'rule_set', $3, NULL, $4::jsonb, $5)`,
          [orgId, userId, ruleSetId, JSON.stringify({ version: 1, reason: 'Initial default activation' }), requestId],
        );
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    return {
      created,
      userId,
      orgId,
      email,
      orgName,
      ruleSetId,
    };
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const allowAdditional = process.argv.includes('--allow-additional');
  const migrationDatabaseUrl = process.env.MIGRATION_DATABASE_URL ?? '';
  if (!migrationDatabaseUrl) {
    console.error('MIGRATION_DATABASE_URL is required');
    process.exit(1);
  }
  createAdminUser({
    migrationDatabaseUrl,
    adminEmail: process.env.ADMIN_EMAIL ?? '',
    adminPassword: process.env.ADMIN_PASSWORD ?? '',
    orgName: process.env.ORG_NAME ?? '',
    orgCurrency: process.env.ORG_CURRENCY,
    orgTimezone: process.env.ORG_TIMEZONE,
    allowAdditional,
  })
    .then((res) => {
      console.log(
        `${res.created ? 'Created' : 'Reused'} admin ${res.email} (user ${res.userId}) for org "${res.orgName}" (${res.orgId}), ruleSet ${res.ruleSetId}.`,
      );
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
