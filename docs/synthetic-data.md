# Synthetic Data Generator (`@reconly/synth`)

## Purpose

`@reconly/synth` is a deterministic, zero-database synthetic dataset generator that produces payment gateway and bank statement CSVs paired with machine-verifiable ground truth (`ground-truth.json`) and a SHA-256 manifest (`manifest.json`). It drives demos, CSV import/validation tests, reconciliation golden-file tests, 200k-scale performance benchmarks, and AI evaluation.

## Commands

```bash
# Generate default sample dataset (Format A, seed 42, volume 300)
npm run synth:generate -- --seed 42 --volume 300 --gateway-format a --as-of 2026-03-31 --out samples

# Verify any generated dataset directory
npm run synth:verify -- --dir samples

# Generate Format B sample dataset
npm run synth:generate -- --seed 42 --volume 300 --gateway-format b --as-of 2026-03-31 --out samples/format-b
```

### CLI Parameters (`synth:generate`)

| Flag | Type | Default | Description |
| --- | --- | --- | --- |
| `--seed` | integer (`0..2147483647`) | `42` | Seed for the Mulberry32 PRNG |
| `--volume` | integer (`1..1000000`) | `300` | Target number of gateway `payment` rows |
| `--gateway-format` | `a` \| `b` | `a` | Gateway CSV schema variant |
| `--as-of` | `YYYY-MM-DD` | `2026-03-31` | Reference date for all relative date arithmetic |
| `--out` | path (inside repo) | `samples` | Output directory |
| `--rates` | JSON path (inside repo) | — | Optional map of scenario name to basis points (`0..10000`) |

Both `synth:generate` and `synth:verify` reject paths outside the repository root.

## File Formats & Import Mapping Hints

### Gateway Format A (`gateway-transactions.csv`)

| Column | Canonical Field | Notes |
| --- | --- | --- |
| `txn_id` | External transaction ID | Unique deterministic ID (`TXN-0000001-XXXX`) |
| `kind` | `kind` | `payment`, `refund`, `chargeback`, or `settlement` |
| `status` | `status` | e.g. `captured`, `processed`, `settled` |
| `reference` | `reference` | Payment/refund reference (`PAY-...`, `RFD-...`) |
| `order_ref` | `reference_alt` | Secondary order reference (`REF-XXXXXX`) |
| `settlement_id` | `settlement_id` | Batch/settlement key (`SET-...`) |
| `currency` | `currency` | `INR` (or `XXY` in malformed test rows) |
| `gross_amount` | `gross_minor` | Decimal string with 2 decimals (`"1000.00"`) |
| `fee` | `fee_minor` | Decimal string with 2 decimals |
| `tax` | `tax_minor` | Decimal string with 2 decimals (18% GST on fee) |
| `net_amount` | `net_minor` | Decimal string (`gross - fee - tax`) |
| `created_at` | `occurred_at` | ISO 8601 with `+05:30` offset |
| `description` | `description` | UTF-8 text; includes commas, quotes, `₹`, `é`, and formula-prefix test strings |

### Gateway Format B (`gateway-transactions.csv`)

| Column | Canonical Field | Notes |
| --- | --- | --- |
| `Transaction Id` | External transaction ID | Same IDs as Format A |
| `Type` | `kind` | `payment`, `refund`, `settlement` |
| `Payment Ref` | `reference` | Same reference as Format A |
| `Settlement Batch` | `settlement_id` | Same settlement ID as Format A |
| `Amount` | `gross_minor` | Integer minor units (paise, no decimals) |
| `Fee` | `fee_minor` | Integer minor units (paise) |
| `GST` | `tax_minor` | Integer minor units (paise) |
| `Net` | `net_minor` | Integer minor units (paise) |
| `Currency Code` | `currency` | `INR` |
| `Created` | `occurred_at` | `DD-MM-YYYY HH:mm` in IST (no offset; supplied by mapping profile `Asia/Kolkata`) |
| `Notes` | `description` | UTF-8 text |

### Bank Statement (`bank-statement.csv`)

| Column | Canonical Field | Notes |
| --- | --- | --- |
| `value_date` | `value_date` | `DD/MM/YYYY` (date only, no time) |
| `utr` | External bank ID | 14-char uppercase alphanumeric (`UTR0000001XXXX`) |
| `reference` | `reference` | Settlement/payment reference when present, blank otherwise |
| `narration` | `description` | Bank narration text |
| `debit` | `amount_minor` (`debit`) | Decimal string; mutually exclusive with `credit` |
| `credit` | `amount_minor` (`credit`) | Decimal string; some rows use Indian (`1,00,000.50`) or international (`100,000.50`) commas |

There is no currency column on `bank-statement.csv`; the Phase 2 mapping profile supplies `INR`.

## Scenario Catalogue

| Scenario | Default Rate (bps) | Construction | Expected Outcome | Stage |
| --- | ---: | --- | --- | --- |
| `clean_exact_match` | 4000 | Gateway payment & bank credit with shared `reference`, equal amount, within 0–2 days | `MATCHED` | 1 |
| `amount_date_match` | 1200 | Blank bank `reference`; unique amount across dataset within 0–3 days | `MATCHED` | 2 |
| `fee_tax_single` | 1500 | Gateway payment with ~2% fee + 18% GST; bank credit equals `net`, blank bank `reference` | `MATCHED` | 3 |
| `batch_settlement` | 800 | 3–12 payments sharing `settlement_id`, 1 `settlement` row, 1 bank credit equal to sum of nets | `MATCHED` | 3 |
| `fee_difference` | 300 | Shared `reference`; bank credit equals `net` while gateway `gross != net` | `FEE_OR_TAX_DIFFERENCE` | 1 |
| `amount_mismatch` | 300 | Shared `reference`; bank credit differs by an amount not explained by fee/tax | `AMOUNT_MISMATCH` | 1 |
| `missing_in_bank` | 250 | Gateway payment aged 8–25 days (`> maxDays 7`) with no bank row | `MISSING_IN_BANK` | 5 |
| `pending_or_delayed` | 350 | Gateway payment aged 1–7 days (`<= maxDays 7`) with no bank row | `PENDING_OR_DELAYED` | 5 |
| `missing_in_gateway` | 250 | Bank credit or debit with no matching gateway row | `MISSING_IN_GATEWAY` | 5 |
| `duplicate_gateway` | 200 | Two gateway payments with same `reference`, amount, direction, different `txn_id`; 1 bank credit | `DUPLICATE` | 5 |
| `ambiguous_pair` | 150 | 2 gateway payments + 2 bank credits with identical amount, nearby dates, blank bank `reference` | `AMBIGUOUS` | 2 |
| `refund_match` | 300 | Gateway `refund` + bank `debit` with equal amount and shared `reference` | `MATCHED` | 1 |
| `refund_missing` | 100 | Gateway `refund` aged 2–18 days with no bank debit | `MISSING_IN_BANK` / `PENDING_OR_DELAYED` | 5 |
| `candidate_suggestion` | 100 | Gateway payment & bank credit differing by 0.4%–1.8%, 1–3 days apart, 1–2 char reference edit, >20% isolated from other unmatched records | `REQUIRES_REVIEW` | 4 |
| `malformed_rows` | 100 | Invalid rows (`invalid_amount`, `excess_decimal_precision`, `unsupported_currency`, `invalid_date`, `missing_required_reference`) plus valid formula-prefix rows | `null` (rejected) / `MATCHED` (valid) | `null` / 1 |

## Ground Truth & Determinism

- **Generator version (`0.2.0`):** Bumped from `0.1.0` when adding `candidate_suggestion` and the Stage 4/5 amount separation guarantee.
- **Stage 4/5 Separation Guarantee:** Stage 5 gateway rows (`missing_in_bank`, `pending_or_delayed`, `refund_missing`) and Stage 5 bank rows (`missing_in_gateway`) are allocated from alternating 26%-separated amount bands, and `candidate_suggestion` pairs are allocated from disjoint high bands (`1.35x` spaced), guaranteeing every Stage-5-bound record differs by **more than 20%** from every opposite-side Stage 5 or Stage 4 record. `synth:verify` proves this independently using a sorted two-pointer sweep.
- **Minimum-coverage rule (`volume >= 100`):** Every scenario receives at least `1` case, `batch_settlement` receives at least `1` batch (`3` payments), and `malformed_rows` receives at least `9` cases covering all `5` invalid rejection kinds (`invalid_amount`, `excess_decimal_precision`, `unsupported_currency`, `invalid_date`, `missing_required_reference`) and all `4` valid formula-injection variants (`=HYPERLINK(...)`, `+1+1`, `-2+3`, `@SUM(1)`). Minimums are drawn from the `clean_exact_match` remainder pool so total gateway payment rows remain equal to `--volume`.
- `manifest.json` records `realisedCounts` per scenario as well as `batchSettlement: { batches, payments }` so both batch count and total payments inside batches are explicit.
- `ground-truth.json` records `{ caseId, scenario, expectedOutcome, expectedStage, gatewayRowIds, bankRowIds, expectedMinor, ageDays, expectedValidation, notes }` for every row in the dataset.
- All PRNG draws use Mulberry32 (`packages/synth/src/prng.ts`); `Math.random`, `Date.now`, and zero-arg `new Date()` are never used.
- All money uses `BigInt` minor units (`paise`) and integer basis-point arithmetic with half-up rounding.
- `manifest.json` omits generation timestamps so identical flags produce byte-identical files and identical SHA-256 hashes.

## Measured Scale Performance (`volume = 200000`)

Measured on this machine using streaming writes (`generateDatasetToDir`) and streaming CSV parsing (`verifyDatasetDir`):

- **Command:**
  `npm run synth:generate -- --seed 42 --volume 200000 --gateway-format a --as-of 2026-03-31 --out samples/generated`
  `npm run synth:verify -- --dir samples/generated`
- **Row counts:** `gateway = 211,802`, `bank = 183,135`, `groundTruth = 197,302`
- **File sizes:** `gateway-transactions.csv = 31M`, `bank-statement.csv = 14M`, `ground-truth.json = 70M`, `manifest.json = 1.4K`
- **Generation:** `4,158 ms` elapsed, `136.4 MiB` peak RSS (rows are streamed directly to disk with incremental SHA-256 hashing; only the `Set<bigint>` of used amounts for `amount_date_match` uniqueness is retained in memory).
- **Verification:** `4,768 ms` elapsed, `625.8 MiB` peak RSS, `0` errors.

## Known Limits

- Single currency (`INR`) only; no multi-currency FX test data.
- Single bank statement CSV format.
- No partial refunds.

## Verified Mapping Profiles & Issue Mapping

All three sample CSV formats (`samples/gateway-transactions.csv`, `samples/format-b/gateway-transactions.csv`, and `samples/bank-statement.csv`) have been verified end-to-end against `samples/ground-truth.json` in `apps/api/src/modules/imports/mapping/mapping.unit.test.ts`.

### Generator `expectedValidation` to Normalizer `RowIssueCode`

| `expectedValidation` | `RowIssueCode` |
| --- | --- |
| `invalid_amount` | `invalid_amount` |
| `excess_decimal_precision` | `amount_precision_loss` |
| `unsupported_currency` | `invalid_currency` |
| `invalid_date` | `invalid_date` |
| `missing_required_reference` | `missing_required_field` |
| `valid` | `—` (valid; formula prefixes preserved as text) |

### Confirmed Profile: Gateway Format A

```json
{
  "schemaVersion": 1,
  "sourceKind": "gateway",
  "fields": {
    "externalId": { "column": "txn_id" },
    "reference": { "column": "reference" },
    "referenceAlt": { "column": "order_ref" },
    "settlementId": { "column": "settlement_id" },
    "description": { "column": "description" },
    "status": { "column": "status" },
    "kind": { "column": "kind" }
  },
  "referenceOptions": { "trim": true, "uppercase": true, "stripPrefixes": [] },
  "amount": {
    "mode": "gross_fee_tax_net",
    "grossColumn": "gross_amount",
    "feeColumn": "fee",
    "taxColumn": "tax",
    "netColumn": "net_amount",
    "unit": "major_decimal",
    "grouping": "none",
    "stripSymbols": []
  },
  "currency": { "column": "currency" },
  "direction": { "source": "kind" },
  "kindMap": {
    "payment": "payment",
    "refund": "refund",
    "chargeback": "chargeback",
    "settlement": "settlement"
  },
  "dates": {
    "timezone": "Asia/Kolkata",
    "occurredAt": { "column": "created_at", "format": "ISO8601" }
  }
}
```

### Confirmed Profile: Gateway Format B

```json
{
  "schemaVersion": 1,
  "sourceKind": "gateway",
  "fields": {
    "externalId": { "column": "Transaction Id" },
    "reference": { "column": "Payment Ref" },
    "settlementId": { "column": "Settlement Batch" },
    "description": { "column": "Notes" },
    "kind": { "column": "Type" }
  },
  "referenceOptions": { "trim": true, "uppercase": true, "stripPrefixes": [] },
  "amount": {
    "mode": "gross_fee_tax_net",
    "grossColumn": "Amount",
    "feeColumn": "Fee",
    "taxColumn": "GST",
    "netColumn": "Net",
    "unit": "minor_integer",
    "grouping": "none",
    "stripSymbols": []
  },
  "currency": { "column": "Currency Code" },
  "direction": { "source": "kind" },
  "kindMap": {
    "payment": "payment",
    "refund": "refund",
    "chargeback": "chargeback",
    "settlement": "settlement"
  },
  "dates": {
    "timezone": "Asia/Kolkata",
    "occurredAt": { "column": "Created", "format": "DD-MM-YYYY HH:mm" }
  }
}
```

### Confirmed Profile: Bank Statement

```json
{
  "schemaVersion": 1,
  "sourceKind": "bank",
  "fields": {
    "externalId": { "column": "utr" },
    "reference": { "column": "reference" },
    "description": { "column": "narration" }
  },
  "referenceOptions": { "trim": true, "uppercase": true, "stripPrefixes": [] },
  "amount": {
    "mode": "debit_credit",
    "debitColumn": "debit",
    "creditColumn": "credit",
    "unit": "major_decimal",
    "grouping": "auto",
    "stripSymbols": []
  },
  "currency": { "fixed": "INR" },
  "direction": { "source": "debit_credit" },
  "dates": {
    "timezone": "Asia/Kolkata",
    "valueDate": { "column": "value_date", "format": "DD/MM/YYYY" }
  }
}
```

