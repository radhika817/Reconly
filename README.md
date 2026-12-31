# Reconly

**Don't just find financial discrepancies. Investigate them.**

Reconly is a multi-tenant payment reconciliation and exception-investigation platform built with free, self-hostable software. It ingests payment gateway and bank CSV exports, runs a deterministic BigInt reconciliation engine across five matching stages, tracks exceptions through a four-eyes approval workflow, and provides an evidence-cited, read-only AI investigation assistant.

> **Status (`v0.1.0`):** Synthetic data only; not connected to real payment gateways or bank accounts. The AI assistant is advisory only and never modifies records or approves exceptions.

## Table of Contents

- [Capability Status](#capability-status)
- [Screenshots](#screenshots)
- [How It Works](#how-it-works)
- [Quick Start (Development)](#quick-start-development)
- [Self-Hosted Deployment](#self-hosted-deployment)
- [AI Assistant (Free & Local)](#ai-assistant-free--local)
- [Testing and Quality](#testing-and-quality)
- [Security and Data Handling](#security-and-data-handling)
- [Project Structure](#project-structure)
- [Configuration](#configuration)
- [Known Limitations](#known-limitations)
- [Contributing](#contributing)
- [License](#license)

---

## Capability Status

| Capability | Status | Notes | Documentation |
| --- | --- | --- | --- |
| Multi-source CSV import | Implemented | Streaming upload, SHA-256 dedupe, preview, versioned mapping, whole-file validation, atomic commit | [docs/imports.md](./docs/imports.md) |
| Deterministic reconciliation engine | Implemented | Pure 5-stage BigInt engine (`@reconly/engine`), 10 outcomes, immutable rule sets | [docs/matching-rules.md](./docs/matching-rules.md) |
| Exception management & four-eyes | Partial | Assign, start, notes, propose, approve/reject (trigger-enforced), reopen; manual match confirm, severity override, and bulk assign are not built | [docs/decisions/0011-exception-workflow-and-four-eyes.md](./docs/decisions/0011-exception-workflow-and-four-eyes.md) |
| AI investigation assistant | Partial | Scoped `ai:read` tools, citation resolver, local-first `openai_compatible` & `DemoProvider`; evaluated only via `recorded_replay` (no live model result yet) | [docs/ai-service.md](./docs/ai-service.md), [docs/ai-evaluation.md](./docs/ai-evaluation.md) |
| Dashboard, explorer & CSV exports | Implemented | Run-scoped overview & trends, multi-filter explorer, streaming formula-safe CSV exports | [docs/exports.md](./docs/exports.md) |
| Auditability & access control | Implemented | Cookie-session auth, CSRF, forced PostgreSQL RLS, append-only audit/decision logs | [docs/security.md](./docs/security.md) |
| Performance at target scale | Partial | Load-tested at 393k transactions (50 connections); Explorer & Runs met target, other single-machine scenarios exceeded target | [docs/performance.md](./docs/performance.md) |
| Historical intelligence & what-if simulator | Not built | Planned in optional Phases 9–10 (not started) | [docs/known-limitations.md](./docs/known-limitations.md) |
| Settlement prediction & anomaly detection | Not built | Planned in optional Phases 9–10 (not started) | [docs/known-limitations.md](./docs/known-limitations.md) |
| Reconciliation graph, NL analytics & MCP interface | Not built | Planned in optional Phases 9–10 (not started) | [docs/known-limitations.md](./docs/known-limitations.md) |

---

## Screenshots

1. **Sign-in**  
   ![Sign-in screen](./docs/screenshots/signin.png)
2. **Imports list**  
   ![Imports list](./docs/screenshots/imports-list.png)
3. **Column mapping editor**  
   ![Mapping editor for gateway CSV](./docs/screenshots/import-mapping-gateway.png)
4. **Whole-file validation report**  
   ![Validation report](./docs/screenshots/import-validation-report.png)
5. **Reconciliation run detail**  
   ![Reconciliation run detail](./docs/screenshots/reconciliation-run-detail.png)
6. **Exception workspace (four-eyes workflow)**  
   ![Exception workspace](./docs/screenshots/exception-workspace.png)
7. **AI investigation assistant (cited findings)**  
   ![AI assistant answer panel](./docs/screenshots/assistant-answer.png)
8. **Overview dashboard**  
   ![Overview dashboard](./docs/screenshots/overview-dashboard.png)
9. **Transactions explorer**  
   ![Transactions explorer](./docs/screenshots/transactions-explorer.png)
10. **CSV exports**  
    ![Exports screen](./docs/screenshots/reports-exports.png)

---

## How It Works

```mermaid
flowchart LR
  CSV["Gateway & Bank CSVs"] --> IMP["Upload, Map, Validate, Commit"]
  IMP --> TX["Normalized BigInt Transactions (RLS)"]
  TX --> ENG["5-Stage Deterministic Engine"]
  ENG --> GRP["Match Groups & Exceptions"]
  GRP --> WF["Analyst Investigation & Reviewer Four-Eyes"]
  GRP --> AI["Read-Only AI Assistant (Cited Evidence)"]
```

### Architecture

- **`apps/api`**: Express REST API (`reconly_app` role, forced RLS, session cookies, CSRF, `pg-boss` job enqueue).
- **`apps/api/src/worker.ts`**: Background worker (`imports.preview`, `imports.validate`, `imports.commit`, `recon.run`, `exports.generate`, `maintenance.cleanup`).
- **`apps/web`**: React + Vite + TanStack Query frontend.
- **`packages/engine`**: Pure deterministic 5-stage matching engine (Stage 1 exact reference, Stage 2 amount/date window, Stage 3 fee-aware & settlement batches, Stage 4 scored candidate suggestions, Stage 5 duplicate/missing/delayed classification -> 10 outcomes; see [docs/matching-rules.md](./docs/matching-rules.md)).
- **`packages/synth`**: Seeded synthetic CSV & ground-truth generator.
- **`services/ai-service`**: Isolated Python FastAPI service with strict schema & citation validation.

---

## Quick Start (Development)

### Prerequisites

- **Node.js** `>= 20` (verified on `v24.19.0`) and **npm**
- **Docker** and **Docker Compose** (provides PostgreSQL 16)
- **Python** `>= 3.11` (verified on `3.14.6`, required only for `services/ai-service` and `npm run ai:check`)

### Verified Setup Sequence

```bash
cp .env.example .env
npm install
npm run build
docker compose up -d
npm run db:bootstrap
npm run db:migrate
npm run db:seed
```

Start the three runtime processes in separate terminals:

```bash
npm run dev:api      # http://localhost:4000
npm run dev:worker   # processes uploads, recon runs, exports, cleanup
npm run dev:web      # http://localhost:5173
```

Open `http://localhost:5173`.

- **Port note:** If port `5173` is occupied, set `WEB_PORT` and `WEB_ORIGIN` together in `.env` (for example `WEB_PORT=5273` and `WEB_ORIGIN=http://localhost:5273`).
- **Worker note:** `dev:worker` must be running for uploads, validation, commits, reconciliation runs, and exports to advance beyond `queued`/`uploaded`.

### Seeded Demo Accounts

All seeded accounts use the password configured in `SEED_USER_PASSWORD` in your `.env` file (see `.env.example`):

| Email | Organization | Role |
| --- | --- | --- |
| `admin@acme.test` | Acme | `admin` |
| `analyst@acme.test` | Acme | `analyst` |
| `reviewer@acme.test` | Acme | `reviewer` |
| `auditor@acme.test` | Acme | `auditor` |
| `admin@northwind.test` | Northwind | `admin` |
| `multi@reconly.test` | Acme / Northwind | `analyst` / `reviewer` |

### What to Try First

1. Generate a synthetic dataset: `npm run synth:generate -- --seed 42 --volume 300 --out samples/generated/demo` (or load full demo data in one step with `npm run demo:load`).
2. Sign in as `analyst@acme.test`, open **Imports**, upload the gateway and bank CSVs, confirm/save mappings, validate, and commit.
3. Open **Reconciliation** and start a new run.
4. Open **Exceptions** to inspect discrepancies, add a note, propose a resolution, and approve as `reviewer@acme.test`.

---

## Self-Hosted Deployment

Reconly ships a self-hosted production-style stack ([docker-compose.prod.yml](./docker-compose.prod.yml)) using PostgreSQL 16, multi-stage Node 22 images ([apps/api/Dockerfile](./apps/api/Dockerfile)), and Caddy ([deploy/web.Dockerfile](./deploy/web.Dockerfile), [deploy/Caddyfile](./deploy/Caddyfile)) with zero paid dependencies. **Single API replica by design:** HTTP rate limiters are in-memory per process ([docs/decisions/0017-self-hosted-deployment.md](./docs/decisions/0017-self-hosted-deployment.md)).

1. **Generate `.env.prod` (mode `0600`, untracked, random secrets):**
   ```bash
   npm run deploy:gen-env
   # Custom host/origin or HTTP-only behind your own TLS proxy:
   # npm run deploy:gen-env -- --origin https://reconly.example:8443
   # npm run deploy:gen-env -- --origin http://localhost:8080
   ```
2. **Build and start the stack** (only Caddy publishes `HTTP_PORT` `8080` and `HTTPS_PORT` `8443`; PostgreSQL stays private):
   ```bash
   docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
   ```
3. **Create the initial organization and admin** (`db:seed` is never run in production):
   ```bash
   set -a; . ./.env.prod; set +a
   docker compose -f docker-compose.prod.yml --env-file .env.prod run --rm --no-deps \
     -e ADMIN_EMAIL=admin@your-org.test \
     -e ADMIN_PASSWORD='YourStrong!Password12' \
     -e ORG_NAME='Your Organization' \
     -e MIGRATION_DATABASE_URL="$MIGRATION_DATABASE_URL" \
     migrate npm run deploy:create-admin
   ```
4. **Run the deployment smoke check** (`--insecure` is for local `tls internal` self-signed certs only; in production pass `NODE_EXTRA_CA_CERTS` to Caddy's root CA from the `caddy_data` volume):
   ```bash
   ADMIN_EMAIL=admin@your-org.test ADMIN_PASSWORD='YourStrong!Password12' \
     npm run deploy:smoke -- https://localhost:8443 --insecure
   ```
5. **Optional local AI assistant (Ollama on host):** set `AI_MODEL=<your-tool-model>` and `AI_SERVICE_URL=http://ai-service:8001` in `.env.prod`, then start with `--profile ai`:
   ```bash
   docker compose -f docker-compose.prod.yml --env-file .env.prod --profile ai up -d
   ```
6. **Operations (logs, backups, update/rollback, stop):**
   - **Logs:** `docker compose -f docker-compose.prod.yml --env-file .env.prod logs -f api worker web`
   - **Backups & restore drill (`pgdata` + `storage`):**
     ```bash
     docker compose -f docker-compose.prod.yml --env-file .env.prod run --rm -T --no-deps \
       -e MIGRATION_DATABASE_URL="$MIGRATION_DATABASE_URL" -e APP_DB_PASSWORD="$APP_DB_PASSWORD" \
       migrate sh -c 'npm run backup:create && npm run backup:restore-test'
     ```
   - **Update / Rollback:** pull the target revision, re-run `up -d --build` (migrations are forward-only; never run `down -v` on production).
   - **Stop (preserving volumes):** `docker compose -f docker-compose.prod.yml --env-file .env.prod down`

Full runbook and PITR WAL archiving: [docs/operations.md](./docs/operations.md) and [docker-compose.pitr.yml](./docker-compose.pitr.yml).

---

## AI Assistant (Free & Local)

Reconly defaults to `AI_PROVIDER=openai_compatible`, which works locally with [Ollama](https://ollama.com) and requires no paid API key:

1. **Deterministic UI demo mode (no LLM required):**
   ```bash
   cd services/ai-service
   AI_PROVIDER=demo AI_ALLOW_FAKE_PROVIDER=true .venv/bin/uvicorn reconly_ai.main:get_app --factory --host 127.0.0.1 --port 8001
   ```
2. **Real local model via Ollama:** Pull a tool-capable model (`ollama pull <model>`), set `AI_PROVIDER=openai_compatible`, `AI_BASE_URL=http://localhost:11434/v1`, `AI_MODEL=<model>`, `AI_TURN_TIMEOUT_SECONDS=120`, and set `AI_SERVICE_URL=http://localhost:8001` and `AI_SERVICE_TIMEOUT_SECONDS=150` in `.env`.

Smaller quantized local models are weaker at strict JSON/citation adherence and may return `insufficient_evidence` more often. With a local model, no data leaves your machine; the optional `anthropic` adapter remains inactive unless `AI_PROVIDER=anthropic` and `ANTHROPIC_API_KEY` are explicitly set. See [docs/ai-service.md](./docs/ai-service.md).

---

## Testing and Quality

Published numbers come only from result files: [docs/performance.md](./docs/performance.md) and [docs/ai-evaluation.md](./docs/ai-evaluation.md).

| Check | Command | Proves |
| --- | --- | --- |
| Workspace tests | `npm test` | Unit, component, and PostgreSQL RLS/RBAC/pipeline integration suites (`reconly_test`) |
| E2E browser suite | `npm run test:e2e` | Chromium flows, axe accessibility, and Phase 8 CSP headers (Playwright starts `dev:api`, `dev:worker`, and `dev:web` and seeds isolated E2E fixtures automatically; requires PostgreSQL migrated + `npm run db:seed`) |
| AI service & replay | `npm run ai:check` | `ruff`, `mypy --strict`, `pytest`, and 30-case `recorded_replay` + 6 flawed recordings |
| Security & licenses | `npm run security:scan-secrets && npm run security:licenses` | Zero leaked secrets and 100% allowlisted production dependencies |
| Docs consistency | `npm run docs:check && npm run docs:links` | Generated `README.md`/`docs/api.md` match code and zero broken markdown links |
| Load & backup drills | `npm run load:prepare && npm run load:run && npm run load:report` / `npm run backup:create && npm run backup:restore-test` | 50-connection benchmarks on 393k transactions and dump/restore/RLS verification |

---

## Security and Data Handling

- Cookie-session auth (`Argon2id`, `HttpOnly`, `SameSite=Lax`, `Secure` in production), CSRF tokens, and `404` non-member tenant hiding.
- Forced PostgreSQL Row-Level Security (`app.org_id`) and append-only financial/audit tables for `reconly_app`.
- Read-only scoped `ai:read` tokens with DB re-validation per tool call and untrusted-data notices.
- Full details: [docs/security.md](./docs/security.md), [docs/security-review.md](./docs/security-review.md), and [docs/free-stack.md](./docs/free-stack.md).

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
│   │   ├── 0019-auth-pages-visual-exception.md
│   │   └── README.md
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
│   │   └── screenshots.spec.ts
│   └── fixtures/
│       ├── golden/
│       ├── mapping-profiles/
│       ├── .gitkeep
│       └── ai-tool-schemas.json
├── .dockerignore
├── .editorconfig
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

## Configuration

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

---

## Known Limitations

See [docs/known-limitations.md](./docs/known-limitations.md) for the full list (no live AI evaluation run yet, single-machine load targets, in-memory HTTP rate limiters, partitioned single-currency matching, UTF-16 unsupported, and unbuilt Phases 9–10).

---

## Contributing

1. Run `npm run lint && npm run typecheck && npm test && npm run docs:check && npm run docs:links` before submitting changes.
2. Any change to `@reconly/engine` matching behavior must bump `ENGINE_VERSION` and update the golden fixture deliberately (`CONFIRM_GOLDEN_UPDATE=1 npm run recon:golden:update`).
3. New Express routes must be classified in `apps/api/src/http/route-policy.ts` and covered by the RBAC matrix.

---

## License

No `LICENSE` file has been added yet. Choose an open-source license (for example `MIT` or `Apache-2.0`) before distributing this repository.
