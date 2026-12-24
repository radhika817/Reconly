-- Phase 3, step 3e: Immutable versioned rule_sets and append-only rule_set_activations.

CREATE TABLE rule_sets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  version int NOT NULL
    CONSTRAINT chk_rule_sets_version_positive
      CHECK (version >= 1),
  config jsonb NOT NULL,
  config_hash text NOT NULL
    CONSTRAINT chk_rule_sets_config_hash
      CHECK (config_hash ~ '^[0-9a-f]{64}$'),
  note text
    CONSTRAINT chk_rule_sets_note_length
      CHECK (note IS NULL OR char_length(note) <= 300),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_rule_sets_org_version
    UNIQUE (org_id, version),
  CONSTRAINT uq_rule_sets_org_config_hash
    UNIQUE (org_id, config_hash),
  CONSTRAINT uq_rule_sets_id_org
    UNIQUE (id, org_id)
);

COMMENT ON TABLE rule_sets IS 'Immutable versioned reconciliation rule set documents per organization.';
COMMENT ON COLUMN rule_sets.version IS 'Server-assigned monotonically increasing 1-based version per organization.';
COMMENT ON COLUMN rule_sets.config IS 'Validated RuleSet JSON document including its assigned version.';
COMMENT ON COLUMN rule_sets.config_hash IS 'SHA-256 hex of canonicalized config JSON without version, used for deduplication.';
COMMENT ON COLUMN rule_sets.note IS 'Optional human-readable note (max 300 chars).';
COMMENT ON CONSTRAINT uq_rule_sets_org_version ON rule_sets IS 'Ensures unique rule set version numbers per organization.';
COMMENT ON CONSTRAINT uq_rule_sets_org_config_hash ON rule_sets IS 'Deduplicates identical rule set configurations per organization.';
COMMENT ON CONSTRAINT uq_rule_sets_id_org ON rule_sets IS 'Supports composite foreign keys from rule_set_activations and future recon_runs.';

ALTER TABLE rule_sets ENABLE ROW LEVEL SECURITY;
ALTER TABLE rule_sets FORCE ROW LEVEL SECURITY;

CREATE POLICY rule_sets_tenant_select ON rule_sets
  FOR SELECT
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY rule_sets_tenant_select ON rule_sets IS 'Fail-closed tenant read isolation for rule_sets.';

CREATE POLICY rule_sets_tenant_insert ON rule_sets
  FOR INSERT
  TO reconly_app
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY rule_sets_tenant_insert ON rule_sets IS 'Fail-closed tenant insert isolation for immutable rule_sets.';

REVOKE ALL ON rule_sets FROM PUBLIC;
GRANT SELECT, INSERT ON rule_sets TO reconly_app;

CREATE TABLE rule_set_activations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  rule_set_id uuid NOT NULL,
  activated_by uuid NOT NULL REFERENCES users(id),
  activated_at timestamptz NOT NULL DEFAULT now(),
  reason text
    CONSTRAINT chk_rule_set_activations_reason_length
      CHECK (reason IS NULL OR char_length(reason) <= 300),
  CONSTRAINT fk_rule_set_activations_rule_set_org
    FOREIGN KEY (rule_set_id, org_id) REFERENCES rule_sets (id, org_id)
);

COMMENT ON TABLE rule_set_activations IS 'Append-only activation history for organization rule sets; latest row is current.';
COMMENT ON COLUMN rule_set_activations.rule_set_id IS 'Rule set activated for this organization.';
COMMENT ON COLUMN rule_set_activations.reason IS 'Optional reason for activation (max 300 chars).';
COMMENT ON CONSTRAINT fk_rule_set_activations_rule_set_org ON rule_set_activations IS 'Guarantees activated rule set belongs to the same organization.';

CREATE INDEX idx_rule_set_activations_org_activated_at
  ON rule_set_activations (org_id, activated_at DESC, id DESC);

ALTER TABLE rule_set_activations ENABLE ROW LEVEL SECURITY;
ALTER TABLE rule_set_activations FORCE ROW LEVEL SECURITY;

CREATE POLICY rule_set_activations_tenant_select ON rule_set_activations
  FOR SELECT
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY rule_set_activations_tenant_select ON rule_set_activations IS 'Fail-closed tenant read isolation for rule_set_activations.';

CREATE POLICY rule_set_activations_tenant_insert ON rule_set_activations
  FOR INSERT
  TO reconly_app
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY rule_set_activations_tenant_insert ON rule_set_activations IS 'Fail-closed tenant insert isolation for append-only rule_set_activations.';

REVOKE ALL ON rule_set_activations FROM PUBLIC;
GRANT SELECT, INSERT ON rule_set_activations TO reconly_app;

