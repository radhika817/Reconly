-- Phase 5, step 5a-fix: Persist currency on match_groups so dashboard summary never joins member/transaction tables.
-- Runs once as the database owner (reconly_app has SELECT and INSERT only on match_groups).

ALTER TABLE match_groups
  ADD COLUMN currency char(3)
    CONSTRAINT chk_match_groups_currency_iso
      CHECK (currency ~ '^[A-Z]{3}$');

-- Owner-run backfill keyed per recon_run using primary-key index lookups on match_group_members
-- and transactions so the backfill cannot degenerate to an O(N^2) plan on stale statistics.
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT id, org_id
    FROM recon_runs
    ORDER BY created_at ASC, id ASC
  LOOP
    UPDATE match_groups mg
    SET currency = (
      SELECT t.currency
      FROM match_group_members m
      JOIN transactions t
        ON t.id = m.transaction_id
       AND t.org_id = m.org_id
      WHERE m.org_id = mg.org_id
        AND m.group_id = mg.id
      ORDER BY m.transaction_id ASC
      LIMIT 1
    )
    WHERE mg.org_id = r.org_id
      AND mg.run_id = r.id
      AND mg.currency IS NULL;
  END LOOP;
END $$;

ALTER TABLE match_groups
  ALTER COLUMN currency SET NOT NULL;

COMMENT ON COLUMN match_groups.currency IS 'Set by the run job from the currency partition; one currency per group by construction.';

-- Supports single-table per-outcome, per-currency dashboard aggregation (getDashboardSummary)
-- via an index-only or bounded range scan without joining match_group_members or transactions.
CREATE INDEX idx_match_groups_org_run_outcome_currency
  ON match_groups (org_id, run_id, outcome, currency);

