-- Phase 2, Step 2: Data sources and import batches (upload side of ingestion).

-- 1. data_sources: configured gateway or bank CSV source formats per organization.
CREATE TABLE data_sources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id),
  kind TEXT NOT NULL CHECK (kind IN ('gateway', 'bank')),
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  mapping_profile JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID NOT NULL REFERENCES users(id),
  CONSTRAINT uq_data_sources_org_name UNIQUE (org_id, name),
  -- Supports composite foreign keys from child tables to enforce same-org ownership.
  CONSTRAINT uq_data_sources_id_org UNIQUE (id, org_id)
);

COMMENT ON TABLE data_sources IS 'Tenant-scoped payment gateway or bank statement sources and their saved column mapping profiles.';
COMMENT ON COLUMN data_sources.kind IS 'Source side: gateway or bank.';
COMMENT ON COLUMN data_sources.mapping_profile IS 'Saved column mapping configuration (populated in the mapping step).';
COMMENT ON CONSTRAINT uq_data_sources_id_org ON data_sources IS 'Composite key referenced by import_batches to guarantee same-organization ownership.';

ALTER TABLE data_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_sources FORCE ROW LEVEL SECURITY;

CREATE POLICY data_sources_select_org ON data_sources
  FOR SELECT
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY data_sources_select_org ON data_sources IS 'Allow reading data sources only for the active transaction app.org_id.';

CREATE POLICY data_sources_insert_org ON data_sources
  FOR INSERT
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY data_sources_insert_org ON data_sources IS 'Allow creating data sources only for the active transaction app.org_id.';

CREATE POLICY data_sources_update_org ON data_sources
  FOR UPDATE
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY data_sources_update_org ON data_sources IS 'Allow updating data sources only for the active transaction app.org_id.';

REVOKE ALL ON data_sources FROM reconly_app;
GRANT SELECT, INSERT, UPDATE ON data_sources TO reconly_app;

-- 2. import_batches: uploaded CSV files tracked by checksum for idempotent ingestion.
CREATE TABLE import_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id),
  source_id UUID NOT NULL,
  file_sha256 TEXT NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  storage_key TEXT NOT NULL,
  original_filename TEXT NOT NULL CHECK (char_length(original_filename) BETWEEN 1 AND 255),
  size_bytes BIGINT NOT NULL CHECK (size_bytes >= 0),
  status TEXT NOT NULL DEFAULT 'uploaded'
    CHECK (status IN ('uploaded', 'previewed', 'mapped', 'validated', 'committed', 'failed', 'cancelled')),
  row_count BIGINT CHECK (row_count IS NULL OR row_count >= 0),
  error_count BIGINT CHECK (error_count IS NULL OR error_count >= 0),
  uploaded_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INT NOT NULL DEFAULT 1 CHECK (version >= 1),
  CONSTRAINT fk_import_batches_source_org
    FOREIGN KEY (source_id, org_id) REFERENCES data_sources(id, org_id),
  CONSTRAINT uq_import_batches_org_source_sha256
    UNIQUE (org_id, source_id, file_sha256)
);

COMMENT ON TABLE import_batches IS 'Uploaded CSV import batches; deduplicated per (org_id, source_id, file_sha256).';
COMMENT ON COLUMN import_batches.file_sha256 IS 'Lower-case hex SHA-256 digest of the uploaded file bytes.';
COMMENT ON COLUMN import_batches.storage_key IS 'Internal object/file storage key; never exposed in API responses.';
COMMENT ON COLUMN import_batches.original_filename IS 'Sanitized display filename only; never used for storage paths.';
COMMENT ON CONSTRAINT fk_import_batches_source_org ON import_batches IS 'Guarantees source_id belongs to the same org_id as the import batch.';
COMMENT ON CONSTRAINT uq_import_batches_org_source_sha256 ON import_batches IS 'Enforces checksum-based idempotent uploads per source.';

CREATE INDEX idx_import_batches_org_created ON import_batches (org_id, created_at DESC, id DESC);
CREATE INDEX idx_import_batches_org_source ON import_batches (org_id, source_id);

ALTER TABLE import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_batches FORCE ROW LEVEL SECURITY;

CREATE POLICY import_batches_select_org ON import_batches
  FOR SELECT
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY import_batches_select_org ON import_batches IS 'Allow reading import batches only for the active transaction app.org_id.';

CREATE POLICY import_batches_insert_org ON import_batches
  FOR INSERT
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY import_batches_insert_org ON import_batches IS 'Allow creating import batches only for the active transaction app.org_id.';

CREATE POLICY import_batches_update_org ON import_batches
  FOR UPDATE
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY import_batches_update_org ON import_batches IS 'Allow updating import batch state only for the active transaction app.org_id.';

REVOKE ALL ON import_batches FROM reconly_app;
GRANT SELECT, INSERT, UPDATE ON import_batches TO reconly_app;

