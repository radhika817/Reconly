-- Phase 2, step 4: Versioned append-only mapping_profiles and import_batches mapping snapshot.

CREATE TABLE mapping_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  source_id uuid NOT NULL,
  header_fingerprint text NOT NULL
    CONSTRAINT chk_mapping_profiles_header_fingerprint
      CHECK (header_fingerprint ~ '^[0-9a-f]{64}$'),
  version int NOT NULL
    CONSTRAINT chk_mapping_profiles_version_positive
      CHECK (version >= 1),
  config jsonb NOT NULL,
  config_hash text NOT NULL
    CONSTRAINT chk_mapping_profiles_config_hash
      CHECK (config_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_mapping_profiles_source_org
    FOREIGN KEY (source_id, org_id) REFERENCES data_sources (id, org_id),
  CONSTRAINT uq_mapping_profiles_org_source_fp_version
    UNIQUE (org_id, source_id, header_fingerprint, version),
  CONSTRAINT uq_mapping_profiles_org_source_fp_hash
    UNIQUE (org_id, source_id, header_fingerprint, config_hash),
  CONSTRAINT uq_mapping_profiles_id_org
    UNIQUE (id, org_id)
);

COMMENT ON TABLE mapping_profiles IS 'Append-only versioned column mapping profiles keyed by (org_id, source_id, header_fingerprint).';
COMMENT ON COLUMN mapping_profiles.header_fingerprint IS 'Order-sensitive SHA-256 hex of normalized CSV headers from the preview.';
COMMENT ON COLUMN mapping_profiles.version IS 'Monotonically increasing 1-based version per (org_id, source_id, header_fingerprint).';
COMMENT ON COLUMN mapping_profiles.config IS 'Validated MappingProfile JSON document (schemaVersion 1).';
COMMENT ON COLUMN mapping_profiles.config_hash IS 'SHA-256 hex of canonicalized config JSON used to deduplicate identical saves.';

ALTER TABLE mapping_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE mapping_profiles FORCE ROW LEVEL SECURITY;

CREATE POLICY mapping_profiles_tenant_select ON mapping_profiles
  FOR SELECT
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY mapping_profiles_tenant_select ON mapping_profiles IS 'Fail-closed tenant read isolation for mapping_profiles.';

CREATE POLICY mapping_profiles_tenant_insert ON mapping_profiles
  FOR INSERT
  TO reconly_app
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY mapping_profiles_tenant_insert ON mapping_profiles IS 'Fail-closed tenant insert isolation for append-only mapping_profiles.';

REVOKE ALL ON mapping_profiles FROM PUBLIC;
GRANT SELECT, INSERT ON mapping_profiles TO reconly_app;

-- Mark legacy data_sources.mapping_profile as deprecated without dropping the column.
COMMENT ON COLUMN data_sources.mapping_profile IS 'DEPRECATED in Phase 2 step 4: superseded by append-only mapping_profiles table.';

-- Add mapping snapshot references to import_batches.
ALTER TABLE import_batches
  ADD COLUMN mapping_profile_id uuid,
  ADD COLUMN mapping_snapshot jsonb,
  ADD COLUMN mapped_at timestamptz,
  ADD CONSTRAINT fk_import_batches_mapping_profile_org
    FOREIGN KEY (mapping_profile_id, org_id) REFERENCES mapping_profiles (id, org_id);

COMMENT ON COLUMN import_batches.mapping_profile_id IS 'Optional reference to the saved mapping_profiles row when saveAsProfile was true.';
COMMENT ON COLUMN import_batches.mapping_snapshot IS 'Immutable snapshot of the MappingProfile config applied when mapping this batch.';
COMMENT ON COLUMN import_batches.mapped_at IS 'Timestamp when the batch was last mapped.';

