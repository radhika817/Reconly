-- Phase 4, step 4a: Append-only decisions table, four-eyes trigger, exception workflow columns, and widened event types.

CREATE TABLE decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  exception_id uuid NOT NULL,
  kind text NOT NULL
    CONSTRAINT chk_decisions_kind
      CHECK (kind IN ('proposal', 'approval', 'rejection', 'direct')),
  action text NOT NULL
    CONSTRAINT chk_decisions_action
      CHECK (action IN ('resolve', 'exclude')),
  reason_code text NOT NULL,
  note text
    CONSTRAINT chk_decisions_note_len
      CHECK (note IS NULL OR char_length(note) <= 1000),
  actor_id uuid NOT NULL REFERENCES users(id),
  proposal_id uuid,
  requires_approval boolean NOT NULL,
  threshold_minor bigint,
  basis_minor bigint NOT NULL
    CONSTRAINT chk_decisions_basis_nonneg
      CHECK (basis_minor >= 0),
  original_outcome text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_decisions_id_org
    UNIQUE (id, org_id),
  CONSTRAINT uq_decisions_id_exc_org
    UNIQUE (id, exception_id, org_id),
  CONSTRAINT fk_decisions_exception_org
    FOREIGN KEY (exception_id, org_id) REFERENCES exceptions (id, org_id),
  CONSTRAINT fk_decisions_proposal_same_exc
    FOREIGN KEY (proposal_id, exception_id, org_id) REFERENCES decisions (id, exception_id, org_id),
  CONSTRAINT chk_decisions_proposal_ref
    CHECK (
      (kind IN ('approval', 'rejection') AND proposal_id IS NOT NULL)
      OR (kind IN ('proposal', 'direct') AND proposal_id IS NULL)
    )
);

CREATE UNIQUE INDEX uq_decisions_proposal_decided_once
  ON decisions (proposal_id)
  WHERE kind IN ('approval', 'rejection');

CREATE INDEX idx_decisions_org_exc_created
  ON decisions (org_id, exception_id, created_at DESC, id DESC);

COMMENT ON TABLE decisions IS 'Append-only workflow decisions (proposals, four-eyes approvals/rejections, and direct resolutions).';
COMMENT ON COLUMN decisions.proposal_id IS 'Referenced proposal within the same exception and org for approval/rejection rows.';
COMMENT ON COLUMN decisions.threshold_minor IS 'Active rule set approval.reviewerRequiredAboveMinor snapshot at decision time.';
COMMENT ON COLUMN decisions.original_outcome IS 'Exception outcome prior to resolution/exclusion, used if reopened.';

CREATE OR REPLACE FUNCTION enforce_decisions_four_eyes()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_proposer_id uuid;
  v_proposal_kind text;
BEGIN
  IF NEW.kind IN ('approval', 'rejection') THEN
    SELECT actor_id, kind
      INTO v_proposer_id, v_proposal_kind
      FROM decisions
      WHERE id = NEW.proposal_id
        AND exception_id = NEW.exception_id
        AND org_id = NEW.org_id;

    IF v_proposer_id IS NULL OR v_proposal_kind <> 'proposal' THEN
      RAISE EXCEPTION 'invalid_proposal_reference: proposal_id must reference a proposal on the same exception'
        USING ERRCODE = 'P0001';
    END IF;

    IF v_proposer_id = NEW.actor_id THEN
      RAISE EXCEPTION 'four_eyes_violation: approver or rejecter must differ from proposer'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_decisions_four_eyes
  BEFORE INSERT ON decisions
  FOR EACH ROW
  EXECUTE FUNCTION enforce_decisions_four_eyes();

ALTER TABLE decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE decisions FORCE ROW LEVEL SECURITY;

CREATE POLICY decisions_tenant_select ON decisions
  FOR SELECT
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY decisions_tenant_select ON decisions IS 'Fail-closed tenant read isolation for decisions.';

CREATE POLICY decisions_tenant_insert ON decisions
  FOR INSERT
  TO reconly_app
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

COMMENT ON POLICY decisions_tenant_insert ON decisions IS 'Fail-closed tenant insert isolation for append-only decisions.';

REVOKE ALL ON decisions FROM PUBLIC;
GRANT SELECT, INSERT ON decisions TO reconly_app;

ALTER TABLE exceptions
  ADD COLUMN pending_decision_id uuid,
  ADD COLUMN resolution_action text
    CONSTRAINT chk_exceptions_resolution_action
      CHECK (resolution_action IS NULL OR resolution_action IN ('resolve', 'exclude')),
  ADD COLUMN resolution_reason text,
  ADD CONSTRAINT fk_exceptions_pending_decision_org
    FOREIGN KEY (pending_decision_id, id, org_id) REFERENCES decisions (id, exception_id, org_id);

COMMENT ON COLUMN exceptions.pending_decision_id IS 'Active proposal decision awaiting four-eyes review when status is pending_approval.';
COMMENT ON COLUMN exceptions.resolution_action IS 'Human resolution action (resolve or exclude) when resolved by a human.';
COMMENT ON COLUMN exceptions.resolution_reason IS 'Reason code or summary recorded upon human resolution.';

ALTER TABLE exceptions
  DROP CONSTRAINT chk_exceptions_outcome,
  ADD CONSTRAINT chk_exceptions_outcome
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
      'IGNORED',
      'IGNORED_OR_EXCLUDED'
    ));

ALTER TABLE exception_events
  DROP CONSTRAINT chk_exception_events_type,
  ADD CONSTRAINT chk_exception_events_type
    CHECK (type IN (
      'opened',
      'relinked',
      'outcome_changed',
      'severity_changed',
      'auto_resolved_by_match',
      'superseded_by_run',
      'started',
      'assigned',
      'unassigned',
      'note_added',
      'proposed',
      'approved',
      'rejected',
      'resolved',
      'excluded',
      'reopened'
    ));

