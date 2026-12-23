-- Phase 2, step 3: CSV parsing and preview metadata on import_batches, plus imports.preview queue.

ALTER TABLE import_batches
  ADD COLUMN detected_encoding text,
  ADD COLUMN detected_delimiter text
    CONSTRAINT chk_import_batches_detected_delimiter
      CHECK (detected_delimiter IS NULL OR detected_delimiter IN ('comma', 'semicolon', 'tab', 'pipe')),
  ADD COLUMN header_fingerprint text
    CONSTRAINT chk_import_batches_header_fingerprint
      CHECK (header_fingerprint IS NULL OR header_fingerprint ~ '^[0-9a-f]{64}$'),
  ADD COLUMN preview jsonb,
  ADD COLUMN previewed_at timestamptz,
  ADD COLUMN failure_code text,
  ADD COLUMN failure_message text
    CONSTRAINT chk_import_batches_failure_message_len
      CHECK (failure_message IS NULL OR char_length(failure_message) <= 300);

COMMENT ON COLUMN import_batches.detected_encoding IS 'Detected or assumed character encoding of the CSV sample (utf-8 or windows-1252).';
COMMENT ON COLUMN import_batches.detected_delimiter IS 'Detected CSV field delimiter: comma, semicolon, tab, or pipe.';
COMMENT ON COLUMN import_batches.header_fingerprint IS 'Lowercase SHA-256 hex of normalized headers joined by U+001F (order-sensitive).';
COMMENT ON COLUMN import_batches.preview IS 'Bounded preview JSON (columns, types, up to 50 sample rows, warnings). Protected by RLS; never logged.';
COMMENT ON COLUMN import_batches.previewed_at IS 'Timestamp when the preview job last populated preview metadata.';
COMMENT ON COLUMN import_batches.failure_code IS 'Stable machine-readable code when batch processing transitions to failed.';
COMMENT ON COLUMN import_batches.failure_message IS 'Sanitized failure summary (max 300 chars; never contains file content or stack traces).';

-- Supports later mapping-profile reuse by matching (org_id, source_id, header_fingerprint).
CREATE INDEX idx_import_batches_org_source_fingerprint
  ON import_batches (org_id, source_id, header_fingerprint)
  WHERE header_fingerprint IS NOT NULL;

-- Pre-create the imports.preview queue as owner so reconly_app never needs DDL privileges on pgboss.
-- reconly_app already holds USAGE/SELECT/INSERT/UPDATE/DELETE/EXECUTE on schema pgboss from migration 005.
SELECT pgboss.create_queue(
  'imports.preview',
  '{"policy":"standard","retryLimit":3,"retryDelay":1,"retryBackoff":true,"expireInSeconds":60}'::jsonb
);

