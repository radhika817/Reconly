# ADR 0011: Exception Workflow and Four-Eyes Approval

- **Status:** Accepted
- **Date:** 2026-12-27
- **Context:** Phase 4, step 4a adds the human investigation, resolution/exclusion proposal, four-eyes approval/rejection, and reopen workflow on top of Phase 3 exceptions.

## Decisions

1. **Status Transitions:**
   - `open -> in_investigation` via `assign` or explicit `start` (self-assigns if unassigned).
   - `in_investigation -> resolution_proposed` via `propose` (`resolve` or `exclude`). Analysts/admins may also `propose` directly from `open`; the service transitions through `in_investigation` first and writes both events.
   - `resolution_proposed -> pending_approval` when approval is required, otherwise straight to `resolved` in the same transaction (inserting a `direct` decision instead of a `proposal`).
   - `pending_approval -> resolved` on `approve`, or `pending_approval -> in_investigation` on `reject` (free-text reason required).
   - `resolved -> open` on `reopen` (free-text reason required; allowed only when `resolution_kind = 'human'`, restoring the original outcome from the decision row and keeping `assignee_id`).
   - `notes` may be added on any unresolved exception without changing status.

2. **Strict-Greater Approval Threshold (`basis_minor > reviewerRequiredAboveMinor`):**
   - Approval is required when `basis_minor > ruleSet.approval.reviewerRequiredAboveMinor` (strictly greater, matching "above").
   - *Difference from severity `high`:* Severity derivation (`>=`) flags items *at* or above the threshold as `high`, whereas four-eyes approval (`>`) triggers strictly above the threshold (`basis === threshold` resolves directly; `basis === threshold + 1n` requires approval).
   - Both `requires_approval` and `threshold_minor` are persisted on the `decisions` row so historical decisions remain explainable even after newer rule sets are activated.
   - *Open decision:* Triggering approval by selected outcome (the design document's second trigger) is deferred and not implemented yet.

3. **Two-Layer Four-Eyes Enforcement:**
   - Approver/rejecter (`exceptions.decide`, `reviewer` role only — `admin` cannot approve/reject) must differ from the proposer.
   - Enforced in the API service (`403 four_eyes_violation`) **and** by a PostgreSQL `BEFORE INSERT` trigger on `decisions` (`trg_decisions_four_eyes`), so even direct SQL inserts as `reconly_app` cannot bypass four-eyes.

4. **Exclusion Semantics:**
   - Exclusions use `propose` with `action: 'exclude'` and pass through the exact same approval gate as `resolve`.
   - Upon approval or direct resolution, `exceptions.outcome` becomes `IGNORED_OR_EXCLUDED` (never emitted by `@reconly/engine`), while `decisions.original_outcome` preserves the pre-exclusion outcome for `reopen` and auditability. `match_groups` are never modified.
   - Subsequent runs treat `resolved` exceptions as terminal (relink only). If the underlying member set changes in a later run, a new fingerprint produces a new exception.

5. **Controlled Reason Codes & Plain-Text Notes:**
   - Resolve reason codes: `fee_explained`, `timing_difference_settled`, `bank_error_corrected`, `gateway_error_corrected`, `duplicate_confirmed`, `refund_processed`, `other`.
   - Exclude reason codes: `test_transaction`, `out_of_scope`, `known_adjustment`, `duplicate_source_data`, `other`.
   - When `reasonCode === 'other'`, a `note` (3–1000 chars) is required. Reopen and reject reasons are free text (3–500 chars).
   - Notes (1–2000 chars) are plain text, never interpreted or logged, and stored only in `exception_events.body` (audit events record IDs and character lengths only).

6. **Run Sync Interaction with Pending Proposals:**
   - When a reconciliation run auto-resolves or supersedes an exception that has `pending_decision_id` set, `syncExceptionsForRun` clears `pending_decision_id` (`NULL`) and writes the system event; any subsequent `approve`/`reject` attempt returns `409 exception_state_invalid`.
   - Runs never alter `status`, `outcome`, or `severity` of `resolution_proposed` / `pending_approval` exceptions beyond existing relink/outcome/severity tracking (status remains unchanged).

