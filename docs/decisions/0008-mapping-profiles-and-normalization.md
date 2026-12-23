# ADR 0008: Versioned Mapping Profiles and Row Normalization

- **Status:** Accepted
- **Date:** 2026-12-23
- **Deciders:** Reconly engineering

## Context

After CSV preview completes (`previewed`), users must map provider columns to Reconly's canonical transaction fields (`mapped`) and verify normalization on the preview rows before full-file validation and commit.

## Decisions

1. **Append-only versioned mapping profiles:**
   - Mapping profiles are immutable, versioned JSON documents stored in `mapping_profiles` keyed by `(org_id, source_id, header_fingerprint)`.
   - Saving an edited profile creates version `N + 1` (serialized via a transaction-scoped advisory lock); saving an identical configuration (matching canonical SHA-256 `config_hash`) reuses the existing version row.
   - `data_sources.mapping_profile` is marked deprecated and unused (never dropped).
2. **Batch snapshots:**
   - `import_batches` stores `mapping_snapshot` (and optional `mapping_profile_id`) so every mapped batch remains reproducible even if newer profile versions are created later.
3. **Explicit user confirmation (no silent auto-apply):**
   - `suggestMapping` only proposes candidate mappings and flags ambiguities (`amount.unit` for integer amounts, missing `currency`, multiple date format candidates) in `needsConfirmation`. A user must explicitly confirm via `PUT /imports/:id/mapping`.
4. **Canonical field & amount rules:**
   - Gateway rows set `amount_minor = gross_minor`. When no `net` column is mapped, `net_minor = gross_minor - fee_minor - tax_minor`. When a `net` column is mapped and differs, the row is kept with warning/flag `net_mismatch`.
   - Bank rows populate `amount_minor` only (`grossMinor`, `feeMinor`, `taxMinor`, `netMinor` are `null`).
   - `amount_minor` is always positive (`> 0`); sign/direction lives in `direction` (`credit` or `debit`).
   - Gateway `direction` derives from `kind` (`payment` and `settlement` → `credit`; `refund` and `chargeback` → `debit`). Bank `direction` derives from `debit` vs `credit`.
   - Date-only values produce `occurredAtPrecision: 'date'` at local midnight in the profile timezone; `valueDate` is always a `YYYY-MM-DD` calendar date derived in the profile timezone.
   - Canonical fields include `externalId` (gateway `txn_id`, bank `utr`) and `settlementId` (per ADR 0004); the upcoming `transactions` migration in Step 5 must include both columns.
   - Only the `.` decimal separator is supported in v1. Accounting parentheses `(100.00)` and leading-dot amounts (`.50`) are rejected as `invalid_amount`.

## Generator `expectedValidation` to Row Issue Code Mapping

| `@reconly/synth` `expectedValidation` | Normalizer `RowIssueCode` | Notes |
| --- | --- | --- |
| `invalid_amount` | `invalid_amount` | Unparsable amount string (`not-a-number`) |
| `excess_decimal_precision` | `amount_precision_loss` | More decimal places than `currencyExponent(currency)` permits |
| `unsupported_currency` | `invalid_currency` | Unknown or non-monetary ISO 4217 code (`XXY`) |
| `invalid_date` | `invalid_date` | Impossible calendar date (`31-02-2026`) |
| `missing_required_reference` | `missing_required_field` | Empty `reference` on gateway `payment` row |
| `valid` | `—` | Formula-like strings (`=HYPERLINK(...)`, `+1+1`, `-2+3`, `@SUM(1)`) remain valid text |

## Consequences

- `mapping_profiles` grants only `SELECT` and `INSERT` to `reconly_app` (`UPDATE`, `DELETE`, `TRUNCATE` revoked) with forced RLS.
- Every row of `samples/gateway-transactions.csv`, `samples/format-b/gateway-transactions.csv`, and `samples/bank-statement.csv` is verified against `samples/ground-truth.json` in `mapping.unit.test.ts`.

