-- Phase 3, step 3f: Reconciliation runs, match groups, match group members, and recon.run queue.

ALTER TABLE transactions
  ADD CONSTRAINT uq_transactions_id_org UNIQUE (id, org_id);

COMMENT ON CONSTRAINT uq_transactions_id_org ON transactions IS 'Supports composite foreign keys from match_group_members.';

CREATE TABLE recon_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  rule_set_id uuid NOT NULL,
  engine_version text NOT NULL,
  scope jsonb NOT NULL,
  as_of date NOT NULL,
  input_fingerprint text
    CONSTRAINT chk_recon_runs_input_fingerprint_hex
      CHECK (input_fingerprint IS NULL OR input_fingerprint ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'queued'
    CONSTRAINT chk_recon_runs_status
      CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  job_id uuid,
  transaction_count bigint,
  summary jsonb,
  failure_code text,
  failure_message text
    CONSTRAINT chk_recon_runs_failure_message_len
      CHECK (failure_message IS NULL OR char_length(failure_message) <= 300),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz,
  CONSTRAINT fk_recon_runs_rule_set_org
    FOREIGN KEY (rule_set_id, org_id) REFERENCES rule_sets (id, org_id),
  CONSTRAINT uq_recon_runs_id_org
    UNIQUE (id, org_id)
);

CREATE UNIQUE INDEX uq_recon_runs_org_fingerprint_succeeded
  ON recon_runs (org_id, input_fingerprint)
  WHERE status = 'succeeded';

CREATE INDEX idx_recon_runs_org_created_id
  ON recon_runs (org_id, created_at DESC, id);

COMMENT ON TABLE recon_runs IS 'Reconciliation run records per organization, tracking scope, rule set, engine version, and summary.';
COMMENT ON COLUMN recon_runs.engine_version IS 'Semantic version of @reconly/engine used to execute the run.';
COMMENT ON COLUMN recon_runs.scope IS 'Scope filters used for the run (dateFrom, dateTo, gatewaySourceIds, bankSourceIds).';
COMMENT ON COLUMN recon_runs.as_of IS 'Explicit YYYY-MM-DD evaluation date passed to the engine (never read from wall clock).';
COMMENT ON COLUMN recon_runs.input_fingerprint IS 'SHA-256 hex of sorted transaction IDs, rule set config_hash, engine_version, and as_of.';
COMMENT ON COLUMN recon_runs.failure_message IS 'Sanitized failure summary (max 300 chars, no stack traces or row data).';
COMMENT ON CONSTRAINT fk_recon_runs_rule_set_org ON recon_runs IS 'Ensures rule_set_id belongs to the same organization.';
COMMENT ON CONSTRAINT uq_recon_runs_id_org ON recon_runs IS 'Supports composite foreign keys from match_groups.';

ALTER TABLE recon_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE recon_runs FORCE ROW LEVEL SECURITY;

CREATE POLICY recon_runs_tenant_select ON recon_runs
  FOR SELECT
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY recon_runs_tenant_select ON recon_runs IS 'Fail-closed tenant read isolation for recon_runs.';

CREATE POLICY recon_runs_tenant_insert ON recon_runs
  FOR INSERT
  TO reconly_app
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY recon_runs_tenant_insert ON recon_runs IS 'Fail-closed tenant insert isolation for recon_runs.';

CREATE POLICY recon_runs_tenant_update ON recon_runs
  FOR UPDATE
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY recon_runs_tenant_update ON recon_runs IS 'Fail-closed tenant update isolation for recon_runs status transitions.';

REVOKE ALL ON recon_runs FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON recon_runs TO reconly_app;

CREATE TABLE match_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  run_id uuid NOT NULL,
  group_index int NOT NULL
    CONSTRAINT chk_match_groups_group_index
      CHECK (group_index >= 0),
  outcome text NOT NULL
    CONSTRAINT chk_match_groups_outcome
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
  rule_id text NOT NULL,
  stage int NOT NULL
    CONSTRAINT chk_match_groups_stage
      CHECK (stage BETWEEN 1 AND 5),
  confidence_class text NOT NULL,
  evidence jsonb NOT NULL,
  expected_minor bigint NOT NULL,
  observed_minor bigint NOT NULL,
  diff_minor bigint NOT NULL,
  CONSTRAINT fk_match_groups_run_org
    FOREIGN KEY (run_id, org_id) REFERENCES recon_runs (id, org_id),
  CONSTRAINT uq_match_groups_run_index
    UNIQUE (run_id, group_index),
  CONSTRAINT uq_match_groups_id_org
    UNIQUE (id, org_id)
);

CREATE INDEX idx_match_groups_run_outcome
  ON match_groups (run_id, outcome);

CREATE INDEX idx_match_groups_org_outcome
  ON match_groups (org_id, outcome);

COMMENT ON TABLE match_groups IS 'Append-only reconciliation match/classification groups produced by a recon_run.';
COMMENT ON COLUMN match_groups.group_index IS 'Deterministic 0-based order of the group within its run.';
COMMENT ON COLUMN match_groups.evidence IS 'Structured non-secret matching/classification evidence produced by @reconly/engine.';
COMMENT ON CONSTRAINT fk_match_groups_run_org ON match_groups IS 'Ensures run_id belongs to the same organization.';
COMMENT ON CONSTRAINT uq_match_groups_id_org ON match_groups IS 'Supports composite foreign keys from match_group_members.';

ALTER TABLE match_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE match_groups FORCE ROW LEVEL SECURITY;

CREATE POLICY match_groups_tenant_select ON match_groups
  FOR SELECT
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY match_groups_tenant_select ON match_groups IS 'Fail-closed tenant read isolation for match_groups.';

CREATE POLICY match_groups_tenant_insert ON match_groups
  FOR INSERT
  TO reconly_app
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY match_groups_tenant_insert ON match_groups IS 'Fail-closed tenant insert isolation for append-only match_groups.';

REVOKE ALL ON match_groups FROM PUBLIC;
GRANT SELECT, INSERT ON match_groups TO reconly_app;

CREATE TABLE match_group_members (
  group_id uuid NOT NULL,
  org_id uuid NOT NULL REFERENCES organizations(id),
  transaction_id uuid NOT NULL,
  role text NOT NULL
    CONSTRAINT chk_match_group_members_role
      CHECK (role IN ('gateway', 'bank', 'fee', 'tax', 'candidate')),
  PRIMARY KEY (group_id, transaction_id),
  CONSTRAINT fk_match_group_members_group_org
    FOREIGN KEY (group_id, org_id) REFERENCES match_groups (id, org_id),
  CONSTRAINT fk_match_group_members_tx_org
    FOREIGN KEY (transaction_id, org_id) REFERENCES transactions (id, org_id)
);

CREATE INDEX idx_match_group_members_org_tx
  ON match_group_members (org_id, transaction_id);

COMMENT ON TABLE match_group_members IS 'Append-only join table linking match_groups to member transactions.';
COMMENT ON CONSTRAINT fk_match_group_members_group_org ON match_group_members IS 'Ensures group_id belongs to the same organization.';
COMMENT ON CONSTRAINT fk_match_group_members_tx_org ON match_group_members IS 'Ensures transaction_id belongs to the same organization.';

ALTER TABLE match_group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE match_group_members FORCE ROW LEVEL SECURITY;

CREATE POLICY match_group_members_tenant_select ON match_group_members
  FOR SELECT
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY match_group_members_tenant_select ON match_group_members IS 'Fail-closed tenant read isolation for match_group_members.';

CREATE POLICY match_group_members_tenant_insert ON match_group_members
  FOR INSERT
  TO reconly_app
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY match_group_members_tenant_insert ON match_group_members IS 'Fail-closed tenant insert isolation for append-only match_group_members.';

REVOKE ALL ON match_group_members FROM PUBLIC;
GRANT SELECT, INSERT ON match_group_members TO reconly_app;

-- Pre-create recon.run queue as owner so reconly_app never needs DDL privileges on pgboss.
SELECT pgboss.create_queue(
  'recon.run',
  '{"policy":"standard","retryLimit":3,"retryDelay":1,"retryBackoff":true,"expireInSeconds":900}'::jsonb
);

