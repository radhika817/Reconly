# ADR 0009: Reconciliation Engine Design

- **Status:** Accepted
- **Date:** 2026-12-23
- **Context:** Phase 3 introduces the reconciliation engine to match committed gateway and bank transactions against an immutable rule set.

## Decisions

1. **Pure Engine Package (`@reconly/engine`):**
   - `@reconly/engine` has zero I/O, zero database access, and no non-deterministic APIs (`Math.random`, `Date.now`, or zero-argument `new Date()`).
   - `runEngine(transactions, ruleSet, asOf)` accepts `asOf` (`YYYY-MM-DD`) explicitly and sorts input transactions by `(occurredAt, id)` before processing, breaking all ties deterministically by `id`.

2. **BigInt Money & Basis-Point Rule Parameters:**
   - All money amounts (`amountMinor`, `grossMinor`, `feeMinor`, `taxMinor`, `netMinor`, `expectedMinor`, `observedMinor`, `diffMinor`) are `BigInt` minor units inside the engine, and non-negative integer strings in JSON rule sets.
   - `candidates.minScore` is stored as integer basis points (`0..10000`, e.g. `6000` for `0.60`) so rule sets contain no floating-point numbers.

3. **Same-Direction Matching:**
   - Stage 1 requires `gateway.direction === bank.direction` alongside `currency` and normalized reference (e.g., gateway payments are `credit` and pair with bank credits; gateway refunds are `debit` and pair with bank debits).

4. **Ambiguity Withholding:**
   - When multiple candidates exist on either side of a Stage 1 key, the engine emits one `AMBIGUOUS` group with all involved records as `"candidate"`, claims nothing, and adds all involved IDs to `ambiguousIds` so they are withheld from all later passes and stages (never forced).

5. **Claiming on Exact-Reference Mismatches:**
   - `MATCHED`, `FEE_OR_TAX_DIFFERENCE`, and `AMOUNT_MISMATCH` all claim their records in Stage 1 because the shared exact reference proves the relationship.

6. **Placeholder Defaults (`DEFAULT_RULE_SET`):**
   - The default numeric values (`windowDays: 3`, `expectedDays: 3`, `maxDays: 7`, `toleranceMinor: "0"`, `maxPerRecord: 3`, `minScore: 6000`, `reviewerRequiredAboveMinor: "5000000"`) are placeholders taken from the system design document and can be overridden per versioned org rule set.

7. **Stage 2 Symmetric Date Window & No-Greedy Component Rule:**
   - Stage 2's date-window comparison `|days(bank.valueDate) - days(gateway.valueDate)| <= windowDays` is symmetric (a bank entry may be dated before or after the gateway date) using pure integer civil-date arithmetic (`civilDateToDays`).
   - Stage 2 never greedily picks the closest date among competing candidates; any connected component with more than one record on either side (and at least one on the other) is emitted as `AMBIGUOUS` and withheld in `ambiguousIds`. Connected components are computed via interval-based union-find (`O(n log n)`) to avoid quadratic blowup on dense amount buckets.

8. **Stage 3 Settlement-Delay Window & Deferred Subset-Sum:**
   - Stage 3 Step B (`stage3.fee_aware_single`) uses `delay.maxDays` (default `7` days) rather than `amountDate.windowDays` (`3` days) for its symmetric date window; verified against `@reconly/synth`'s `fee_tax_single` scenario, which guarantees `settleDelay` in `1..2` days.
   - Stage 3 Step B skips zero-fee/tax payments (`expected_net === gross`) so Stages 2 and 3 remain disjoint.
   - Many-to-one matching without a `settlementId` (subset-sum) and partial settlements are intentionally out of scope for Stage 3 and remain unclaimed to fall through to Stage 4 as candidates.

9. **Stage 4 Scoring Constants, 20% Range, 200-Candidate Cap, Ownership, and `ENGINE_VERSION`:**
   - Stage 4 scores pairs in integer basis points using weights `amount: 5000`, `date: 2500`, `reference: 2500` (dropping the reference weight when either side has no reference).
   - To avoid all-pairs `O(n^2)` work, the bank pool is sorted by `amountMinor`, binary-searched within the 20% relative amount range, and capped at the 200 nearest bank records by amount before date filtering (`dayDiff <= 2 * delay.maxDays`).
   - Stage 4 `REQUIRES_REVIEW` and Stage 5 `DUPLICATE` / `PENDING_OR_DELAYED` / `MISSING_IN_BANK` / `MISSING_IN_GATEWAY` groups **own** their members (`ownedBy` map), guaranteeing a complete partition of all input records with zero `unclaimed` records at the end of Stage 5.
   - `ENGINE_VERSION` (`"1.0.0"`) is exported from `@reconly/engine`; any change to matching, scoring, or classification behaviour must bump `ENGINE_VERSION`.

10. **Run Persistence, Currency Partitioning & Scale (`recon.run`):**
    - `recon_runs` stores `scope`, `as_of`, `rule_set_id`, `engine_version`, `input_fingerprint`, `transaction_count`, and `summary`; `match_groups` and `match_group_members` are append-only (`SELECT`, `INSERT` only).
    - Transactions are loaded in 10,000-row chunks via a `REPEATABLE READ READ ONLY` cursor ordered by `(occurred_at, id)` and partitioned by `currency` before calling `runEngine`.
    - Identical inputs (`(org_id, input_fingerprint)`) reuse an existing `succeeded` run via `uq_recon_runs_org_fingerprint_succeeded`.
    - Verified at 200,000 transactions (100,000 matched groups) on `reconly_test`: load `1184 ms`, engine `1566 ms`, persist `17467 ms`, total `20216 ms`, peak RSS `518 MiB` (well within the 120s budget).

11. **In-Memory Exception Sync (No Same-Transaction Read-Back):**
    - `reconly_app` is a least-privilege role without table ownership and therefore cannot execute `ANALYZE` on newly bulk-inserted rows. Re-reading `match_groups` and `match_group_members` in the same transaction that inserted them caused PostgreSQL to pick nested-loop plans from stale `pg_statistic` estimates (> 150s stall at 200k rows).
    - `syncExceptionsForRun` therefore receives the current run's groups, member transaction IDs, and `inScopeTxIds` directly from memory and only queries existing `exceptions` (by `org_id` + `fingerprint`) and prior unresolved groups' `match_group_members` (by `org_id` + `group_id = ANY(...)`). Run performance does not depend on planner statistics.

