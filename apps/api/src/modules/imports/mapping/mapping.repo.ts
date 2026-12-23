import { createHash } from 'node:crypto';
import type {
  DataSourceKind,
  ImportBatchStatus,
  ImportPreview,
  MappingProfile,
  MappingProfileVersion,
  TenantContext,
} from '@reconly/shared';
import type { Pool, PoolClient } from 'pg';
import { withTenant } from '../../../db/tenant.js';
import { AppError } from '../../../http/errors.js';
import { canonicalJson } from '../../../http/middleware/idempotency.js';
import { writeAuditEvent } from '../../audit/audit.repo.js';
import type { OrgDefaults } from '../normalize/row.js';

interface MappingProfileRow {
  id: string;
  source_id: string;
  header_fingerprint: string;
  version: number;
  config: MappingProfile;
  config_hash: string;
  created_by: string;
  created_at: Date;
}

function mapProfileVersion(row: MappingProfileRow): MappingProfileVersion {
  return {
    id: row.id,
    sourceId: row.source_id,
    headerFingerprint: row.header_fingerprint,
    version: row.version,
    config: row.config,
    configHash: row.config_hash,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
  };
}

export function hashMappingConfig(profile: MappingProfile): string {
  return createHash('sha256').update(canonicalJson(profile), 'utf8').digest('hex');
}

function mapPreviewDateFormatToProfile(candidate: string): string {
  return candidate === 'ISO-8601' ? 'ISO8601' : candidate;
}

export function validateProfileAgainstBatchPreview(
  profile: MappingProfile,
  sourceKind: DataSourceKind,
  preview: ImportPreview,
): void {
  if (profile.sourceKind !== sourceKind) {
    throw new AppError({
      status: 422,
      code: 'validation_failed',
      title: 'Validation Failed',
      detail: 'Mapping profile validation failed',
      errors: [
        {
          field: 'sourceKind',
          code: 'source_kind_mismatch',
          message: `Profile sourceKind "${profile.sourceKind}" does not match source kind "${sourceKind}"`,
        },
      ],
    });
  }

  const previewColsByName = new Map(preview.columns.map((c) => [c.name, c]));
  const colErrors: Array<{ field: string; code: string; message: string }> = [];

  for (const ref of collectReferencedColumns(profile)) {
    if (!previewColsByName.has(ref.column)) {
      colErrors.push({
        field: ref.field,
        code: 'mapping_column_not_found',
        message: `Column "${ref.column}" does not exist in batch headers`,
      });
    }
  }

  const checkDateCandidates = (
    dateSpec: { column: string; format: string } | undefined,
    fieldPath: string,
  ) => {
    if (!dateSpec) return;
    const col = previewColsByName.get(dateSpec.column);
    if (col && col.dateFormatCandidates && col.dateFormatCandidates.length > 0) {
      const allowed = col.dateFormatCandidates.map(mapPreviewDateFormatToProfile);
      if (!allowed.includes(dateSpec.format)) {
        colErrors.push({
          field: fieldPath,
          code: 'date_format_not_in_candidates',
          message: `Date format "${dateSpec.format}" is not among detected candidates (${allowed.join(', ')})`,
        });
      }
    }
  };

  checkDateCandidates(profile.dates.occurredAt, 'dates.occurredAt.format');
  checkDateCandidates(profile.dates.valueDate, 'dates.valueDate.format');

  if (colErrors.length > 0) {
    throw new AppError({
      status: 422,
      code: 'validation_failed',
      title: 'Validation Failed',
      detail: 'Mapping profile does not match batch preview',
      errors: colErrors,
    });
  }
}

function collectReferencedColumns(
  profile: MappingProfile,
): Array<{ field: string; column: string }> {
  const refs: Array<{ field: string; column: string }> = [];
  const f = profile.fields;
  if (f.externalId) refs.push({ field: 'fields.externalId.column', column: f.externalId.column });
  if (f.reference) refs.push({ field: 'fields.reference.column', column: f.reference.column });
  if (f.referenceAlt) refs.push({ field: 'fields.referenceAlt.column', column: f.referenceAlt.column });
  if (f.settlementId) refs.push({ field: 'fields.settlementId.column', column: f.settlementId.column });
  if (f.description) refs.push({ field: 'fields.description.column', column: f.description.column });
  if (f.status) refs.push({ field: 'fields.status.column', column: f.status.column });
  if (f.kind) refs.push({ field: 'fields.kind.column', column: f.kind.column });

  if (profile.amount.mode === 'single') {
    refs.push({ field: 'amount.column', column: profile.amount.column });
  } else if (profile.amount.mode === 'debit_credit') {
    refs.push({ field: 'amount.debitColumn', column: profile.amount.debitColumn });
    refs.push({ field: 'amount.creditColumn', column: profile.amount.creditColumn });
  } else {
    refs.push({ field: 'amount.grossColumn', column: profile.amount.grossColumn });
    if (profile.amount.feeColumn) refs.push({ field: 'amount.feeColumn', column: profile.amount.feeColumn });
    if (profile.amount.taxColumn) refs.push({ field: 'amount.taxColumn', column: profile.amount.taxColumn });
    if (profile.amount.netColumn) refs.push({ field: 'amount.netColumn', column: profile.amount.netColumn });
  }

  if ('column' in profile.currency) {
    refs.push({ field: 'currency.column', column: profile.currency.column });
  }
  if (profile.direction.source === 'column') {
    refs.push({ field: 'direction.column', column: profile.direction.column });
  }
  if (profile.dates.occurredAt) {
    refs.push({ field: 'dates.occurredAt.column', column: profile.dates.occurredAt.column });
  }
  if (profile.dates.valueDate) {
    refs.push({ field: 'dates.valueDate.column', column: profile.dates.valueDate.column });
  }
  return refs;
}

export const mappingRepo = {
  async listSummariesBySource(
    pool: Pool,
    ctx: TenantContext,
    sourceId: string,
  ): Promise<Array<{
    headerFingerprint: string;
    latestVersion: number;
    versionCount: number;
    latestProfileId: string;
    updatedAt: string;
  }> | null> {
    return withTenant(pool, ctx, async (client) => {
      const src = await client.query<{ id: string }>(
        `SELECT id FROM data_sources WHERE id = $1`,
        [sourceId],
      );
      if (!src.rows[0]) {
        return null;
      }

      const res = await client.query<{
        header_fingerprint: string;
        latest_version: number;
        version_count: number;
        latest_profile_id: string;
        updated_at: Date;
      }>(
        `SELECT header_fingerprint,
                MAX(version)::int AS latest_version,
                COUNT(*)::int AS version_count,
                (ARRAY_AGG(id ORDER BY version DESC))[1] AS latest_profile_id,
                MAX(created_at) AS updated_at
         FROM mapping_profiles
         WHERE source_id = $1
         GROUP BY header_fingerprint
         ORDER BY MAX(created_at) DESC`,
        [sourceId],
      );

      return res.rows.map((r) => ({
        headerFingerprint: r.header_fingerprint,
        latestVersion: r.latest_version,
        versionCount: r.version_count,
        latestProfileId: r.latest_profile_id,
        updatedAt: r.updated_at.toISOString(),
      }));
    });
  },

  async listVersionsByFingerprint(
    pool: Pool,
    ctx: TenantContext,
    sourceId: string,
    fingerprint: string,
  ): Promise<MappingProfileVersion[] | null> {
    return withTenant(pool, ctx, async (client) => {
      const src = await client.query<{ id: string }>(
        `SELECT id FROM data_sources WHERE id = $1`,
        [sourceId],
      );
      if (!src.rows[0]) {
        return null;
      }

      const res = await client.query<MappingProfileRow>(
        `SELECT id, source_id, header_fingerprint, version, config, config_hash, created_by, created_at
         FROM mapping_profiles
         WHERE source_id = $1 AND header_fingerprint = $2
         ORDER BY version DESC`,
        [sourceId, fingerprint],
      );
      return res.rows.map(mapProfileVersion);
    });
  },

  async getBatchMappingContext(
    pool: Pool,
    ctx: TenantContext,
    batchId: string,
  ): Promise<{
    status: ImportBatchStatus;
    sourceId: string;
    sourceKind: DataSourceKind;
    headerFingerprint: string | null;
    preview: ImportPreview | null;
    mappingSnapshot: MappingProfile | null;
    savedLatest: MappingProfileVersion | null;
    orgDefaults: OrgDefaults;
  } | null> {
    return withTenant(pool, ctx, async (client) => {
      const res = await client.query<{
        status: ImportBatchStatus;
        source_id: string;
        source_kind: DataSourceKind;
        header_fingerprint: string | null;
        preview: ImportPreview | null;
        mapping_snapshot: MappingProfile | null;
        default_currency: string;
        timezone: string;
      }>(
        `SELECT ib.status, ib.source_id, ds.kind AS source_kind,
                ib.header_fingerprint, ib.preview, ib.mapping_snapshot,
                o.default_currency, o.timezone
         FROM import_batches ib
         INNER JOIN data_sources ds ON ds.id = ib.source_id AND ds.org_id = ib.org_id
         INNER JOIN organizations o ON o.id = ib.org_id
         WHERE ib.id = $1`,
        [batchId],
      );
      const row = res.rows[0];
      if (!row) {
        return null;
      }

      let savedLatest: MappingProfileVersion | null = null;
      if (row.header_fingerprint) {
        const savedRes = await client.query<MappingProfileRow>(
          `SELECT id, source_id, header_fingerprint, version, config, config_hash, created_by, created_at
           FROM mapping_profiles
           WHERE source_id = $1 AND header_fingerprint = $2
           ORDER BY version DESC
           LIMIT 1`,
          [row.source_id, row.header_fingerprint],
        );
        if (savedRes.rows[0]) {
          savedLatest = mapProfileVersion(savedRes.rows[0]);
        }
      }

      return {
        status: row.status,
        sourceId: row.source_id,
        sourceKind: row.source_kind,
        headerFingerprint: row.header_fingerprint,
        preview: row.preview,
        mappingSnapshot: row.mapping_snapshot,
        savedLatest,
        orgDefaults: {
          defaultCurrency: row.default_currency,
          timezone: row.timezone,
        },
      };
    });
  },

  async applyBatchMapping(
    client: PoolClient,
    ctx: TenantContext,
    params: {
      batchId: string;
      expectedVersion: number;
      profile: MappingProfile;
      saveAsProfile: boolean;
      requestId: string;
    },
  ): Promise<{
    sourceId: string;
    headerFingerprint: string;
    preview: ImportPreview;
    orgDefaults: OrgDefaults;
    profileId: string | null;
    profileVersion: number | null;
  }> {
    const batchRes = await client.query<{
      id: string;
      source_id: string;
      source_kind: DataSourceKind;
      status: ImportBatchStatus;
      header_fingerprint: string | null;
      preview: ImportPreview | null;
      version: number;
      default_currency: string;
      timezone: string;
    }>(
      `SELECT ib.id, ib.source_id, ds.kind AS source_kind, ib.status,
              ib.header_fingerprint, ib.preview, ib.version,
              o.default_currency, o.timezone
       FROM import_batches ib
       INNER JOIN data_sources ds ON ds.id = ib.source_id AND ds.org_id = ib.org_id
       INNER JOIN organizations o ON o.id = ib.org_id
       WHERE ib.id = $1
       FOR UPDATE OF ib`,
      [params.batchId],
    );

    const batch = batchRes.rows[0];
    if (!batch) {
      throw new AppError({
        status: 404,
        code: 'not_found',
        title: 'Not Found',
        detail: 'Import batch not found',
      });
    }

    if (batch.status !== 'previewed' && batch.status !== 'mapped' && batch.status !== 'validated') {
      throw new AppError({
        status: 409,
        code: 'import_state_invalid',
        title: 'Conflict',
        detail: `Cannot map import batch in status "${batch.status}"`,
      });
    }

    if (batch.version !== params.expectedVersion) {
      throw new AppError({
        status: 409,
        code: 'version_conflict',
        title: 'Conflict',
        detail: `Batch version conflict: expected ${params.expectedVersion}, current ${batch.version}`,
      });
    }

    if (!batch.preview || !batch.header_fingerprint) {
      throw new AppError({
        status: 409,
        code: 'import_state_invalid',
        title: 'Conflict',
        detail: 'Batch preview is not available',
      });
    }

    validateProfileAgainstBatchPreview(params.profile, batch.source_kind, batch.preview);

    let profileId: string | null = null;
    let profileVersion: number | null = null;

    if (params.saveAsProfile) {
      const configHash = hashMappingConfig(params.profile);
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtext($1 || ':' || $2 || ':' || $3))`,
        [ctx.orgId, batch.source_id, batch.header_fingerprint],
      );

      const existing = await client.query<{ id: string; version: number }>(
        `SELECT id, version
         FROM mapping_profiles
         WHERE source_id = $1 AND header_fingerprint = $2 AND config_hash = $3`,
        [batch.source_id, batch.header_fingerprint, configHash],
      );

      if (existing.rows[0]) {
        profileId = existing.rows[0].id;
        profileVersion = existing.rows[0].version;
      } else {
        const nextRes = await client.query<{ next_ver: number }>(
          `SELECT COALESCE(MAX(version), 0)::int + 1 AS next_ver
           FROM mapping_profiles
           WHERE source_id = $1 AND header_fingerprint = $2`,
          [batch.source_id, batch.header_fingerprint],
        );
        const nextVersion = nextRes.rows[0]!.next_ver;

        const inserted = await client.query<{ id: string; version: number }>(
          `INSERT INTO mapping_profiles
             (org_id, source_id, header_fingerprint, version, config, config_hash, created_by)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
           RETURNING id, version`,
          [
            ctx.orgId,
            batch.source_id,
            batch.header_fingerprint,
            nextVersion,
            JSON.stringify(params.profile),
            configHash,
            ctx.userId,
          ],
        );

        profileId = inserted.rows[0]!.id;
        profileVersion = inserted.rows[0]!.version;

        await writeAuditEvent(client, ctx, {
          action: 'mapping_profile.created',
          entityType: 'mapping_profile',
          entityId: profileId,
          after: {
            sourceId: batch.source_id,
            headerFingerprint: batch.header_fingerprint,
            version: profileVersion,
            configHash,
          },
          requestId: params.requestId,
        });
      }
    }

    const updateRes = await client.query<{ id: string }>(
      `UPDATE import_batches
       SET status = 'mapped',
           mapping_profile_id = $3,
           mapping_snapshot = $4::jsonb,
           mapped_at = now(),
           validation_report = NULL,
           validated_at = NULL,
           valid_row_count = NULL,
           duplicate_row_count = NULL,
           row_count = NULL,
           error_count = NULL,
           version = version + 1,
           updated_at = now()
       WHERE id = $1 AND version = $2
       RETURNING id`,
      [batch.id, batch.version, profileId, JSON.stringify(params.profile)],
    );

    if (updateRes.rowCount === 0) {
      throw new AppError({
        status: 409,
        code: 'version_conflict',
        title: 'Conflict',
        detail: 'Batch version changed concurrently',
      });
    }

    if (batch.status === 'validated') {
      await writeAuditEvent(client, ctx, {
        action: 'import.validation_reset',
        entityType: 'import_batch',
        entityId: batch.id,
        after: { reason: 'remapped' },
        requestId: params.requestId,
      });
    }

    await writeAuditEvent(client, ctx, {
      action: 'import.mapped',
      entityType: 'import_batch',
      entityId: batch.id,
      after: {
        profileId,
        profileVersion,
        headerFingerprint: batch.header_fingerprint,
        amountMode: params.profile.amount.mode,
        fields: Object.keys(params.profile.fields),
      },
      requestId: params.requestId,
    });

    return {
      sourceId: batch.source_id,
      headerFingerprint: batch.header_fingerprint,
      preview: batch.preview,
      orgDefaults: {
        defaultCurrency: batch.default_currency,
        timezone: batch.timezone,
      },
      profileId,
      profileVersion,
    };
  },
};

