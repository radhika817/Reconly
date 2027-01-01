# Reconly Matching Rules

This document specifies the deterministic reconciliation engine (`@reconly/engine`) and the immutable version-1 rule set (`@reconly/shared`).

## Rule Set Schema (`version: 1`)

Rule sets are immutable JSON documents validated by `ruleSetSchema` and hashed canonically via `hashRuleSet(ruleSet)` (SHA-256 of canonical JSON **without `version`**, so identical settings always produce the same `config_hash` regardless of version number):

> Note: The default values in `DEFAULT_RULE_SET` below are placeholders from the design document and can be overridden per versioned organization rule set.

### Storage, Versioning, and Activation (`011_rule_sets.sql`)
- **`rule_sets`:** Immutable, append-only (`SELECT` and `INSERT` only for `reconly_app`). Versions are server-assigned as `max(version) + 1` per organization under a transaction-scoped advisory lock (`pg_advisory_xact_lock`). Submitting a configuration whose `config_hash` already exists returns the existing rule set (`200 OK`, `duplicate: true`).
- **`rule_set_activations`:** Append-only activation history with a composite FK `(rule_set_id, org_id) REFERENCES rule_sets(id, org_id)`. The current active rule set is the latest row ordered by `(activated_at DESC, id DESC)`. Switching back to an older version inserts a new activation row and writes a `rule_set.activated` audit event; re-activating the already-active rule set is a no-op.
- **Web UI (`/orgs/:orgId/rules`):** Visible to all organization roles (`data.view`); creating new versions and activating versions require `rules.manage` (`admin`). Provides the active rule set summary, version history, side-by-side parameter diffing, cloning into a new immutable version, and activation confirmation with impact summary.

| Field | Type / Constraint | Default (`DEFAULT_RULE_SET`) | Meaning |
| :--- | :--- | :--- | :--- |
| `version` | `1` | `1` | Schema version |
| `exactReference.fields` | Non-empty unique subset of `["reference", "reference_alt"]` | `["reference", "reference_alt"]` | Ordered reference fields for Stage 1 |
| `amountDate.windowDays` | Integer `0..30` | `3` | Date window for Stage 2 |
| `amountDate.sameDirection` | Boolean | `true` | Require matching direction in Stage 2 |
| `feeAware.toleranceMinor` | Non-negative minor-unit integer string | `"0"` | Allowed tolerance in minor units for fee/tax matching |
| `feeAware.groupBySettlementId` | Boolean | `true` | Enable many-to-one settlement grouping in Stage 3 |
| `delay.expectedDays` | Integer `0..30` (`<= maxDays`) | `3` | Expected settlement window |
| `delay.maxDays` | Integer `0..60` | `7` | Threshold beyond which unmatched items become `MISSING_IN_BANK` |
| `candidates.maxPerRecord` | Integer `1..10` | `3` | Maximum candidate suggestions per record |
| `candidates.minScore` | Integer basis points `0..10000` (`6000` = `0.60`) | `6000` | Minimum candidate score |
| `approval.reviewerRequiredAboveMinor` | Non-negative minor-unit integer string | `"5000000"` | Threshold requiring reviewer approval |

## Stage 1: Exact Reference (`stage1.exact_reference`)

1. **Eligibility:** `settlement` rows (`kind === 'settlement'`) and rows with `null` or empty references never participate in Stage 1.
2. **Hash Join & Passes:** Inputs are sorted deterministically by `(occurredAt, id)`. Stage 1 runs in order of `ruleSet.exactReference.fields` (`reference` first, then `reference_alt`), joining gateway-side and bank-side records on exact `(currency, direction, normalizedReference)` without re-case-folding.
3. **Direction Rule:** Gateway and bank records must share the same `direction` (`credit` with `credit`, `debit` with `debit`, so a gateway refund pairs with a bank debit).
4. **1-to-1 Classification:**
   - `observedMinor === expectedMinor` -> `MATCHED` (`diffMinor = 0n`, `confidenceClass = 'high'`).
   - Otherwise, if the gateway record has `grossMinor` and `feeMinor`/`taxMinor` such that `observedMinor` matches `gross - fee - tax`, `gross - fee`, or `gross - tax` within `toleranceMinor` -> `FEE_OR_TAX_DIFFERENCE` (the explaining components are recorded in `evidence.components`).
   - Otherwise -> `AMOUNT_MISMATCH` with `expectedMinor = gateway.grossMinor ?? gateway.amountMinor`, `observedMinor = bank.amountMinor`, and signed `diffMinor = observedMinor - expectedMinor`.
5. **Claiming & Ambiguity:**
   - `MATCHED`, `FEE_OR_TAX_DIFFERENCE`, and `AMOUNT_MISMATCH` claim their participating records (mismatch groups still claim because the exact reference proves the relationship).
   - If more than one candidate exists on either side of a key, Stage 1 emits one `AMBIGUOUS` group with all involved records as role `"candidate"`, claims nothing, and withholds all involved IDs (`ambiguousIds`) from all later passes and stages.

## Stage 2: Amount & Date Window (`stage2.amount_date_window`)

1. **Eligibility & Exclusions:**
   - Pool consists of all records NOT in Stage 1 `claimedIds` and NOT in Stage 1 `ambiguousIds`.
   - Gateway side: `payment`, `refund`, and `chargeback` rows only (`settlement` rows are excluded and handled by Stage 3).
   - Bank side: all bank rows.
   - Records with a non-null `reference` that went unclaimed in Stage 1 remain eligible in Stage 2.
2. **Bucketing & Symmetric Date Window:**
   - Bucket by `(currency, direction, amountMinor)` when `amountDate.sameDirection` is `true`, or `(currency, amountMinor)` when `false`.
   - Within each bucket, a gateway record and bank record are candidates when `|days(gateway.valueDate) - days(bank.valueDate)| <= amountDate.windowDays`. Day differences use pure integer civil-calendar arithmetic (`civilDateToDays`), symmetric around the gateway date (a bank date may be before or after the gateway date).
3. **Connected-Component Rule (No Greedy Pairing):**
   - Stage 2 computes connected components of the bipartite candidate graph per bucket using interval-based union-find in `O(n log n)` time without materializing quadratic pairs:
     - **1 gateway + 1 bank:** `MATCHED` (`stage: 2`, `ruleId: "stage2.amount_date_window"`, `diffMinor: 0n`, `confidenceClass: "medium"`). Evidence includes `bucketKey`, `gatewayValueDate`, `bankValueDate`, `dayDifference`, and `windowDays`. Both records are claimed.
     - **>= 2 on either side (with >= 1 on the other):** One `AMBIGUOUS` group with all component members as role `"candidate"`. Nothing is claimed, and all member IDs are added to `ambiguousIds` (withheld from later stages).
     - **One-sided components:** Stay unclaimed.
   - **Worked example:** Suppose `windowDays = 3` and `g1` (`2026-03-10`), `g2` (`2026-03-12`), `b1` (`2026-03-11`), and `g3` (`2026-03-16`) all share `(INR, credit, 25000)`. `b1` is within 3 days of both `g1` and `g2`, forming one connected component `{g1, g2, b1}` -> emitted as `AMBIGUOUS` (no greedy closest-date pick). `g3` is 5 days from `b1` (`> 3`), so `g3` is a separate one-sided component and stays `unclaimed`.

## Stage 3: Fee-Aware Matching (`stage3.settlement_batch`, `stage3.fee_aware_single`)

Pool consists of records NOT claimed by Stages 1 and 2 and NOT in `ambiguousIds`. Gateway side considers `payment` rows (`direction === 'credit'`) only; refunds and chargebacks never enter Stage 3. Bank side considers `credit` rows only. For each gateway payment, `expected_net = gross - fee - tax` is computed from components (`BigInt`), never read from `netMinor`; if `netMinor` differs from `expected_net`, the flag `net_mismatch` is added to evidence.

### Step A: Settlement-ID Batches (`feeAware.groupBySettlementId === true`)
1. Group unclaimed gateway payments by `(currency, settlementId)`. Any gateway `settlement` row with the same `(currency, settlementId)` joins the group with role `"gateway"`.
2. Link unclaimed bank credits whose `reference` or `referenceAlt` equals `settlementId` in the same `currency`.
3. Evaluate 1-group-to-1-bank-credit components:
   - `expectedMinor = sum(expected_net)`, `observedMinor = bank.amountMinor`, `diffMinor = observedMinor - expectedMinor`.
   - Within `toleranceMinor`: `MATCHED` (`stage: 3`, `ruleId: "stage3.settlement_batch"`).
   - Otherwise, if `observedMinor` equals `sum(gross) - sum(fee)`, `sum(gross) - sum(tax)`, or `sum(gross)` within `toleranceMinor`: `FEE_OR_TAX_DIFFERENCE` with explaining components in evidence.
   - Otherwise: `AMOUNT_MISMATCH`.
   - If a gateway `settlement` row is present and its `netMinor` differs from `sum(expected_net)`, `settlement_row_mismatch` is flagged in evidence without changing the outcome.
4. Multiple bank credits linked to one `settlementId`, or one bank credit linked to multiple `settlementId`s, emit one `AMBIGUOUS` group withheld from Step B and later stages. Payment groups with no linked bank credit remain unclaimed for Step B.

- **Worked batch example:** Two gateway payments of gross `1,000.00`, fee `25.00`, tax `5.00` (computed `expected_net = 970.00` each) share `SET-100`. A bank credit of `1,940.00` with `reference = SET-100` matches the batch (`expectedMinor = 194000`, `observedMinor = 194000`, `diffMinor = 0`, `MATCHED` at `stage3.settlement_batch`). If the bank credit were `1,990.00` (short by tax only), it is classified `FEE_OR_TAX_DIFFERENCE` with `components: ["tax"]`.

### Step B: Single Payments by Net Amount (`stage3.fee_aware_single`)
1. Remaining unclaimed gateway payments whose `expected_net !== gross` (zero-fee/tax payments are skipped because Stage 2 covers them) are matched against remaining unclaimed bank credits by `(currency, expected_net)` within `toleranceMinor` and symmetric date window `delay.maxDays`.
2. Reuses Stage 2's connected-component logic: 1-to-1 gives `MATCHED` (`stage: 3`, `ruleId: "stage3.fee_aware_single"`), `>= 2` on a side gives `AMBIGUOUS` (withheld in `ambiguousIds`), and one-sided components stay unclaimed.

## Duplicate Detection (`stage5.duplicate`)

- **Duplicate key:** `(sourceKind, currency, direction, reference, amountMinor)` with a non-null, non-empty `reference` and two or more records with distinct IDs.
- **Stage 1 post-pass:** Any Stage 1 `AMBIGUOUS` group containing a duplicate set on either side is converted to ONE `DUPLICATE` group (`stage: 5`, `ruleId: "stage5.duplicate"`), keeping all members of that group.
- **Post-Stage 3 pass:** Any remaining unclaimed records forming a duplicate set emit ONE `DUPLICATE` group (`stage: 5`, `ruleId: "stage5.duplicate"`).
- Duplicate groups are withheld from Stages 4 and 5 classification.

## Stage 4: Candidate Suggestions (`stage4.candidate_suggestion`)

- **Pool:** Unclaimed, non-ambiguous, non-duplicate records (`payment`, `refund`, `chargeback` on gateway; all bank rows), matching `currency` (and `direction` when `amountDate.sameDirection` is `true`).
- **Scoring (basis points `0..10000`):**
  - `amountScore` (weight `5000`): `max(0, 10000 - relativeDiffBps * 5)` where `relativeDiffBps = floor(|a - b| * 10000 / max(a, b))`.
  - `dateScore` (weight `2500`): `max(0, 10000 - floor(dayDiff * 10000 / (2 * delay.maxDays)))`.
  - `referenceScore` (weight `2500`): `10000 - floor(editDistance * 10000 / maxLength)` using integer Levenshtein on Unicode code points over the best match among `(reference, referenceAlt)` of both sides; dropped if either side has no reference.
  - `totalScore = floor(sum(weight * score) / sum(weightsUsed))`.
- **Worked example:** Gateway `PAY-1000` (`1000.00`, `2026-03-10`) vs Bank `PAY-1009` (`980.00`, `2026-03-17`, `maxDays = 7`): `amountScore = 9000`, `dateScore = 5000`, `referenceScore = 8750` -> `floor((5000*9000 + 2500*5000 + 2500*8750) / 10000) = 7937` (`medium` confidence).
- **Search & Grouping:** Bank pool sorted by `amountMinor`, binary-searched within the 20% relative amount range, capped at the 200 nearest by amount, filtered by `dayDiff <= 2 * delay.maxDays`, kept when `totalScore >= candidates.minScore` (top `candidates.maxPerRecord` per gateway). Connected components of kept pairs emit ONE `REQUIRES_REVIEW` group owning all its members (`confidenceClass`: `high >= 9000`, `medium >= 7500`, else `low`).

## Stage 5: Classify Remainder (`stage5.pending_or_delayed`, `stage5.missing_in_bank`, `stage5.missing_in_gateway`)

| Remainder Side | Rule / Condition | Outcome | `ruleId` |
| :--- | :--- | :--- | :--- |
| Gateway (`settlementId` group or standalone) | `age <= delay.maxDays` (`age = max(0, asOf - valueDate)`, `future_dated` flag if `valueDate > asOf`) | `PENDING_OR_DELAYED` | `stage5.pending_or_delayed` |
| Gateway (`settlementId` group or standalone) | `age > delay.maxDays` | `MISSING_IN_BANK` | `stage5.missing_in_bank` |
| Bank | Any remaining unclaimed bank row | `MISSING_IN_GATEWAY` | `stage5.missing_in_gateway` |

- `IGNORED_OR_EXCLUDED` is never produced by the engine.
- **Final partition guarantee:** After Stage 5, `unclaimed` is empty (`[]`) and every input transaction ID is owned by exactly one group (`ownedBy.size === transactions.length`).

## Reconciliation Run Execution (`recon.run`)

- **Scope & explicit `asOf`:** Runs require an explicit `asOf` (`YYYY-MM-DD`, never read from the wall clock) and optional `dateFrom`/`dateTo` (`value_date` inclusive) and `gatewaySourceIds`/`bankSourceIds` filters, evaluated against a resolved immutable rule set (defaulting to the organization's active rule set).
- **Deterministic input fingerprint & reuse:** `input_fingerprint` hashes `ENGINE_VERSION`, `asOf`, `rule_sets.config_hash`, and the sorted transaction IDs in `(occurred_at, id)` order. If a `succeeded` run already exists for `(org_id, input_fingerprint)`, `POST /recon-runs` returns `200 { reused: true, jobId: null }`. Concurrent duplicate runs are resolved in the worker via the partial unique index `uq_recon_runs_org_fingerprint_succeeded`.
- **Per-currency partitioning & atomic persistence:** The worker loads transactions in 10,000-row chunks inside a `REPEATABLE READ READ ONLY` transaction, partitions by `currency` in sorted order, executes `runEngine`, and persists `recon_runs` (`succeeded`), `match_groups`, `match_group_members`, synchronized `exceptions` & `exception_events`, and `audit_events` (`recon_run.completed`) in a single transaction.

## Exception Continuity & Aging

- **Identity by member transactions:** Every non-`MATCHED` group maps to an exception keyed by `sha256` of its sorted member transaction IDs (excluding `outcome`). When a `PENDING_OR_DELAYED` payment is re-evaluated on a later `asOf` date past `delay.maxDays`, it transitions to `MISSING_IN_BANK` on the **same** exception row with an `outcome_changed` event (preserving its ID, `created_at`, and history).
- **Auto-resolve & supersede:** Unresolved exceptions not produced by the current run are closed as `auto_resolved_by_match` when all their member transactions are in scope and every one is `MATCHED` in this run, or `superseded_by_run` when all members are in scope with changed exception membership. Narrower-scope runs leave out-of-scope exceptions untouched, and terminal `resolved` states are never reopened by a run.

## Golden-File Verification & Updates

- The end-to-end default dataset (`seed: 42`, `volume: 300`, `gatewayFormat: "a"`, `asOf: "2026-03-31"`) is pinned in `tests/fixtures/golden/recon-default.json` and `tests/fixtures/golden/recon-default.sha256` (using external IDs rather than random UUIDs).
- Any intentional change to engine matching, scoring, or classification **must** bump `ENGINE_VERSION` in `@reconly/engine` and regenerate the golden fixture with:
  `CONFIRM_GOLDEN_UPDATE=1 npm run recon:golden:update`
  (the script refuses to run without `CONFIRM_GOLDEN_UPDATE=1`).

## Performance Baseline

- **Date:** 2026-12-25
- **Machine:** AMD Ryzen 5 5600H with Radeon Graphics (12 cores), 15.0 GiB RAM, Node `v24.19.0`, PostgreSQL `16.15`.

### Pure Engine (`npm run engine:bench`, 200k per side / 360,000 total records, 164,417 groups)

| Phase | Elapsed (ms) |
| :--- | ---: |
| Input sort | 448.88 |
| Stage 1 (exact reference) | 1188.96 |
| Duplicate post-pass 1 | 8.49 |
| Stage 2 (amount & date window) | 351.47 |
| Stage 3 (fee-aware) | 854.20 |
| Duplicate post-pass 2 | 236.16 |
| Stage 4 (candidate suggestions) | 5798.21 |
| Stage 5 (classify remainder) | 290.68 |
| **Total (`runEngine`)** | **9177.14** |

- **Peak memory (`engine:bench`):** `861.5 MiB` RSS (`676.7 MiB` heap used).

### Full DB Pipeline (`reconly_test`, 200,000 transactions, 105,000 groups, 20,000 exceptions)

- **Warm stats baseline:** `loadMs: 1151 ms`, `engineMs: 1659 ms`, `writeMs: 17785 ms`, `exceptionSyncMs: 4204 ms`, `totalMs: 24798 ms`, `633.6 MiB` RSS.
- **Cold un-analysed baseline (`npm run perf:recon:cold`, 3 runs with `autovacuum_enabled = false`, no `ANALYZE`):**

| Phase | Min | Median | Max |
| :--- | ---: | ---: | ---: |
| `loadMs` | 1332 ms | 1347 ms | 1479 ms |
| `engineMs` | 1605 ms | 1617 ms | 1625 ms |
| `writeMs` | 17865 ms | 18013 ms | 18121 ms |
| `exceptionSyncMs` | 3402 ms | 3406 ms | 3463 ms |
| **Total** | **24215 ms** | **24372 ms** | **24687 ms** |
| Peak RSS | 549.8 MiB | 588.7 MiB | 589.6 MiB |

## Known Limitations and Deliberate Decisions

- **No subset-sum many-to-one matching without a settlement ID:** Multiple gateway payments without a shared `settlementId` are never combined to match a single lump-sum bank credit; they fall through to Stage 4/5.
- **No partial settlements:** A single gateway payment settled across multiple partial bank credits is not split or partially matched in Stage 3.
- **Ambiguity is withheld, never forced:** When multiple candidates exist on either side in Stages 1, 2, or 3, all involved records are emitted as `AMBIGUOUS` and withheld from all later stages.
- **Narration is never used for matching:** Bank narration/description text is never parsed or compared by deterministic stages (1–3) or Stage 4 scoring.
- **INR-only synthetic testing:** End-to-end sample and fuzz datasets exercise `INR` (exponent 2); multi-currency isolation is unit/integration tested with `INR` and `USD`, while 0- and 3-decimal currencies are not yet exercised at scale.
- **Symmetric date windows:** Stage 2 (`windowDays`) and Stage 3 (`delay.maxDays`) allow bank value dates both before and after gateway value dates within the window.
- **Default rule set numbers are placeholders:** `DEFAULT_RULE_SET` values (`windowDays: 3`, `expectedDays: 3`, `maxDays: 7`, `toleranceMinor: "0"`, `maxPerRecord: 3`, `minScore: 6000`, `reviewerRequiredAboveMinor: "5000000"`) are design-doc placeholders to be tuned per organization.
- **Severity policy constants are placeholders:** `SEVERITY_POLICY_VERSION = 1` thresholds (tenth of `reviewerRequiredAboveMinor` and `> 14` days age bump) live in `@reconly/shared` and will move into rule sets later.
- **Stage 4 suggestions never confirm matches:** `REQUIRES_REVIEW` groups own their members for tracking but require human review in Phase 4 and never auto-claim transactions.
- **Gateway refunds pair only with bank debits:** Stage 1 requires `gateway.direction === bank.direction` (`payment` = `credit`, `refund`/`chargeback` = `debit`).
- **Same-currency partitions only:** Transactions are partitioned strictly by `currency`; cross-currency FX matching is out of scope.
- **Planner-statistics independence:** Run performance does not depend on planner statistics; see [ADR 0009](./decisions/0009-reconciliation-engine-design.md).

