-- Phase 5, step 5a: CSV exports table, pgboss queue, and transaction explorer indexes.

CREATE TABLE exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  kind text NOT NULL
    CONSTRAINT chk_exports_kind
      CHECK (kind IN ('exceptions', 'transactions', 'run_results')),
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'queued'
    CONSTRAINT chk_exports_status
      CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'expired')),
  job_id uuid,
  storage_key text,
  filename text NOT NULL
    CONSTRAINT chk_exports_filename_len
      CHECK (char_length(filename) BETWEEN 1 AND 255),
  size_bytes bigint
    CONSTRAINT chk_exports_size_nonneg
      CHECK (size_bytes IS NULL OR size_bytes >= 0),
  row_count bigint
    CONSTRAINT chk_exports_row_count_nonneg
      CHECK (row_count IS NULL OR row_count >= 0),
  sha256 text
    CONSTRAINT chk_exports_sha256_hex
      CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
  failure_code text,
  failure_message text
    CONSTRAINT chk_exports_failure_message_len
      CHECK (failure_message IS NULL OR char_length(failure_message) <= 300),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  expires_at timestamptz,
  CONSTRAINT uq_exports_id_org
    UNIQUE (id, org_id)
);

CREATE INDEX idx_exports_org_created
  ON exports (org_id, created_at DESC, id DESC);

COMMENT ON TABLE exports IS 'Tenant-scoped CSV export requests and metadata; files live in private FileStore and expire after EXPORT_TTL_HOURS.';
COMMENT ON COLUMN exports.kind IS 'Export dataset kind: exceptions, transactions, or run_results.';
COMMENT ON COLUMN exports.params IS 'Validated filter/scope parameters used to generate the export.';
COMMENT ON COLUMN exports.storage_key IS 'Internal FileStore key (exports/<orgId>/<uuid>); never exposed in API responses.';
COMMENT ON COLUMN exports.filename IS 'Safe server-generated download filename (reconly-<kind>-<yyyymmdd>-<8hex>.csv).';
COMMENT ON COLUMN exports.sha256 IS 'Lower-case hex SHA-256 digest of the generated CSV file bytes.';
COMMENT ON COLUMN exports.expires_at IS 'Timestamp after which download returns 410 export_expired.';

ALTER TABLE exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE exports FORCE ROW LEVEL SECURITY;

CREATE POLICY exports_tenant_select ON exports
  FOR SELECT
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY exports_tenant_select ON exports IS 'Fail-closed tenant read isolation for exports.';

CREATE POLICY exports_tenant_insert ON exports
  FOR INSERT
  TO reconly_app
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY exports_tenant_insert ON exports IS 'Fail-closed tenant insert isolation for exports.';

CREATE POLICY exports_tenant_update ON exports
  FOR UPDATE
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY exports_tenant_update ON exports IS 'Fail-closed tenant update isolation for exports.';

REVOKE ALL ON exports FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON exports TO reconly_app;

-- Pre-create exports.generate queue as owner (15 minute timeout, 3 retries).
SELECT pgboss.create_queue(
  'exports.generate',
  '{"policy":"standard","retryLimit":3,"retryDelay":1,"retryBackoff":true,"expireInSeconds":900}'::jsonb
);

-- Indexes for Transaction Explorer (GET /transactions) at 200k+ scale:
-- 1. Supports default keyset pagination ordered by (occurred_at DESC, id DESC) without a full sort.
CREATE INDEX idx_transactions_org_occurred_id
  ON transactions (org_id, occurred_at DESC, id DESC);

-- 2. Supports kind-filtered explorer queries ordered by (occurred_at DESC, id DESC).
CREATE INDEX idx_transactions_org_kind_occurred
  ON transactions (org_id, kind, occurred_at DESC, id DESC);

-- 3. Supports exact reference OR reference_alt lookup via BitmapOr index scan alongside idx_transactions_org_reference.
CREATE INDEX idx_transactions_org_reference_alt
  ON transactions (org_id, reference_alt)
  WHERE reference_alt IS NOT NULL;
