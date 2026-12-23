-- Phase 2, step 6: Append-only raw_records and normalized transactions, plus imports.commit queue.

ALTER TABLE import_batches
  ADD COLUMN committed_at timestamptz,
  ADD COLUMN committed_row_count bigint,
  ADD COLUMN skipped_existing_count bigint,
  ADD COLUMN skipped_rejected_count bigint,
  ADD CONSTRAINT uq_import_batches_id_org UNIQUE (id, org_id),
  ADD CONSTRAINT uq_import_batches_id_org_source UNIQUE (id, org_id, source_id);

COMMENT ON COLUMN import_batches.committed_at IS 'Timestamp when the batch commit job completed.';
COMMENT ON COLUMN import_batches.committed_row_count IS 'Number of new raw_records and transactions inserted by committing this batch.';
COMMENT ON COLUMN import_batches.skipped_existing_count IS 'Number of valid rows skipped because row_hash already existed for this source.';
COMMENT ON COLUMN import_batches.skipped_rejected_count IS 'Number of invalid rows skipped during commit (listed in validation_report).';

CREATE TABLE raw_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  source_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  row_number bigint NOT NULL CHECK (row_number >= 2),
  payload jsonb NOT NULL,
  row_hash text NOT NULL
    CONSTRAINT chk_raw_records_row_hash_hex
      CHECK (row_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_raw_records_source_org
    FOREIGN KEY (source_id, org_id) REFERENCES data_sources (id, org_id),
  CONSTRAINT fk_raw_records_batch_org_source
    FOREIGN KEY (batch_id, org_id, source_id) REFERENCES import_batches (id, org_id, source_id),
  CONSTRAINT uq_raw_records_org_source_hash
    UNIQUE (org_id, source_id, row_hash),
  CONSTRAINT uq_raw_records_id_org_source
    UNIQUE (id, org_id, source_id)
);

COMMENT ON TABLE raw_records IS 'Append-only original CSV row payloads keyed by header name, deduplicated per (org_id, source_id, row_hash).';
COMMENT ON COLUMN raw_records.payload IS 'Original CSV row keyed by header name (duplicate headers suffixed #2, #3). Never exposed in import API responses.';
COMMENT ON COLUMN raw_records.row_hash IS 'SHA-256 hex of raw cells joined by U+001F for row-level idempotency.';

ALTER TABLE raw_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE raw_records FORCE ROW LEVEL SECURITY;

CREATE POLICY raw_records_tenant_select ON raw_records
  FOR SELECT
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

CREATE POLICY raw_records_tenant_insert ON raw_records
  FOR INSERT
  TO reconly_app
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

REVOKE ALL ON raw_records FROM PUBLIC;
GRANT SELECT, INSERT ON raw_records TO reconly_app;

-- Note: net_minor = gross_minor - fee_minor - tax_minor is intentionally NOT enforced as a CHECK constraint
-- because rows with net_mismatch are imported with the 'net_mismatch' flag for reconciliation investigation.
CREATE TABLE transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES organizations(id),
  source_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  raw_record_id uuid NOT NULL,
  kind text NOT NULL
    CONSTRAINT chk_transactions_kind
      CHECK (kind IN ('payment', 'refund', 'chargeback', 'settlement', 'bank_credit', 'bank_debit')),
  direction text NOT NULL
    CONSTRAINT chk_transactions_direction
      CHECK (direction IN ('credit', 'debit')),
  external_id text,
  reference text,
  reference_alt text,
  settlement_id text,
  amount_minor bigint NOT NULL
    CONSTRAINT chk_transactions_amount_positive
      CHECK (amount_minor > 0),
  currency char(3) NOT NULL
    CONSTRAINT chk_transactions_currency_iso
      CHECK (currency ~ '^[A-Z]{3}$'),
  gross_minor bigint,
  fee_minor bigint,
  tax_minor bigint,
  net_minor bigint,
  occurred_at timestamptz,
  occurred_at_precision text NOT NULL
    CONSTRAINT chk_transactions_occurred_at_precision
      CHECK (occurred_at_precision IN ('datetime', 'date')),
  value_date date NOT NULL,
  description text,
  status text,
  flags text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fk_transactions_source_org
    FOREIGN KEY (source_id, org_id) REFERENCES data_sources (id, org_id),
  CONSTRAINT fk_transactions_batch_org_source
    FOREIGN KEY (batch_id, org_id, source_id) REFERENCES import_batches (id, org_id, source_id),
  CONSTRAINT fk_transactions_raw_record_org_source
    FOREIGN KEY (raw_record_id, org_id, source_id) REFERENCES raw_records (id, org_id, source_id)
);

COMMENT ON TABLE transactions IS 'Append-only normalized financial transactions in integer minor units.';
COMMENT ON COLUMN transactions.amount_minor IS 'Positive minor-unit amount (equals gross_minor for gateway rows). Sign lives in direction.';
COMMENT ON COLUMN transactions.external_id IS 'Provider external transaction ID (gateway txn_id or bank UTR).';
COMMENT ON COLUMN transactions.settlement_id IS 'Gateway settlement batch identifier used by fee-aware reconciliation.';

CREATE INDEX idx_transactions_org_reference
  ON transactions (org_id, reference);

CREATE INDEX idx_transactions_org_curr_amt_vdate
  ON transactions (org_id, currency, amount_minor, value_date);

CREATE INDEX idx_transactions_org_source_occurred
  ON transactions (org_id, source_id, occurred_at);

CREATE INDEX idx_transactions_org_settlement_id
  ON transactions (org_id, settlement_id)
  WHERE settlement_id IS NOT NULL;

CREATE INDEX idx_transactions_org_batch_id
  ON transactions (org_id, batch_id);

ALTER TABLE transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE transactions FORCE ROW LEVEL SECURITY;

CREATE POLICY transactions_tenant_select ON transactions
  FOR SELECT
  TO reconly_app
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

CREATE POLICY transactions_tenant_insert ON transactions
  FOR INSERT
  TO reconly_app
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

REVOKE ALL ON transactions FROM PUBLIC;
GRANT SELECT, INSERT ON transactions TO reconly_app;

-- Pre-create imports.commit queue as owner (15 minute timeout, 3 retries).
SELECT pgboss.create_queue(
  'imports.commit',
  '{"policy":"standard","retryLimit":3,"retryDelay":1,"retryBackoff":true,"expireInSeconds":900}'::jsonb
);

