-- Phase 2, Step 1: Background jobs tracking and Idempotency-Key storage.

-- 1. jobs: user-facing source of truth for background job status, progress, and errors.
CREATE TABLE jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id),
  type TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  progress_done BIGINT NOT NULL DEFAULT 0 CHECK (progress_done >= 0),
  progress_total BIGINT CHECK (progress_total IS NULL OR progress_total >= 0),
  error_code TEXT,
  error_summary TEXT CHECK (error_summary IS NULL OR char_length(error_summary) <= 500),
  result JSONB,
  queue_job_id TEXT,
  created_by UUID REFERENCES users(id),
  request_id TEXT NOT NULL,
  attempts INT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ
);

COMMENT ON TABLE jobs IS 'Tenant-scoped background job tracking; user-facing source of truth over the pg-boss execution queue.';
COMMENT ON COLUMN jobs.type IS 'Registered job type identifier (e.g. imports.commit, system.echo).';
COMMENT ON COLUMN jobs.error_summary IS 'Sanitized, truncated (<=500 chars) user-safe error summary; never contains stack traces.';
COMMENT ON COLUMN jobs.result IS 'Small structured summary returned by the job handler on completion.';
COMMENT ON COLUMN jobs.queue_job_id IS 'Execution-engine job ID in pgboss for correlation.';
COMMENT ON COLUMN jobs.created_by IS 'Initiating user ID, or NULL for system-initiated jobs.';
COMMENT ON COLUMN jobs.request_id IS 'HTTP request correlation ID that enqueued the job.';

CREATE INDEX idx_jobs_org_created ON jobs (org_id, created_at DESC, id DESC);
CREATE INDEX idx_jobs_org_status ON jobs (org_id, status);

ALTER TABLE jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE jobs FORCE ROW LEVEL SECURITY;

CREATE POLICY jobs_select_org ON jobs
  FOR SELECT
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY jobs_select_org ON jobs IS 'Allow reading jobs only for the active transaction app.org_id.';

CREATE POLICY jobs_insert_org ON jobs
  FOR INSERT
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY jobs_insert_org ON jobs IS 'Allow inserting jobs only for the active transaction app.org_id.';

CREATE POLICY jobs_update_org ON jobs
  FOR UPDATE
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY jobs_update_org ON jobs IS 'Allow updating job status, progress, and results only for the active transaction app.org_id.';

REVOKE ALL ON jobs FROM reconly_app;
GRANT SELECT, INSERT, UPDATE ON jobs TO reconly_app;

-- 2. idempotency_keys: stores deterministic 2xx/4xx responses for POST routes (24h retention).
CREATE TABLE idempotency_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id),
  user_id UUID NOT NULL REFERENCES users(id),
  route TEXT NOT NULL,
  key TEXT NOT NULL CHECK (char_length(key) BETWEEN 1 AND 255 AND key ~ '^[!-~ ]+$'),
  request_hash TEXT NOT NULL,
  response_status INT NOT NULL,
  response_body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, user_id, route, key)
);

COMMENT ON TABLE idempotency_keys IS 'Stores Idempotency-Key responses per (org_id, user_id, route, key). Keys are valid for 24 hours; cleanup runs via a privileged retention job in a later phase.';
COMMENT ON COLUMN idempotency_keys.route IS 'HTTP method and route template, e.g. POST /api/v1/orgs/:orgId/imports.';
COMMENT ON COLUMN idempotency_keys.key IS 'Client-supplied Idempotency-Key header (1..255 printable ASCII characters).';
COMMENT ON COLUMN idempotency_keys.request_hash IS 'Hex SHA-256 hash of the canonicalized JSON request body.';

ALTER TABLE idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE idempotency_keys FORCE ROW LEVEL SECURITY;

CREATE POLICY idempotency_keys_select_org ON idempotency_keys
  FOR SELECT
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY idempotency_keys_select_org ON idempotency_keys IS 'Allow reading idempotency keys only for the active transaction app.org_id.';

CREATE POLICY idempotency_keys_insert_org ON idempotency_keys
  FOR INSERT
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY idempotency_keys_insert_org ON idempotency_keys IS 'Allow inserting idempotency keys only for the active transaction app.org_id.';

REVOKE ALL ON idempotency_keys FROM reconly_app;
GRANT SELECT, INSERT ON idempotency_keys TO reconly_app;

