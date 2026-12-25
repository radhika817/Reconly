# ADR 0010: Exceptions and Run-to-Run Continuity

- **Status:** Accepted
- **Date:** 2026-12-25
- **Context:** Phase 3, step 3g persists and maintains exceptions across reconciliation runs without human workflow actions yet (Phase 4).

## Decisions

1. **Exception Scope (Every Non-`MATCHED` Outcome):**
   - Every group produced by `@reconly/engine` whose `outcome !== 'MATCHED'` creates or updates an exception (`FEE_OR_TAX_DIFFERENCE`, `AMOUNT_MISMATCH`, `AMBIGUOUS`, `REQUIRES_REVIEW`, `DUPLICATE`, `MISSING_IN_BANK`, `MISSING_IN_GATEWAY`, `PENDING_OR_DELAYED`).

2. **Outcome-Free Continuity Fingerprint:**
   - `fingerprint` is `sha256` over the **sorted** member `transaction_id` UUIDs joined by `U+001F` (`\u001F`).
   - **Deviation from design text:** The design document originally suggested hashing `(outcome, memberIds)`. We omit `outcome` from the fingerprint so that an exception maintains its identity (`id`, `created_at`, `opened_run_id`, assignee, and audit history) when its outcome evolves across runs—most notably when `PENDING_OR_DELAYED` ages past `delay.maxDays` and becomes `MISSING_IN_BANK`. Outcome transitions are recorded as `outcome_changed` events.

3. **Scope-Aware Auto-Resolve and Superseding Rules:**
   - When an unresolved exception does not reappear in the current run:
     - If **any** of its member transactions fall outside the current run's scope (`dateFrom`/`dateTo`, `gatewaySourceIds`/`bankSourceIds`), the exception is left **untouched**. A narrower run must never close what it did not evaluate.
     - If **all** member transactions are inside the current run's scope and **every** member now belongs to a `MATCHED` group in this run, the exception is closed as `status = 'resolved'`, `resolution_kind = 'auto_resolved_by_match'`, with an `auto_resolved_by_match` event.
     - If **all** member transactions are inside scope but are not all matched (for example, a new bank row joined a candidate component and changed the member set), the old exception is closed as `status = 'resolved'`, `resolution_kind = 'superseded_by_run'`, with a `superseded_by_run` system event listing the new exception IDs that now own those transactions.

4. **Terminal Human States Stand:**
   - Once an exception is `resolved` (including future `human` resolutions or exclusions), subsequent runs never reopen it or alter its `status`, `outcome`, or `severity`—they only relink `last_run_id` and `match_group_id` if the same fingerprint reappears. Reopening is an explicit human action in Phase 4.

5. **Deterministic Severity Policy (`SEVERITY_POLICY_VERSION = 1`):**
   - `basis_minor`: `|diffMinor|` for `AMOUNT_MISMATCH` and `FEE_OR_TAX_DIFFERENCE`; `max(expectedMinor, observedMinor)` for all other non-`MATCHED` outcomes.
   - Base level against `ruleSet.approval.reviewerRequiredAboveMinor`: `high` when `basis_minor >= threshold`; `medium` when `basis_minor >= threshold / 10n` (integer division); otherwise `low`.
   - Age bump: when `ageDays > 14` (integer days from `opened_run.as_of` to `current_run.as_of`), raise severity by one tier (`low -> medium`, `medium -> high`; `high` stays `high`).
   - Constants live in `@reconly/shared` as placeholders and will move into rule set configuration in a future iteration.

