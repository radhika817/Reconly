-- Phase 2, step 5: Whole-file validation report columns on import_batches and imports.validate queue.

ALTER TABLE import_batches
  ADD COLUMN validation_report jsonb,
  ADD COLUMN validated_at timestamptz,
  ADD COLUMN valid_row_count bigint,
  ADD COLUMN duplicate_row_count bigint;

COMMENT ON COLUMN import_batches.validation_report IS 'Structured validation report (counts, issueCounts, bounded sample rows <= 100). Protected by RLS; never logged.';
COMMENT ON COLUMN import_batches.validated_at IS 'Timestamp when the whole-file validation job last completed.';
COMMENT ON COLUMN import_batches.valid_row_count IS 'Number of data records in the file that passed normalization without error issues.';
COMMENT ON COLUMN import_batches.duplicate_row_count IS 'Number of byte-identical duplicate data records detected within the file.';

-- Pre-create imports.validate queue as owner so reconly_app never needs DDL privileges on pgboss.
SELECT pgboss.create_queue(
  'imports.validate',
  '{"policy":"standard","retryLimit":3,"retryDelay":1,"retryBackoff":true,"expireInSeconds":600}'::jsonb
);

