# ADR 0005: PostgreSQL-Backed Job Queue (`pg-boss`)

- **Status:** Accepted
- **Date:** 2026-12-22

## Context

Reconly's system design (Section 2) specifies a PostgreSQL-backed job queue rather than Redis so that job enqueueing commits or rolls back in the same database transaction as the business change, and left the choice between `pg-boss` and `graphile-worker` as an open decision.

## Decision

1. **Use `pg-boss` (v12) as the background job queue engine.**
   - `pg-boss` supports passing a caller-owned `PoolClient` via the `db: { executeSql }` option on `send()`, allowing job enqueueing to participate in the exact same `withTenant` transaction as business writes and `audit_events`.
   - `pg-boss` supports `migrate: false, createSchema: false, persistQueueStats: false, persistWarnings: false`, disabling all runtime DDL.

2. **Owner-run migrations and least-privilege runtime role (`reconly_app`).**
   - The `pgboss` schema, tables, functions, and initial queues are created by the owner role (`POSTGRES_USER`) in `database/migrations/005_pgboss_queue.sql`.
   - Both the API and the worker (`apps/api/src/worker.ts`) connect as `reconly_app`, which has `NOSUPERUSER`, `NOBYPASSRLS`, no `CREATE` privilege on `pgboss`, and receives only `USAGE` on `pgboss` plus `SELECT, INSERT, UPDATE, DELETE` on `pgboss` tables, `USAGE, SELECT` on `pgboss` sequences, and `EXECUTE` on `pgboss` functions.

3. **`public.jobs` is the user-facing source of truth.**
   - `pgboss` is an internal execution detail. Every enqueued job inserts a row into `public.jobs` (RLS-forced by `app.org_id`) in the same transaction as `boss.send(..., { db })` and `writeAuditEvent`.
   - Workers re-enter tenant context via `withTenant` using the payload's `orgId` and `userId`, update `public.jobs` for progress/status/result/sanitized errors, and rely on `pg-boss` retries and `expire_seconds` lease expiry for crash recovery.

## Consequences

- **Positive:**
  - Zero Redis dependency; transactional consistency between domain state, audit events, and queued jobs.
  - No runtime DDL or superuser privileges required for the API or worker.
- **Negative / Trade-offs:**
  - New job types must have their `pgboss.create_queue(...)` statement added in a forward-only SQL migration run as the owner.

