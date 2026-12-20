# ADR 0001: Modular Monolith, PostgreSQL Queue, Isolated AI Service, and Integer Money

- **Status:** Accepted
- **Date:** 2026-12-20

## Context

Reconly v1 is a multi-tenant payment reconciliation and investigation platform targeting up to 50 organizations, 1M transactions per organization, and 200k records per reconciliation run. Financial correctness, auditability, deterministic matching, and strict tenant isolation are higher priorities than independent microservice scaling. The team needs a small operational footprint that runs locally with Docker Compose and deploys cleanly to a single cloud environment.

## Decision

1. **Modular monolith in Node.js + Express + TypeScript.**
   Domain modules (`auth`, `imports`, `reconciliation`, `exceptions`, `audit`, `reports`) live in one codebase (`apps/api`) and communicate only through typed service interfaces—no module reads another module's database tables directly. Both the HTTP API and the background worker run from this codebase.

2. **PostgreSQL-backed job queue instead of Redis.**
   Long-running tasks (CSV parsing, validation, commit, reconciliation runs, exports) use a PostgreSQL-backed queue (`pg-boss` or `graphile-worker`) rather than introducing Redis.

3. **Separate Python + FastAPI AI service with no database credentials.**
   The AI investigation service (`services/ai-service`) runs as a separate process and has zero direct database access. It only calls read-only API tool endpoints (`/api/v1/ai-tools/*`) using a short-lived, user- and organization-scoped token.

4. **Money represented as integer minor units.**
   All monetary amounts are stored as `BIGINT` minor currency units (e.g., paise) paired with an ISO 4217 `CHAR(3)` currency code, and serialized in JSON as integer-unit strings. Floating-point arithmetic is prohibited for financial values.

## Consequences

- **Positive:**
  - Single deployment unit and transaction boundary for core workflows; jobs and domain state commit atomically in PostgreSQL.
  - Fewer moving parts in local development and production (no Redis cluster to operate or secure).
  - Tenant isolation and audit logging are enforced in one place (API policy layer + PostgreSQL RLS), even for AI tool calls.
  - Exact, deterministic financial arithmetic free of IEEE-754 rounding errors.
- **Negative / Trade-offs:**
  - Module boundaries must be enforced by code review and lint/test discipline rather than network boundaries.
  - High-throughput job workloads share PostgreSQL I/O with OLTP queries, requiring careful indexing and chunked processing; if queue load outgrows PostgreSQL later, the worker interface can be extracted.

