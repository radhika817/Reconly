import type { DataSource, DataSourceKind, TenantContext } from '@reconly/shared';
import type { Pool, PoolClient } from 'pg';
import { withTenant } from '../../db/tenant.js';

interface DataSourceRow {
  id: string;
  org_id: string;
  kind: DataSourceKind;
  name: string;
  mapping_profile: Record<string, unknown> | null;
  created_at: Date;
  created_by: string;
}

function mapSourceRow(row: DataSourceRow): DataSource {
  return {
    id: row.id,
    orgId: row.org_id,
    kind: row.kind,
    name: row.name,
    mappingProfile: row.mapping_profile,
    createdAt: row.created_at.toISOString(),
    createdBy: row.created_by,
  };
}

export const sourcesRepo = {
  async list(pool: Pool, ctx: TenantContext): Promise<DataSource[]> {
    return withTenant(pool, ctx, async (client) => {
      const res = await client.query<DataSourceRow>(
        `SELECT id, org_id, kind, name, mapping_profile, created_at, created_by
         FROM data_sources
         ORDER BY created_at ASC, id ASC`,
      );
      return res.rows.map(mapSourceRow);
    });
  },

  async findById(
    pool: Pool,
    ctx: TenantContext,
    sourceId: string,
  ): Promise<DataSource | null> {
    return withTenant(pool, ctx, async (client) => {
      const res = await client.query<DataSourceRow>(
        `SELECT id, org_id, kind, name, mapping_profile, created_at, created_by
         FROM data_sources
         WHERE id = $1`,
        [sourceId],
      );
      const row = res.rows[0];
      return row ? mapSourceRow(row) : null;
    });
  },

  async create(
    client: PoolClient,
    ctx: TenantContext,
    input: { kind: DataSourceKind; name: string },
  ): Promise<DataSource> {
    const res = await client.query<DataSourceRow>(
      `INSERT INTO data_sources (org_id, kind, name, created_by)
       VALUES ($1, $2, $3, $4)
       RETURNING id, org_id, kind, name, mapping_profile, created_at, created_by`,
      [ctx.orgId, input.kind, input.name, ctx.userId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new Error('Failed to create data source');
    }
    return mapSourceRow(row);
  },
};

