# ADR 0004: Synthetic Data Generator and Settlement Identifier Fields

- **Status:** Accepted
- **Date:** 2026-12-22

## Context

Section 13 of `docs/ReconAI system design.pdf` left open the exact settlement identifier fields used in sample CSVs because Stage 3 many-to-one batch settlement matching depends on them. Phase 1 step 6 introduces `@reconly/synth` to produce deterministic gateway and bank CSVs with known ground truth before Phase 2 (ingestion) and Phase 3 (reconciliation engine) are built.

## Decision

1. **Gateway settlement identifier field:**
   - In **Gateway Format A**, payment rows belonging to a batch settlement and the corresponding `kind=settlement` row carry the shared identifier in the `settlement_id` column (for example `SET-000001-ABCD`).
   - In **Gateway Format B**, the same identifier is carried in the `Settlement Batch` column.
2. **Bank statement settlement identifier field:**
   - On batch settlement credits, the bank statement `reference` column carries the exact same settlement identifier (`SET-000001-ABCD`), while `narration` includes human-readable context (such as `NEFT BATCH SET-000001-ABCD`).
   - On single-payment `fee_tax_single` credits, the gateway payment carries `settlement_id` (`Settlement Batch` in Format B) while the bank `reference` is blank and `narration` includes `PG SETTLEMENT <settlement_id>`, exercising Stage 3 fee-aware matching without a bank-side reference.
3. **Single currency (`INR`) for v1:**
   - Synthetic datasets emit `INR` only until the single- versus multi-currency product decision is finalized.

## Consequences

- **Positive:**
  - Phase 2 mapping profiles have concrete, documented target columns for both gateway formats and the bank statement.
  - Phase 3 Stage 3 batch matching has an unambiguous join key (`settlement_id` ↔ bank `reference`) and a deterministic ground truth to assert against.
- **Negative / Trade-offs:**
  - Multi-currency edge cases are deferred until the currency decision is closed.

