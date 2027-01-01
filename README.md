# Reconly

Reconly (`v0.1.0`) is a multi-tenant payment reconciliation and exception-investigation platform. It ingests payment gateway and bank statement CSV exports, executes a deterministic 5-stage matching engine using integer minor-unit (`BigInt`) arithmetic, tracks discrepancies through a four-eyes approval workflow, and provides an optional, read-only AI investigation assistant that cites verified records.

> **Scope notice:** Reconly is currently configured for synthetic datasets and self-hosted or local workflows; it does not connect to live payment gateways or bank accounts. The AI assistant is advisory only and cannot modify records or approve exceptions.

---

## Table of Contents

- [Implemented Features](#implemented-features)
- [Architecture](#architecture)
- [Technology Stack](#technology-stack)
- [Project Structure](#project-structure)
- [Local Development Setup](#local-development-setup)
- [Environment Variables](#environment-variables)
- [API Reference](#api-reference)
- [Testing and Quality Assurance](#testing-and-quality-assurance)
- [Self-Hosted Deployment](#self-hosted-deployment)
- [Additional Documentation](#additional-documentation)

---

## Implemented Features

- **Multi-Tenant Isolation and RBAC:** Organization-scoped access enforced by PostgreSQL Row-Level Security (`SET LOCAL app.org_id` under the least-privilege `reconly_app` role). Non-members and invalid organization IDs receive `404 not_found`. Four roles (`admin`, `analyst`, `reviewer`, `auditor`) control permissions defined in `packages/shared/src/permissions.ts`.
- **Session-Cookie Authentication and Hardening:** Argon2 password hashing, HttpOnly `reconly_sid` cookie sessions with sliding idle and absolute timeouts, CSRF validation (`X-CSRF-Token` plus `Origin` check), per-IP and per-route rate limiting, `Idempotency-Key` support, optimistic concurrency (`If-Match`), and append-only `audit_events` and `decisions` tables.
- **Streaming CSV Import Pipeline:** Multipart file uploads (`busboy`) streamed to a private local file store (`0600` files) with SHA-256 deduplication, 4 KiB binary/NUL-byte sniffing, background preview (`imports.preview`) with UTF-8 / Windows-1252 detection and delimiter inference, versioned column mapping profiles (`mapping_profiles`), dry-run mapping checks, whole-file streaming validation (`imports.validate`), and atomic transactional commits (`imports.commit`) into append-only `raw_records` and `transactions`.
- **Deterministic Reconciliation Engine (`@reconly/engine`):** Pure TypeScript engine operating strictly on `BigInt` minor units and integer basis points:
  - **Stage 1:** Exact reference matching.
  - **Stage 2:** Amount and configurable date-window matching.
  - **Stage 3:** Fee-aware settlement batching and single-payment net matching.
  - **Stage 4:** Weighted candidate suggestions (`REQUIRES_REVIEW`).
  - **Stage 5:** Duplicate detection (`DUPLICATE`) and unmatched classification (`MISSING_IN_BANK`, `MISSING_IN_GATEWAY`, `PENDING_OR_DELAYED`).
  - Immutable versioned `rule_sets` with append-only `rule_set_activations` and the `/orgs/:orgId/rules` web UI (version list, read-only diff comparison, cloning new versions, and activation controls).
- **Exception Management and Four-Eyes Workflow:** Exceptions persist across reconciliation runs via fingerprints over sorted member transaction IDs, recording outcome transitions and scope-aware auto-resolution/supersession. Analysts can assign, start investigation, add notes, and propose resolutions or exclusions (`open` -> `in_investigation` -> `resolution_proposed` -> `pending_approval` -> `resolved`, plus `reopen`). Proposals above the configured minor-unit threshold require approval or rejection by a different `reviewer` user, enforced at both service and PostgreSQL trigger levels.
- **Overview Dashboard, Transaction Explorer, and CSV Exports:** Run-scoped KPI summary and multi-run trend series, cursor-paginated transaction explorer with detail drawer, and background streaming CSV exports (`exports.generate`) with RFC 4180 and formula-injection escaping and configurable expiration (`EXPORT_TTL_HOURS`).
- **Read-Only AI Investigation Service (`services/ai-service`):** Optional Python/FastAPI service invoked by the API using a short-lived HMAC-SHA256 scoped bearer token (`ai:read`). The service calls six read-only `/ai-tools` endpoints on the API, validates structured Pydantic v2 responses, and verifies every citation against observed tool outputs. Supports local-first `openai_compatible` (Ollama default), `demo` (`AI_ALLOW_FAKE_PROVIDER=true`), `fake`, and `anthropic` providers.
- **Synthetic Data Generator (`@reconly/synth`):** Deterministic seeded PRNG generator producing gateway (formats A and B) and bank CSVs alongside ground-truth JSON manifests and a verification CLI.

---

## Architecture

Reconly is structured as a modular monolith (`@reconly/api`) paired with a separate background worker process (`apps/api/src/worker.ts`), a React SPA (`@reconly/web`), and an optional Python AI investigation service (`services/ai-service`).

```mermaid
flowchart LR
  Browser["Web Browser (React SPA)"]
  Proxy["Vite Dev Proxy / Caddy (Prod)"]
  API["Express API (@reconly/api)"]
  Worker["Background Worker (pg-boss)"]
  DB[("PostgreSQL 16 (RLS + pgboss)")]
  Store[("Private LocalFileStore")]
  AI["AI Service (FastAPI)"]
  LLM["LLM Provider (Ollama / OpenAI-compatible / Demo)"]

  Browser -->|HTTPS / Cookies + CSRF| Proxy
  Proxy -->|/api/v1/*| API
  API -->|SET LOCAL app.org_id| DB
  API -->|Stream uploads & export downloads| Store
  API -->|Enqueue jobs| DB
  Worker -->|Claim & run jobs| DB
  Worker -->|Read CSVs / Write exports| Store
  API -->|POST /investigate + ai:read token| AI
  AI -->|GET /api/v1/orgs/:orgId/ai-tools/*| API
  AI -->|Chat completions + tool calls| LLM
```

### Inter-Module Communication

1. **Web to API:** The React frontend (`apps/web/src/lib/api.ts`) calls `/api/v1` with `credentials: 'same-origin'`, holds the CSRF token in memory, and parses responses with shared Zod schemas from `@reconly/shared`.
2. **API to PostgreSQL & Worker:** Every tenant-scoped request opens a transaction via `withTenant`, sets `app.org_id`, and (for async operations) inserts a `jobs` record and enqueues a `pg-boss` job in the same transaction. The worker (`apps/api/src/worker.ts`) claims `imports.preview`, `imports.validate`, `imports.commit`, `recon.run`, `exports.generate`, and `maintenance.cleanup` jobs, re-entering `withTenant` from the validated job payload.
3. **API to AI Service:** When an analyst sends a message in an exception workspace, the API mints a short-lived HMAC-SHA256 token scoped to `(userId, orgId, sessionId, messageId, exceptionId, scope: "ai:read")` and sends the request to `AI_SERVICE_URL/investigate`. The AI service fetches context exclusively through the six `/ai-tools` endpoints and returns a citation-checked structured answer.

---

## Technology Stack

| Layer | Technology | Purpose |
| --- | --- | --- |
| **Frontend** | React 18, TypeScript, Vite 7 | Single-page application and build tooling |
| **UI & Styling** | Tailwind CSS v4, Radix UI, Lucide React | Design tokens, accessible dialogs/menus/tooltips, icons |
| **Client Data** | TanStack Query v5, React Router v7 | Server-state caching, polling, and client routing |
| **Backend API** | Node.js (>=20), Express 4, TypeScript | HTTP API, middleware, streaming I/O, and worker |
| **Validation & Security** | Zod, Argon2, Helmet, `express-rate-limit`, Pino | Schema validation, password hashing, security headers, rate limiting, structured JSON logging |
| **CSV & Storage** | `busboy`, `csv-parse`, `iconv-lite` | Streaming multipart uploads, CSV parsing, encoding conversion |
| **Database & Queue** | PostgreSQL 16, `pg`, `pg-boss` v12, `node-pg-migrate` | Primary datastore with forced RLS, transactional job queue, forward-only SQL migrations |
| **AI Service** | Python 3.11+, FastAPI, Uvicorn, HTTPX, Pydantic v2 | Read-only tool-calling investigation service and citation verifier |
| **Deployment** | Docker Compose, Caddy 2 | Containerized runtime, TLS termination, reverse proxy, CSP headers |
| **Testing & Quality** | Vitest, Testing Library, Supertest, Playwright, `@axe-core/playwright`, Pytest, Ruff, Mypy, Autocannon | Unit, integration, E2E/accessibility, Python static analysis, and load testing |

---

## Project Structure

<!-- GENERATED:TREE -->
```text
reconly/
├── .github/
│   └── workflows/
│       └── ci.yml
├── apps/
│   ├── api/
│   │   ├── src/
│   │   ├── Dockerfile
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── vitest.config.ts
│   │   └── vitest.integration.config.ts
│   └── web/
│       ├── src/
│       ├── .gitkeep
│       ├── index.html
│       ├── package.json
│       ├── tsconfig.json
│       ├── vite.config.ts
│       └── vitest.config.ts
├── database/
│   ├── migrations/
│   │   ├── .gitkeep
│   │   ├── 001_core_tenancy.sql
│   │   ├── 002_rls_and_grants.sql
│   │   ├── 003_sessions_and_auth_events.sql
│   │   ├── 004_jobs_and_idempotency.sql
│   │   ├── 005_pgboss_queue.sql
│   │   ├── 006_data_sources_and_imports.sql
│   │   ├── 007_import_preview.sql
│   │   ├── 008_mapping_profiles.sql
│   │   ├── 009_import_validation.sql
│   │   ├── 010_raw_records_and_transactions.sql
│   │   ├── 011_rule_sets.sql
│   │   ├── 012_recon_runs.sql
│   │   ├── 013_exceptions.sql
│   │   ├── 014_exception_workflow.sql
│   │   ├── 015_exports.sql
│   │   ├── 016_match_group_currency.sql
│   │   ├── 017_ai_tables.sql
│   │   └── 018_cleanup.sql
│   └── seed/
│       └── .gitkeep
├── deploy/
│   ├── Caddyfile
│   ├── Caddyfile.http
│   └── web.Dockerfile
├── docs/
│   ├── decisions/
│   │   ├── 0001-modular-monolith-and-stack.md
│   │   ├── 0002-database-access-and-migrations.md
│   │   ├── 0003-session-cookie-authentication.md
│   │   ├── 0004-synthetic-data-and-settlement-identifiers.md
│   │   ├── 0005-job-queue.md
│   │   ├── 0006-file-storage-and-upload.md
│   │   ├── 0007-csv-parsing-and-preview.md
│   │   ├── 0008-mapping-profiles-and-normalization.md
│   │   ├── 0009-reconciliation-engine-design.md
│   │   ├── 0010-exceptions-and-continuity.md
│   │   ├── 0011-exception-workflow-and-four-eyes.md
│   │   ├── 0012-dashboard-and-exports.md
│   │   ├── 0013-ai-tools-and-scoped-token.md
│   │   ├── 0014-ai-service.md
│   │   ├── 0015-ai-chat-endpoint.md
│   │   ├── 0016-ai-evaluation.md
│   │   ├── 0017-self-hosted-deployment.md
│   │   ├── 0018-free-model-guard-and-doctor.md
│   │   ├── 0019-auth-pages-visual-exception.md
│   │   ├── 0020-ui-design-direction.md
│   │   └── README.md
│   ├── design/
│   │   ├── after/
│   │   ├── before/
│   │   ├── audit.md
│   │   ├── direction.md
│   │   └── unslop-notes.md
│   ├── screenshots/
│   │   ├── assistant-375.png
│   │   ├── assistant-answer.png
│   │   ├── assistant-empty.png
│   │   ├── assistant-error.png
│   │   ├── audit-log-375.png
│   │   ├── audit-log.png
│   │   ├── dashboard-375.png
│   │   ├── design-1280.png
│   │   ├── exception-approval-reviewer.png
│   │   ├── exception-propose-dialog.png
│   │   ├── exception-timeline.png
│   │   ├── exception-workspace.png
│   │   ├── exceptions-375.png
│   │   ├── exceptions-list.png
│   │   ├── export-dialog.png
│   │   ├── import-commit-dialog.png
│   │   ├── import-detail-375.png
│   │   ├── import-detail-preview.png
│   │   ├── import-mapping-375.png
│   │   ├── import-mapping-flags.png
│   │   ├── import-mapping-gateway.png
│   │   ├── import-mapping-results.png
│   │   ├── import-validation-375.png
│   │   ├── import-validation-report.png
│   │   ├── imports-list.png
│   │   ├── imports-upload-dialog.png
│   │   ├── no-access.png
│   │   ├── org-switcher-open.png
│   │   ├── overview-1280.png
│   │   ├── overview-375.png
│   │   ├── overview-dashboard.png
│   │   ├── overview-trend-table.png
│   │   ├── reconciliation-375.png
│   │   ├── reconciliation-group-dialog.png
│   │   ├── reconciliation-list.png
│   │   ├── reconciliation-new-run.png
│   │   ├── reconciliation-run-detail.png
│   │   ├── reports-exports.png
│   │   ├── select-organization.png
│   │   ├── signin-375.png
│   │   ├── signin-768.png
│   │   ├── signin-error.png
│   │   ├── signin.png
│   │   ├── transaction-detail-drawer.png
│   │   ├── transactions-375.png
│   │   └── transactions-explorer.png
│   ├── ai-evaluation.md
│   ├── ai-models.md
│   ├── ai-service.md
│   ├── api.md
│   ├── architecture.md
│   ├── database-design.md
│   ├── exports.md
│   ├── free-stack.md
│   ├── imports.md
│   ├── known-limitations.md
│   ├── matching-rules.md
│   ├── operations.md
│   ├── performance.md
│   ├── README.md
│   ├── ReconAI system design.pdf
│   ├── security-review.md
│   ├── security.md
│   ├── synthetic-data.md
│   └── testing.md
├── load/
├── packages/
│   ├── engine/
│   │   ├── src/
│   │   ├── package.json
│   │   └── tsconfig.json
│   ├── shared/
│   │   ├── src/
│   │   ├── package.json
│   │   └── tsconfig.json
│   └── synth/
│       ├── src/
│       ├── package.json
│       ├── tsconfig.json
│       └── vitest.config.ts
├── samples/
│   ├── format-b/
│   │   ├── bank-statement.csv
│   │   ├── gateway-transactions.csv
│   │   ├── ground-truth.json
│   │   └── manifest.json
│   ├── .gitkeep
│   ├── bank-statement.csv
│   ├── gateway-transactions.csv
│   ├── ground-truth.json
│   └── manifest.json
├── scripts/
│   ├── backup/
│   │   ├── create.ts
│   │   ├── lib.ts
│   │   ├── prune.ts
│   │   └── restore-test.ts
│   ├── deploy/
│   │   ├── create-admin.ts
│   │   ├── gen-env.ts
│   │   └── smoke.ts
│   ├── docs/
│   │   ├── gen-api-doc.ts
│   │   ├── gen-config-table.ts
│   │   ├── gen-tree.ts
│   │   └── generate.ts
│   ├── load/
│   │   ├── prepare.ts
│   │   ├── report.ts
│   │   └── run.ts
│   ├── ai-env-check.ts
│   ├── build-ai-eval-cases.ts
│   ├── check-docs-links.ts
│   ├── check-licenses.ts
│   ├── db-bootstrap.ts
│   ├── db-seed.ts
│   ├── db-status.ts
│   ├── dev-ai-tools-demo.ts
│   ├── dev-backfill-exceptions.ts
│   ├── dev-enqueue-test-job.ts
│   ├── dev-load-demo-data.ts
│   ├── dev-run-cleanup.ts
│   ├── export-ai-fixtures.ts
│   ├── export-ai-tool-schemas.ts
│   ├── perf-export.ts
│   ├── perf-recon-cold.ts
│   ├── recon-golden-update.ts
│   ├── render-eval-report.ts
│   ├── scan-secrets.ts
│   └── secrets-allowlist.json
├── services/
│   └── ai-service/
│       ├── eval/
│       ├── scripts/
│       ├── src/
│       ├── tests/
│       ├── .gitkeep
│       ├── Dockerfile
│       ├── pyproject.toml
│       └── README.md
├── test-results/
│   └── .last-run.json
├── tests/
│   ├── e2e/
│   │   ├── support/
│   │   ├── .gitkeep
│   │   ├── a11y-sweep.spec.ts
│   │   ├── ai-assistant.spec.ts
│   │   ├── auth-and-orgs.spec.ts
│   │   ├── csp.spec.ts
│   │   ├── exceptions.spec.ts
│   │   ├── global-setup.ts
│   │   ├── global-teardown.ts
│   │   ├── imports.spec.ts
│   │   ├── phase5.spec.ts
│   │   ├── playwright.config.ts
│   │   ├── reconciliation.spec.ts
│   │   ├── rules.spec.ts
│   │   └── screenshots.spec.ts
│   └── fixtures/
│       ├── golden/
│       ├── mapping-profiles/
│       ├── .gitkeep
│       └── ai-tool-schemas.json
├── .dockerignore
├── .editorconfig
├── .env.ai.example
├── .env.example
├── .env.prod.example
├── .gitignore
├── .nvmrc
├── .prettierignore
├── .prettierrc
├── CHANGELOG.md
├── docker-compose.pitr.yml
├── docker-compose.prod.yml
├── docker-compose.yml
├── eslint.config.mjs
├── package-lock.json
├── package.json
├── README.md
└── tsconfig.base.json
```
<!-- /GENERATED:TREE -->

---

## Local Development Setup

### Prerequisites

- **Node.js** `>=20` (`.nvmrc` specifies `22`) and `npm`
- **Docker** and **Docker Compose**
- **Python 3.11+** (optional, required only if running `services/ai-service`)

### 1. Install Dependencies and Configure Environment

```bash
npm install
cp .env.example .env
```

Review `.env` if you need to adjust ports (`PORT`, `WEB_PORT`, `POSTGRES_PORT`) or `SEED_USER_PASSWORD`.

### 2. Start PostgreSQL and Initialize the Database

```bash
docker compose up -d postgres
npm run db:bootstrap
npm run db:migrate
npm run db:seed
```

`db:bootstrap` creates the least-privilege `reconly_app` database role used by the API and worker at runtime. `db:migrate` runs all migrations in `database/migrations/` as the owner role (`MIGRATION_DATABASE_URL`). `db:seed` creates two sample organizations (`Acme Payments Pvt Ltd` and `Northwind Retail`), default rule sets, and six development accounts using `SEED_USER_PASSWORD` from `.env`:

- `admin@acme.test` (Acme, Admin)
- `analyst@acme.test` (Acme, Analyst)
- `reviewer@acme.test` (Acme, Reviewer)
- `auditor@acme.test` (Acme, Auditor)
- `admin@northwind.test` (Northwind, Admin)
- `multi@reconly.test` (Acme Analyst and Northwind Reviewer)

### 3. Build Workspaces and Start Services

```bash
npm run build
```

Run the API, background worker, and web dev server in separate terminals:

```bash
npm run dev:api
npm run dev:worker
npm run dev:web
```

- Web UI: `http://localhost:5173` (proxies `/api` to `http://localhost:4000`)
- API health check: `http://localhost:4000/api/v1/health`

To load a deterministic synthetic dataset (`seed 2026`, 300 payments) into Acme via the HTTP API:

```bash
npm run demo:load
```

### 4. Optional: Start the AI Investigation Service

```bash
npm run ai:setup
```

Configure `AI_SERVICE_URL=http://localhost:8001` in `.env` and copy a provider preset from [`.env.ai.example`](./.env.ai.example) (see [docs/ai-models.md](./docs/ai-models.md) for Ollama local and hosted free-tier setup, privacy rules, and troubleshooting). Verify your model with `npm run ai:doctor`, then start the service:

```bash
cd services/ai-service
PYTHONPATH=src .venv/bin/uvicorn reconly_ai.main:get_app --factory --host 127.0.0.1 --port 8001
```

---

## Environment Variables

API configuration is validated at startup by `apps/api/src/config/env.ts`; AI service configuration is validated by `services/ai-service/src/reconly_ai/config.py`.

### API, Worker, and Database Variables

<!-- GENERATED:CONFIG -->
| Component | Variable | Requirement | Default | Purpose |
| --- | --- | --- | --- | --- |
| API / Worker | `NODE_ENV` | Optional | `development` | Runtime mode (`development`, `test`, `production`) |
| API / Worker | `PORT` | Optional | `4000` | API HTTP listen port |
| API / Worker | `DATABASE_URL` | Required | — | PostgreSQL connection string for `reconly_app` |
| API / Worker | `DB_POOL_MAX` | Optional | `10` | Maximum `pg.Pool` connections per process (`1..100`) |
| API / Worker | `LOG_LEVEL` | Required | — | Pino log level |
| API / Worker | `WEB_ORIGIN` | Required | — | Allowed browser origin for CORS and CSRF checks |
| API / Worker | `SESSION_IDLE_MINUTES` | Optional | `30` | Sliding session idle timeout in minutes |
| API / Worker | `SESSION_ABSOLUTE_HOURS` | Optional | `12` | Absolute session lifetime in hours |
| API / Worker | `TRUST_PROXY` | Required | — | Express `trust proxy` setting behind reverse proxy |
| API / Worker | `RATE_LIMIT_LOGIN_MAX` | Optional | `10` | Max login requests per IP per 15 minutes |
| API / Worker | `RATE_LIMIT_GENERAL_MAX` | Optional | `300` | Max API requests per IP per minute |
| API / Worker | `WORKER_CONCURRENCY` | Optional | `2` | Worker concurrent job slots per queue |
| API / Worker | `WORKER_SHUTDOWN_SECONDS` | Optional | `30` | Graceful worker shutdown drain timeout |
| API / Worker | `ENABLE_SYSTEM_TEST_JOBS` | Required | — | Enable `system.echo`/`system.fail` test jobs |
| API / Worker | `STORAGE_DIR` | Required | — | Private local FileStore root directory |
| API / Worker | `MAX_UPLOAD_BYTES` | Optional | `52_428_800` | Maximum CSV upload size in bytes |
| API / Worker | `MAX_UPLOAD_LINES_HARD` | Optional | `400_000` | Hard line-count cap during streaming CSV upload |
| API / Worker | `PREVIEW_MAX_BYTES` | Optional | `1_048_576` | Maximum bytes read from file start for CSV preview |
| API / Worker | `MAX_IMPORT_ROWS` | Optional | `200_000` | Maximum rows allowed in whole-file validation/commit |
| API / Worker | `EXPORT_TTL_HOURS` | Optional | `24` | Export file retention lifetime in hours |
| API / Worker | `EXPORT_MAX_ROWS` | Optional | `1_000_000` | Maximum rows allowed in a single CSV export |
| API / Worker | `AI_TOKEN_SECRET` | Required | — | HMAC-SHA256 secret (>=32 chars) for scoped AI tool tokens |
| API / Worker | `AI_TOKEN_TTL_SECONDS` | Optional | `300` | Scoped AI tool token lifetime in seconds |
| API / Worker | `AI_MAX_TOOL_CALLS_PER_MESSAGE` | Optional | `8` | Maximum AI tool calls per assistant message |
| API / Worker | `AI_SERVICE_URL` | Required | — | Base URL of `services/ai-service` (optional) |
| API / Worker | `AI_SERVICE_TIMEOUT_SECONDS` | Optional | `45` | API timeout waiting for AI service response |
| API / Worker | `AI_RATE_LIMIT_PER_USER_PER_MINUTE` | Optional | `6` | Per-user AI message limit per minute |
| API / Worker | `AI_DAILY_TOKEN_BUDGET_PER_ORG` | Required | — | Daily AI token budget per organization |
| API / Worker | `AI_MAX_PENDING_PER_USER` | Optional | `1` | Max concurrent pending AI messages per user |
| Web Dev | `WEB_PORT` | Optional | `5173` | Vite dev server port (paired with `WEB_ORIGIN`) |
| Web Dev | `API_PORT` | Optional | `4000` | API port targeted by Vite `/api` dev proxy |
| AI Service | `API_BASE_URL` | Optional | `http://localhost:4000` | Reconly API base URL called by `services/ai-service` |
| AI Service | `AI_PROVIDER` | Optional | `openai_compatible` | Model provider (`openai_compatible`, `demo`, `fake`, `anthropic`) |
| AI Service | `AI_BASE_URL` | Optional | `http://localhost:11434/v1` | OpenAI-compatible `/v1` base URL (default Ollama) |
| AI Service | `AI_MODEL` | Conditional | — | Model identifier (required for `openai_compatible` and `anthropic`) |
| AI Service | `AI_API_KEY` | Optional | — | Optional bearer key for `openai_compatible` endpoints |
| AI Service | `ANTHROPIC_API_KEY` | Conditional | — | API key when `AI_PROVIDER=anthropic` is explicitly enabled |
| AI Service | `AI_ALLOW_FAKE_PROVIDER` | Optional | `false` | Gate allowing `fake` or `demo` AI providers |
| AI Service | `AI_MAX_TOOL_CALLS` | Optional | `8` | AI service per-turn tool call cap |
| AI Service | `AI_TURN_TIMEOUT_SECONDS` | Optional | `30` | AI service per-turn wall-clock timeout in seconds |
| AI Service | `AI_MAX_OUTPUT_TOKENS` | Optional | `2000` | Max completion tokens requested per model call |
| AI Service | `AI_MAX_TOOL_RESULT_CHARS` | Optional | `20000` | Max serialized chars per tool result sent to model |
<!-- /GENERATED:CONFIG -->

### AI Service Variables (`services/ai-service`)

| Variable | Default | Description |
| --- | --- | --- |
| `API_BASE_URL` | `http://localhost:4000` | Reconly API base URL called for `/ai-tools` |
| `AI_PROVIDER` | `openai_compatible` | `openai_compatible`, `demo`, `fake`, or `anthropic` |
| `AI_BASE_URL` | `http://localhost:11434/v1` | OpenAI-compatible endpoint (Ollama default) |
| `AI_MODEL` | — | Model identifier (required for `openai_compatible` and `anthropic`) |
| `AI_API_KEY` | — | Optional API key for `openai_compatible` |
| `ANTHROPIC_API_KEY` | — | API key when `AI_PROVIDER=anthropic` |
| `AI_ALLOW_FAKE_PROVIDER` | `false` | Must be `true` to enable `demo` or `fake` providers |
| `AI_MAX_TOOL_CALLS` | `8` | Max tool-calling iterations per investigation |
| `AI_TURN_TIMEOUT_SECONDS` | `30` | Timeout per investigation turn |
| `AI_MAX_OUTPUT_TOKENS` | `2000` | Max completion tokens requested from provider |
| `AI_MAX_TOOL_RESULT_CHARS` | `20000` | Truncation ceiling for serialized tool outputs |

---

## API Reference

All 59 routes in `apps/api/src/http/route-policy.ts` are served under `/api/v1`. Errors use RFC 9457 `application/problem+json`. Mutating cookie-authenticated routes require `X-CSRF-Token` and a matching `Origin` header.

| Area | Method | Path | Permission / Auth |
| --- | --- | --- | --- |
| **Health & Auth** | `GET` | `/api/v1/health` | Public |
| | `POST` | `/api/v1/auth/login` | Public |
| | `POST` | `/api/v1/auth/logout` | Session + CSRF |
| | `GET` | `/api/v1/me` | Session |
| **Organizations & Audit** | `GET` | `/api/v1/orgs/:orgId` | `data.view` |
| | `GET` | `/api/v1/orgs/:orgId/audit-events` | `audit.view` |
| **Jobs** | `GET` | `/api/v1/orgs/:orgId/jobs` | `data.view` |
| | `GET` | `/api/v1/orgs/:orgId/jobs/:jobId` | `data.view` |
| **Sources & Mappings** | `GET` | `/api/v1/orgs/:orgId/sources` | `data.view` |
| | `POST` | `/api/v1/orgs/:orgId/sources` | `mappings.edit` + CSRF |
| | `GET` | `/api/v1/orgs/:orgId/sources/:sourceId/mapping-profiles` | `data.view` |
| | `GET` | `/api/v1/orgs/:orgId/sources/:sourceId/mapping-profiles/:profileId` | `data.view` |
| **CSV Imports** | `GET` | `/api/v1/orgs/:orgId/imports` | `data.view` |
| | `POST` | `/api/v1/orgs/:orgId/imports` | `imports.upload_commit` + CSRF |
| | `GET` | `/api/v1/orgs/:orgId/imports/:id` | `data.view` |
| | `GET` | `/api/v1/orgs/:orgId/imports/:id/preview` | `data.view` |
| | `POST` | `/api/v1/orgs/:orgId/imports/:id/preview` | `imports.upload_commit` + CSRF |
| | `GET` | `/api/v1/orgs/:orgId/imports/:id/mapping` | `data.view` |
| | `POST` | `/api/v1/orgs/:orgId/imports/:id/mapping/check` | `mappings.edit` + CSRF |
| | `PUT` | `/api/v1/orgs/:orgId/imports/:id/mapping` | `mappings.edit` + CSRF + `If-Match` |
| | `POST` | `/api/v1/orgs/:orgId/imports/:id/validate` | `imports.upload_commit` + CSRF + `Idempotency-Key` |
| | `GET` | `/api/v1/orgs/:orgId/imports/:id/validation` | `data.view` |
| | `POST` | `/api/v1/orgs/:orgId/imports/:id/commit` | `imports.upload_commit` + CSRF + `Idempotency-Key` + `If-Match` |
| **Rule Sets** | `GET` | `/api/v1/orgs/:orgId/rule-sets` | `data.view` |
| | `GET` | `/api/v1/orgs/:orgId/rule-sets/active` | `data.view` |
| | `GET` | `/api/v1/orgs/:orgId/rule-sets/:id` | `data.view` |
| | `POST` | `/api/v1/orgs/:orgId/rule-sets` | `rules.manage` + CSRF |
| | `POST` | `/api/v1/orgs/:orgId/rule-sets/:id/activate` | `rules.manage` + CSRF |
| **Reconciliation Runs** | `POST` | `/api/v1/orgs/:orgId/recon-runs` | `recon.run` + CSRF + `Idempotency-Key` |
| | `GET` | `/api/v1/orgs/:orgId/recon-runs` | `data.view` |
| | `GET` | `/api/v1/orgs/:orgId/recon-runs/:id` | `data.view` |
| | `GET` | `/api/v1/orgs/:orgId/recon-runs/:id/groups` | `data.view` |
| **Exceptions** | `GET` | `/api/v1/orgs/:orgId/exceptions` | `data.view` |
| | `GET` | `/api/v1/orgs/:orgId/exceptions/summary` | `data.view` |
| | `GET` | `/api/v1/orgs/:orgId/assignees` | `data.view` |
| | `GET` | `/api/v1/orgs/:orgId/exceptions/:id` | `data.view` |
| | `POST` | `/api/v1/orgs/:orgId/exceptions/:id/assign` | `exceptions.work` + CSRF + `Idempotency-Key` + `If-Match` |
| | `POST` | `/api/v1/orgs/:orgId/exceptions/:id/start` | `exceptions.work` + CSRF + `Idempotency-Key` + `If-Match` |
| | `POST` | `/api/v1/orgs/:orgId/exceptions/:id/notes` | `exceptions.work` + CSRF + `Idempotency-Key` + `If-Match` |
| | `POST` | `/api/v1/orgs/:orgId/exceptions/:id/propose` | `exceptions.work` + CSRF + `Idempotency-Key` + `If-Match` |
| | `POST` | `/api/v1/orgs/:orgId/exceptions/:id/approve` | `exceptions.decide` + CSRF + `Idempotency-Key` + `If-Match` |
| | `POST` | `/api/v1/orgs/:orgId/exceptions/:id/reject` | `exceptions.decide` + CSRF + `Idempotency-Key` + `If-Match` |
| | `POST` | `/api/v1/orgs/:orgId/exceptions/:id/reopen` | `exceptions.work` + CSRF + `Idempotency-Key` + `If-Match` |
| **AI Chat** | `GET` | `/api/v1/orgs/:orgId/exceptions/:exceptionId/ai/messages` | `ai.use` |
| | `POST` | `/api/v1/orgs/:orgId/exceptions/:exceptionId/ai/messages` | `ai.use` + CSRF |
| **Dashboard & Explorer** | `GET` | `/api/v1/orgs/:orgId/dashboard/summary` | `data.view` |
| | `GET` | `/api/v1/orgs/:orgId/dashboard/trends` | `data.view` |
| | `GET` | `/api/v1/orgs/:orgId/transactions` | `data.view` |
| | `GET` | `/api/v1/orgs/:orgId/transactions/:id` | `data.view` |
| **Exports** | `POST` | `/api/v1/orgs/:orgId/exports` | `exports.create` + CSRF + `Idempotency-Key` |
| | `GET` | `/api/v1/orgs/:orgId/exports` | `exports.create` |
| | `GET` | `/api/v1/orgs/:orgId/exports/:id` | `exports.create` |
| | `GET` | `/api/v1/orgs/:orgId/exports/:id/download` | `exports.create` |
| **AI Tools (Internal)** | `GET` | `/api/v1/orgs/:orgId/ai-tools/exceptions/:exceptionId` | Scoped `ai:read` Bearer |
| | `GET` | `/api/v1/orgs/:orgId/ai-tools/exceptions/:exceptionId/transactions` | Scoped `ai:read` Bearer |
| | `GET` | `/api/v1/orgs/:orgId/ai-tools/exceptions/:exceptionId/rule-explanation` | Scoped `ai:read` Bearer |
| | `GET` | `/api/v1/orgs/:orgId/ai-tools/runs/:runId/summary` | Scoped `ai:read` Bearer |
| | `GET` | `/api/v1/orgs/:orgId/ai-tools/transactions/search` | Scoped `ai:read` Bearer |
| | `GET` | `/api/v1/orgs/:orgId/ai-tools/imports/:batchId/summary` | Scoped `ai:read` Bearer |

The Python AI service exposes `GET /healthz` and `POST /investigate`. See [docs/api.md](./docs/api.md) for the generated endpoint matrix and problem codes.

---

## Testing and Quality Assurance

Integration tests target a dedicated `reconly_test` database and temporary storage directories; they do not touch the development database (`reconly`).

```bash
# Lint, typecheck, and build all Node workspaces
npm run lint
npm run typecheck
npm run build

# Unit and integration tests across all workspaces
npm test

# End-to-end Playwright suite (requires PostgreSQL up, migrated, and seeded)
npm run test:e2e

# AI service linting, strict mypy, pytest, and recorded replay evaluation
npm run ai:check

# Security, license, and documentation consistency checks
npm run security:scan-secrets
npm run security:licenses
npm run docs:check
npm run docs:links

# Synthetic data generation and verification
npm run synth:generate -- --seed 42 --volume 300 --gateway-format a --as-of 2026-03-31 --out samples
npm run synth:verify -- --dir samples
```

---

## Self-Hosted Deployment

Reconly includes a single-machine Docker Compose production setup in `docker-compose.prod.yml` using PostgreSQL 16, a one-shot `migrate` container, single-replica `api` and `worker` containers (required because HTTP rate limiters use in-memory `MemoryStore`), and Caddy (`deploy/Caddyfile` / `deploy/Caddyfile.http`) serving the built web assets and strict CSP headers.

1. Generate `.env.prod` (`0600`) with random secrets:

   ```bash
   npm run deploy:gen-env
   ```

2. Build and start the stack:

   ```bash
   docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
   ```

   To include the optional AI service container, add `--profile ai` (configured for a host Ollama endpoint via `AI_BASE_URL=http://host.docker.internal:11434/v1`).

3. Create the initial organization and administrator account inside the `migrate` (`tools` stage) container:

   ```bash
   npm run deploy:create-admin
   ```

4. Run the deployment smoke check:

   ```bash
   npm run deploy:smoke -- https://localhost:8443 --insecure
   ```

5. Backups and restore verification:

   ```bash
   npm run backup:create -- --with-storage
   npm run backup:restore-test
   ```

Continuous PostgreSQL WAL archiving is provided as an opt-in override in `docker-compose.pitr.yml` (documented in [docs/operations.md](./docs/operations.md); not drilled in CI).

---

## Additional Documentation

- [docs/architecture.md](./docs/architecture.md) — Sequence diagrams and state machines
- [docs/database-design.md](./docs/database-design.md) — Schema, RLS policies, and append-only invariants
- [docs/matching-rules.md](./docs/matching-rules.md) — 5-stage matching engine specification
- [docs/security.md](./docs/security.md) and [docs/security-review.md](./docs/security-review.md) — Threat controls, CSP, and dependency audit notes
- [docs/ai-service.md](./docs/ai-service.md) and [docs/ai-evaluation.md](./docs/ai-evaluation.md) — AI architecture and evaluation methodology
- [docs/operations.md](./docs/operations.md) — Single-machine operations, backups, and secret rotation
- [docs/decisions/README.md](./docs/decisions/README.md) — Architecture Decision Records (ADRs 0001–0019)
