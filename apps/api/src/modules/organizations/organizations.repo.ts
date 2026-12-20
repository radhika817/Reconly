import type { Role, TenantContext } from '@reconly/shared';
import type { Pool } from 'pg';
import { withTenant, withUser } from '../../db/tenant.js';

export interface Organization {
  id: string;
  name: string;
  defaultCurrency: string;
  timezone: string;
  createdAt: Date;
}

export interface UserOrganization extends Organization {
  role: Role;
}

interface OrgRow {
  id: string;
  name: string;
  default_currency: string;
  timezone: string;
  created_at: Date;
}

interface UserOrgRow extends OrgRow {
  role: Role;
}

export const organizationsRepo = {
  async listForUser(pool: Pool, userId: string): Promise<UserOrganization[]> {
    return withUser(pool, userId, async (client) => {
      const res = await client.query<UserOrgRow>(
        `SELECT o.id, o.name, o.default_currency, o.timezone, o.created_at, m.role
         FROM organizations o
         INNER JOIN memberships m ON m.org_id = o.id
         WHERE m.user_id = $1
         ORDER BY o.name ASC`,
        [userId],
      );

      return res.rows.map((row) => ({
        id: row.id,
        name: row.name,
        defaultCurrency: row.default_currency,
        timezone: row.timezone,
        createdAt: row.created_at,
        role: row.role,
      }));
    });
  },

  async getCurrent(pool: Pool, ctx: TenantContext): Promise<Organization | null> {
    return withTenant(pool, ctx, async (client) => {
      const res = await client.query<OrgRow>(
        `SELECT id, name, default_currency, timezone, created_at
         FROM organizations
         WHERE id = $1`,
        [ctx.orgId],
      );

      const row = res.rows[0];
      if (!row) {
        return null;
      }

      return {
        id: row.id,
        name: row.name,
        defaultCurrency: row.default_currency,
        timezone: row.timezone,
        createdAt: row.created_at,
      };
    });
  },
};

