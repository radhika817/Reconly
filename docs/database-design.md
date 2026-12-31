# Reconly Database Design

## Database Roles

Reconly uses two PostgreSQL roles to enforce defense-in-depth tenant isolation:

| Role | Purpose | Privileges |
| --- | --- | --- |
| Owner (`POSTGRES_USER`, e.g. `reconly`) | Runs `db:bootstrap` and `db:migrate`; owns all tables | Table owner, DDL |
| Application (`reconly_app`) | Used exclusively by the API (`DATABASE_URL`) | `LOGIN`, `NOSUPERUSER`, `NOBYPASSRLS`, `NOCREATEDB`, `NOCREATEROLE`, not table owner |

Because `reconly_app` is not a superuser, does not have `BYPASSRLS`, and does not own any tables, PostgreSQL enforces Row-Level Security (RLS) on every query it runs.

## Bootstrap and Migration Order

Always run bootstrap before migrations on a fresh database:

```bash
npm run db:bootstrap   # Idempotently creates/updates reconly_app using MIGRATION_DATABASE_URL
npm run db:migrate     # Applies pending SQL migrations in database/migrations/
npm run db:status      # Shows applied and pending migrations
```

## Core Tables (Phase 1)

| Table | Scope | Purpose |
| --- | --- | --- |
| `organizations` | Tenant root | Organization metadata (`id`, `name`, `default_currency`, `timezone`, `created_at`) |
| `users` | **Global** | User accounts (`id`, lowercase `email`, `display_name`, `password_hash`, `is_active`, `created_at`) |
| `sessions` | **Global** | Server-side sessions (`token_hash`, `csrf_token`, `last_seen_at`, `expires_at`, `revoked_at`, `ip`, `user_agent`) |
| `auth_events` | **Global, append-only** | Sign-in/lockout/logout audit log (`event_type`, `user_id`, `email_hash`, `ip`, `request_id`, `reason`) |
| `memberships` | User + Org | Maps users to organizations with a role (`admin`, `analyst`, `reviewer`, `auditor`) |
| `audit_events` | Tenant-scoped, append-only | Immutable audit trail (`org_id`, `actor_id`, `action`, `entity_type`, `entity_id`, `before`, `after`, `request_id`, `created_at`) |
| `jobs` | Tenant-scoped | User-facing background job status, progress, sanitized error summary, and result (`Migration 004`) |
| `idempotency_keys` | Tenant-scoped, 24h retention | Stores `Idempotency-Key` responses per `(org_id, user_id, route, key)` (`Migration 004`) |
| `pgboss.*` | Internal queue schema | `pg-boss` v12 queue/job tables and functions created as owner (`Migration 005`) |
| `data_sources` | Tenant-scoped | Gateway or bank CSV source configurations (`kind`, `name`, `mapping_profile`, `Migration 006`) |
| `import_batches` | Tenant-scoped | Uploaded CSV batches (`uploaded`, `previewed`, `mapped`, `validated`, `committed`, `failed`, `cancelled`), deduped by `(org_id, source_id, file_sha256)` (`Migration 006`) |

> **Note on `users`:** `users` is intentionally global (one user can belong to multiple organizations). Email lookups during sign-in are the only cross-tenant read in the system; keep this boundary isolated to the auth module in the next step.

## Row-Level Security (RLS) Model

RLS is **enabled and forced** on `organizations`, `memberships`, and `audit_events`:

- Session settings: `app.org_id` and `app.user_id` are set per transaction using `set_config(..., true)` (transaction-local, equivalent to `SET LOCAL`) inside `withTenant` and `withUser`.
- Policies read `NULLIF(current_setting('app.org_id', true), '')::uuid` and `NULLIF(current_setting('app.user_id', true), '')::uuid`. Using `missing_ok = true` returns `NULL` when unset, so queries **fail closed** (zero rows returned) instead of erroring or leaking rows.
- **`audit_events`:** `SELECT` and `INSERT` allowed only when `org_id = app.org_id`. `UPDATE`, `DELETE`, and `TRUNCATE` are revoked from `reconly_app`.
- **`memberships`:** `SELECT` allowed when `org_id = app.org_id` OR `user_id = app.user_id` (lets a signed-in user list their organizations before selecting one). Writes allowed only when `org_id = app.org_id`.
- **`organizations`:** `SELECT` allowed when `id = app.org_id` OR `id` is in the caller's memberships (`user_id = app.user_id`). No writes from `reconly_app` in Phase 1.
- **`users`:** `SELECT`, `INSERT`, `UPDATE` granted to `reconly_app` for authentication.
- **`sessions` & `auth_events`:** Intentionally global (not tenant-scoped). RLS is enabled and forced with explicit permissive policies for `reconly_app`; `auth_events` grants only `SELECT` and `INSERT` (`UPDATE`, `DELETE`, `TRUNCATE` revoked).
- **`jobs`:** Forced RLS by `app.org_id`. `SELECT`, `INSERT`, `UPDATE` granted to `reconly_app` (`DELETE` and `TRUNCATE` revoked).
- **`idempotency_keys`:** Forced RLS by `app.org_id`. `SELECT` and `INSERT` only granted to `reconly_app` (`UPDATE`, `DELETE`, `TRUNCATE` revoked). Keys are valid for 24 hours; expired key cleanup will run in a later phase through a dedicated privileged retention job/role.
- **`pgboss` schema:** Created and owned by `POSTGRES_USER` in `005_pgboss_queue.sql` (including pre-created queues). `reconly_app` has `USAGE` on schema `pgboss`, `SELECT, INSERT, UPDATE, DELETE` on tables, `USAGE, SELECT` on sequences, and `EXECUTE` on functions — no `CREATE` or owner privileges.
- **`data_sources` & `import_batches`:** Forced RLS by `app.org_id`. `SELECT`, `INSERT`, `UPDATE` granted to `reconly_app` (`DELETE` and `TRUNCATE` revoked). `import_batches` enforces `UNIQUE (org_id, source_id, file_sha256)` for checksum deduplication and a composite FK `(source_id, org_id) REFERENCES data_sources(id, org_id)` to guarantee same-organization ownership. Migration `007_import_preview.sql` adds `detected_encoding`, `detected_delimiter`, `header_fingerprint`, `preview` (JSONB), `previewed_at`, `failure_code`, `failure_message`, an index on `(org_id, source_id, header_fingerprint)`, and pre-creates the `imports.preview` queue in `pgboss`. Migration `008_mapping_profiles.sql` marks `data_sources.mapping_profile` deprecated and adds `mapping_profile_id`, `mapping_snapshot`, and `mapped_at` to `import_batches`.
- **`mapping_profiles`:** Forced RLS by `app.org_id`. Append-only (`SELECT` and `INSERT` only granted to `reconly_app`; `UPDATE`, `DELETE`, and `TRUNCATE` revoked). Keyed by `(org_id, source_id, header_fingerprint, version)` and deduplicated on `(org_id, source_id, header_fingerprint, config_hash)` with composite FK `(source_id, org_id) REFERENCES data_sources(id, org_id)`.
- **`raw_records` & `transactions`:** Forced RLS by `app.org_id`. Append-only (`SELECT` and `INSERT` only granted to `reconly_app`; `UPDATE`, `DELETE`, and `TRUNCATE` revoked). `raw_records` enforces `UNIQUE (org_id, source_id, row_hash)` and composite FKs `(source_id, org_id)` and `(batch_id, org_id, source_id)`. `transactions` enforces `amount_minor > 0`, `currency ~ '^[A-Z]{3}$'`, `UNIQUE (id, org_id)` (for composite FKs), and indexes on `(org_id, reference)`, `(org_id, currency, amount_minor, value_date)`, `(org_id, source_id, occurred_at)`, `(org_id, settlement_id) WHERE settlement_id IS NOT NULL`, and `(org_id, batch_id)`. `net_minor = gross_minor - fee_minor - tax_minor` is intentionally not a `CHECK` constraint so `net_mismatch` rows can be imported with their flag.
- **`recon_runs`, `match_groups` & `match_group_members` (Migrations `012_recon_runs.sql`, `016_match_group_currency.sql`):** Forced RLS by `app.org_id`. `recon_runs` grants `SELECT`, `INSERT`, `UPDATE` (status transitions only; `DELETE`/`TRUNCATE` revoked) and enforces a partial unique index `(org_id, input_fingerprint) WHERE status = 'succeeded'`. `match_groups` and `match_group_members` are append-only (`SELECT` and `INSERT` only granted to `reconly_app`; `UPDATE`, `DELETE`, `TRUNCATE` revoked) with composite FKs `(run_id, org_id)` and `(transaction_id, org_id)`. Migration `016` adds `match_groups.currency` (`CHAR(3) NOT NULL`, set from the currency partition by the run job) and `idx_match_groups_org_run_outcome_currency` so dashboard summaries never join `match_group_members` or `transactions`. Pre-creates the `recon.run` queue in `pgboss`.
- **`exceptions`, `exception_events` & `decisions` (Migrations `013_exceptions.sql` & `014_exception_workflow.sql`):** Forced RLS by `app.org_id`. `exceptions` grants `SELECT`, `INSERT`, `UPDATE` (`DELETE`/`TRUNCATE` revoked) with `UNIQUE (org_id, fingerprint)`, composite FKs to `match_groups` and `recon_runs`, and workflow columns `pending_decision_id`, `resolution_action`, and `resolution_reason`. `exception_events` and `decisions` are append-only (`SELECT`, `INSERT` only granted to `reconly_app`; `UPDATE`, `DELETE`, `TRUNCATE` revoked). `decisions` enforces two-layer four-eyes via `trg_decisions_four_eyes` (`BEFORE INSERT`) and single-decision uniqueness via `uq_decisions_proposal_decided_once`. `recon_runs.exceptions_synced_at` tracks exception sync completion.
- **`exports` & Transaction Explorer Indexes (Migration `015_exports.sql`):** Forced RLS by `app.org_id` on `exports` (`SELECT`, `INSERT`, `UPDATE` granted to `reconly_app`; `DELETE`, `TRUNCATE` revoked). Pre-creates the `exports.generate` queue in `pgboss`. Adds `idx_transactions_org_occurred_id`, `idx_transactions_org_kind_occurred`, and `idx_transactions_org_reference_alt` on `transactions` for keyset-paginated explorer queries.
- **`ai_sessions`, `ai_messages` & `ai_tool_calls` (Migration `017_ai_tables.sql`):** Forced RLS by `app.org_id` on all three tables with composite FKs `(exception_id, org_id)`, `(session_id, org_id)`, and `(message_id, org_id)`. `ai_sessions` and `ai_messages` grant `SELECT, INSERT, UPDATE` (`DELETE`/`TRUNCATE` revoked); `ai_tool_calls` is append-only (`SELECT, INSERT` only) and records count-only `result_summary` JSONB without row content.

## Checklist: Adding a Tenant Table Safely (Examples: `data_sources`, `import_batches`)

Every new tenant-scoped table must follow this checklist:

1. Include `org_id UUID NOT NULL REFERENCES organizations(id)` (no `ON DELETE CASCADE` on financial/audit tables).
2. Add a comment on the table and on each RLS policy explaining intent.
3. Run `ALTER TABLE <table> ENABLE ROW LEVEL SECURITY;` and `ALTER TABLE <table> FORCE ROW LEVEL SECURITY;`.
4. Create fail-closed policies using `NULLIF(current_setting('app.org_id', true), '')::uuid`.
5. Grant only the required privileges (`SELECT`, `INSERT`, etc.) to `reconly_app`.
6. Add an integration test proving cross-tenant reads and writes are blocked under `reconly_app`.

## Append-Only Checklist

Append-only tables must have `UPDATE`, `DELETE`, and `TRUNCATE` revoked from `reconly_app`, with only `SELECT` and `INSERT` granted and no `UPDATE`/`DELETE` RLS policies:

- [x] `audit_events` (Migration `001` / `002`)
- [x] `auth_events` (Migration `003`)
- [x] `mapping_profiles` (Migration `008`)
- [x] `raw_records` (Migration `010`)
- [x] `transactions` (Migration `010`)
- [x] `rule_sets` (Migration `011`)
- [x] `rule_set_activations` (Migration `011`)
- [x] `match_groups` (Migration `012`)
- [x] `match_group_members` (Migration `012`)
- [x] `exception_events` (Migration `013`)
- [x] `decisions` (Migration `014`)
- [x] `ai_tool_calls` (Migration `017`)

## Cross-Tenant Privileged Functions (`SECURITY DEFINER`)

The following owner-owned `SECURITY DEFINER` functions (with `SET search_path = pg_catalog, public`, no dynamic SQL, `REVOKE ALL FROM PUBLIC`, `GRANT EXECUTE TO reconly_app`) are the **only** cross-tenant read/write surface in `public`:

- `public.cleanup_idempotency_keys(older_than interval, max_rows int) -> int` (Migration `018_cleanup.sql`): deletes at most `max_rows` (`1..5000`) `idempotency_keys` rows older than `older_than`.
- `public.list_expired_exports(max_rows int) -> TABLE(id uuid, org_id uuid, storage_key text)` (Migration `018_cleanup.sql`): lists up to `max_rows` (`1..5000`) succeeded exports past `expires_at` so the worker can expire each inside `withTenant`.

## Entity-Relationship Overview

```mermaid
erDiagram
  organizations ||--o{ memberships : "has (RLS)"
  users ||--o{ memberships : "belongs"
  users ||--o{ sessions : "authenticates"
  organizations ||--o{ data_sources : "owns (RLS)"
  data_sources ||--o{ mapping_profiles : "append-only (RLS)"
  data_sources ||--o{ import_batches : "receives (RLS)"
  import_batches ||--o{ raw_records : "append-only (RLS)"
  import_batches ||--o{ transactions : "append-only (RLS)"
  organizations ||--o{ rule_sets : "append-only (RLS)"
  rule_sets ||--o{ rule_set_activations : "append-only (RLS)"
  rule_sets ||--o{ recon_runs : "executes (RLS)"
  recon_runs ||--o{ match_groups : "append-only (RLS)"
  match_groups ||--o{ match_group_members : "append-only (RLS)"
  match_groups ||--o{ exceptions : "opens (RLS)"
  exceptions ||--o{ exception_events : "append-only (RLS)"
  exceptions ||--o{ decisions : "append-only (RLS)"
  exceptions ||--o{ ai_sessions : "investigates (RLS)"
  ai_sessions ||--o{ ai_messages : "contains (RLS)"
  ai_messages ||--o{ ai_tool_calls : "append-only (RLS)"
  organizations ||--o{ exports : "generates (RLS)"
  organizations ||--o{ audit_events : "append-only (RLS)"
```

## Migrations Index (`database/migrations/`)

| Migration | Summary |
| --- | --- |
| `001_core_tenancy.sql` | `organizations`, `users`, `memberships`, `audit_events` |
| `002_rls_and_grants.sql` | Forced RLS policies and `reconly_app` grants |
| `003_sessions_and_auth_events.sql` | `sessions` and insert-only `auth_events` |
| `004_jobs_and_idempotency.sql` | Tenant-scoped `jobs` and `idempotency_keys` |
| `005_pgboss_queue.sql` | Owner-managed `pgboss` schema and least-privilege grants |
| `006_data_sources_and_imports.sql` | `data_sources`, `import_batches`, `imports.preview` queue |
| `007_import_preview.sql` | Preview JSONB columns on `import_batches` |
| `008_mapping_profiles.sql` | Append-only `mapping_profiles` and snapshot columns |
| `009_import_validation.sql` | Validation report columns and `imports.validate` queue |
| `010_raw_records_and_transactions.sql` | Append-only `raw_records`, `transactions`, `imports.commit` queue |
| `011_rule_sets.sql` | Immutable `rule_sets` and append-only `rule_set_activations` |
| `012_recon_runs.sql` | `recon_runs`, append-only `match_groups` & `match_group_members` |
| `013_exceptions.sql` | `exceptions` and append-only `exception_events` |
| `014_exception_workflow.sql` | Append-only `decisions` and four-eyes DB trigger |
| `015_exports.sql` | `exports`, `exports.generate` queue, explorer indexes |
| `016_match_group_currency.sql` | `match_groups.currency` column and backfill |
| `017_ai_tables.sql` | `ai_sessions`, `ai_messages`, append-only `ai_tool_calls` |
| `018_cleanup.sql` | `cleanup_idempotency_keys`, `list_expired_exports`, `maintenance.cleanup` queue |



