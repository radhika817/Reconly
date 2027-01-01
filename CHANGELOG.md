# Changelog

## v0.1.0 (Phases 1–8)

### Phase 1 — Foundation, Auth, RBAC & Synthetic Data
- Monorepo setup (`@reconly/shared`, `@reconly/synth`, `@reconly/engine`, `@reconly/api`, `@reconly/web`).
- PostgreSQL schema foundation with forced Row-Level Security (`app.org_id`) and least-privilege `reconly_app` role.
- Cookie-session auth (`Argon2id`, dummy-hash timing parity, account lockout, CSRF protection, `404` non-member org isolation).
- Web design system & shell (sign-in, org switcher, permission-aware navigation, Audit Log screen) and Playwright E2E suite.
- Deterministic synthetic data generator (`@reconly/synth`) with BigInt paise and ground-truth manifest.

### Phase 2 — Ingestion Pipeline
- PostgreSQL-backed `pg-boss` worker, `jobs` table, and `Idempotency-Key` middleware.
- Streaming CSV upload (`LocalFileStore`, SHA-256 deduplication, magic-byte sniffing), preview, versioned mapping profiles, normalizers, whole-file validation, and atomic commit to `raw_records` and `transactions`.
- Full Imports web UI (list, upload dialog, preview table, mapping editor with live check, validation report, commit summary).

### Phase 3 — Deterministic Reconciliation Engine & Runs
- Pure 5-stage BigInt reconciliation engine (`@reconly/engine` v1.0.0) with 10 deterministic outcomes.
- Immutable versioned `rule_sets`, append-only `rule_set_activations`, and the Rules web screen (`/orgs/:orgId/rules` with version history, read-only diff, new version creation, and activation).
- `recon_runs`, `match_groups`, `match_group_members`, scope-aware exception continuity (`exceptions`, `exception_events`), microsecond cursor pagination, and Reconciliation web screens.
- Golden-file pipeline test and 30-seed database fuzz verification.

### Phase 4 — Exception Workflow & Four-Eyes Approval
- Workflow transitions (`assign`, `start`, `notes`, `propose`, `approve`, `reject`, `reopen`) with optimistic locking (`If-Match`) and two-layer four-eyes enforcement (service + PostgreSQL trigger on `decisions`).
- Exceptions list and Exception Workspace web screens.

### Phase 5 — Dashboard, Explorer & CSV Exports
- Run-scoped dashboard summary and trends, multi-filter Transaction Explorer, and streaming cursor CSV exports with formula-injection escaping.
- Overview dashboard, Transactions explorer, and Exports web screens.

### Phase 6 — AI Investigation Service & Evaluation
- Scoped short-lived HMAC `ai:read` bearer tokens and 6 read-only `/ai-tools/*` endpoints with per-call DB re-validation.
- Isolated Python FastAPI AI service (`services/ai-service`) with citation validation, repair retry, `DemoProvider`, and local-first `OpenAICompatibleProvider` (Ollama).
- SSE chat endpoint and Exception Workspace Assistant panel.
- Frozen synthetic evaluation case set (30 cases + 6 flawed recordings), deterministic scorer, CI `recorded_replay`, and local-only `live` runner.
- Free-model guard (`AI_ALLOW_REMOTE_PROVIDER`), `429`/`503` rate-limit retries and pacing (`AI_MIN_SECONDS_BETWEEN_CALLS`), `npm run ai:doctor`, provider presets (`.env.ai.example`, `docs/ai-models.md`), and ADR 0018.

### Phase 7 — Security Hardening, Load Testing & Backup/Restore
- Isolated export memory verification (flat RSS/heap across 100k–400k rows), daily `maintenance.cleanup` job (`018_cleanup.sql`), central `ROUTE_POLICY` coverage guard, secrets scan, license checker, dependency advisory regression tests, and Phase 8 CSP E2E verification.
- 50-connection load test suite on 393k transactions (`load:prepare`, `load:run`, `load:report`) and Explorer index fix.
- `backup:create`, `backup:restore-test`, `prune.ts`, opt-in `docker-compose.pitr.yml`, and `docs/operations.md`.

### Phase 8 — Self-Hosted Deployment, Documentation & Verification
- Self-hosted production Docker Compose stack (`docker-compose.prod.yml`), multi-stage `apps/api/Dockerfile` (`tools` + `runtime` stages), Caddy web image (`deploy/web.Dockerfile`, `deploy/Caddyfile`, `deploy/Caddyfile.http`), `.env.prod.example`, `.dockerignore`, and `deploy:gen-env`, `deploy:create-admin`, `deploy:smoke` scripts ([ADR 0017](./docs/decisions/0017-self-hosted-deployment.md)).
- Generated `docs/api.md`, `README.md` tree/config generators (`docs:generate`, `docs:check`), markdown/mermaid link checker (`docs:links`), `docs/README.md`, `docs/testing.md`, `docs/known-limitations.md`, self-contained E2E fixtures, and clean-copy verification.

