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

