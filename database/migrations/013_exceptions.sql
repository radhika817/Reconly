-- Phase 3, step 3g: Exceptions, append-only exception_events, and recon_runs.exceptions_synced_at.

ALTER TABLE recon_runs
  ADD COLUMN exceptions_synced_at timestamptz;

COMMENT ON COLUMN recon_runs.exceptions_synced_at IS 'Timestamp when exceptions were synchronized for this succeeded run.';

CREATE TABLE exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  match_group_id uuid NOT NULL,
  outcome text NOT NULL
    CONSTRAINT chk_exceptions_outcome
      CHECK (outcome IN (
        'MATCHED',
        'FEE_OR_TAX_DIFFERENCE',
        'AMOUNT_MISMATCH',
        'AMBIGUOUS',
        'REQUIRES_REVIEW',
        'MISSING_IN_BANK',
        'MISSING_IN_GATEWAY',
        'PENDING_OR_DELAYED',
        'DUPLICATE',
        'IGNORED'
      )),
  severity text NOT NULL
    CONSTRAINT chk_exceptions_severity
      CHECK (severity IN ('low', 'medium', 'high')),
  status text NOT NULL DEFAULT 'open'
    CONSTRAINT chk_exceptions_status
      CHECK (status IN ('open', 'in_investigation', 'resolution_proposed', 'pending_approval', 'resolved')),
  resolution_kind text
    CONSTRAINT chk_exceptions_resolution_kind
      CHECK (resolution_kind IS NULL OR resolution_kind IN ('auto_resolved_by_match', 'superseded_by_run', 'human')),
  assignee_id uuid REFERENCES users(id),
  opened_run_id uuid NOT NULL,
  last_run_id uuid NOT NULL,
  fingerprint text NOT NULL
    CONSTRAINT chk_exceptions_fingerprint_hex
      CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  version int NOT NULL DEFAULT 1
    CONSTRAINT chk_exceptions_version_positive
      CHECK (version >= 1),
  basis_minor bigint NOT NULL
    CONSTRAINT chk_exceptions_basis_nonneg
      CHECK (basis_minor >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  CONSTRAINT chk_exceptions_resolution_status
    CHECK (
      (status = 'resolved' AND resolution_kind IS NOT NULL)
      OR (status <> 'resolved' AND resolution_kind IS NULL)
    ),
  CONSTRAINT fk_exceptions_match_group_org
    FOREIGN KEY (match_group_id, org_id) REFERENCES match_groups (id, org_id),
  CONSTRAINT fk_exceptions_opened_run_org
    FOREIGN KEY (opened_run_id, org_id) REFERENCES recon_runs (id, org_id),
  CONSTRAINT fk_exceptions_last_run_org
    FOREIGN KEY (last_run_id, org_id) REFERENCES recon_runs (id, org_id),
  CONSTRAINT uq_exceptions_org_fingerprint
    UNIQUE (org_id, fingerprint),
  CONSTRAINT uq_exceptions_id_org
    UNIQUE (id, org_id)
);

CREATE INDEX idx_exceptions_org_status_severity
  ON exceptions (org_id, status, severity);

CREATE INDEX idx_exceptions_org_outcome
  ON exceptions (org_id, outcome);

CREATE INDEX idx_exceptions_org_last_run
  ON exceptions (org_id, last_run_id);

COMMENT ON TABLE exceptions IS 'Continuity-tracked reconciliation exceptions keyed by sorted member transaction IDs.';
COMMENT ON COLUMN exceptions.match_group_id IS 'Current match_group representing this exception in last_run_id.';
COMMENT ON COLUMN exceptions.fingerprint IS 'SHA-256 hex of sorted member transaction IDs joined by U+001F (excludes outcome for continuity).';
COMMENT ON COLUMN exceptions.basis_minor IS 'Non-negative minor-unit amount used to derive severity.';
COMMENT ON CONSTRAINT fk_exceptions_match_group_org ON exceptions IS 'Ensures match_group_id belongs to the same organization.';
COMMENT ON CONSTRAINT fk_exceptions_opened_run_org ON exceptions IS 'Ensures opened_run_id belongs to the same organization.';
COMMENT ON CONSTRAINT fk_exceptions_last_run_org ON exceptions IS 'Ensures last_run_id belongs to the same organization.';

ALTER TABLE exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE exceptions FORCE ROW LEVEL SECURITY;

CREATE POLICY exceptions_tenant_select ON exceptions
  FOR SELECT
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY exceptions_tenant_select ON exceptions IS 'Fail-closed tenant read isolation for exceptions.';

CREATE POLICY exceptions_tenant_insert ON exceptions
  FOR INSERT
  TO reconly_app
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY exceptions_tenant_insert ON exceptions IS 'Fail-closed tenant insert isolation for exceptions.';

CREATE POLICY exceptions_tenant_update ON exceptions
  FOR UPDATE
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY exceptions_tenant_update ON exceptions IS 'Fail-closed tenant update isolation for exceptions.';

REVOKE ALL ON exceptions FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON exceptions TO reconly_app;

CREATE TABLE exception_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  exception_id uuid NOT NULL,
  type text NOT NULL
    CONSTRAINT chk_exception_events_type
      CHECK (type IN (
        'opened',
        'relinked',
        'outcome_changed',
        'severity_changed',
        'auto_resolved_by_match',
        'superseded_by_run'
      )),
  actor_id uuid REFERENCES users(id),
  body jsonb NOT NULL DEFAULT '{}'::jsonb,
  run_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_exception_events_exception_org
    FOREIGN KEY (exception_id, org_id) REFERENCES exceptions (id, org_id),
  CONSTRAINT fk_exception_events_run_org
    FOREIGN KEY (run_id, org_id) REFERENCES recon_runs (id, org_id)
);

CREATE INDEX idx_exception_events_org_exc_created
  ON exception_events (org_id, exception_id, created_at DESC, id DESC);

COMMENT ON TABLE exception_events IS 'Append-only audit trail of exception lifecycle events (system and run transitions).';
COMMENT ON COLUMN exception_events.actor_id IS 'Null for system-generated run events.';
COMMENT ON COLUMN exception_events.body IS 'Structured non-secret event payload (IDs, outcomes, severities, amounts only).';
COMMENT ON CONSTRAINT fk_exception_events_exception_org ON exception_events IS 'Ensures exception_id belongs to the same organization.';
COMMENT ON CONSTRAINT fk_exception_events_run_org ON exception_events IS 'Ensures run_id belongs to the same organization when set.';

ALTER TABLE exception_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE exception_events FORCE ROW LEVEL SECURITY;

CREATE POLICY exception_events_tenant_select ON exception_events
  FOR SELECT
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY exception_events_tenant_select ON exception_events IS 'Fail-closed tenant read isolation for exception_events.';

CREATE POLICY exception_events_tenant_insert ON exception_events
  FOR INSERT
  TO reconly_app
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY exception_events_tenant_insert ON exception_events IS 'Fail-closed tenant insert isolation for append-only exception_events.';

REVOKE ALL ON exception_events FROM PUBLIC;
GRANT SELECT, INSERT ON exception_events TO reconly_app;

