# Architecture Decision Records (ADRs)

| ADR | Title | Key Decision | Status |
| --- | --- | --- | --- |
| [0001](./0001-modular-monolith-and-stack.md) | Modular Monolith & Stack | TypeScript Express API + React/Vite web + Python FastAPI AI service + PostgreSQL | Accepted |
| [0002](./0002-database-access-and-migrations.md) | Database Access & Migrations | Owner role runs forward-only SQL migrations; runtime `reconly_app` uses forced RLS | Accepted |
| [0003](./0003-session-cookie-authentication.md) | Session Cookie Authentication | Server-side sessions with `HttpOnly` cookie, SHA-256 token hash, and in-memory CSRF token | Accepted |
| [0004](./0004-synthetic-data-and-settlement-identifiers.md) | Synthetic Data & Settlement Identifiers | Seeded Mulberry32 generator (`@reconly/synth`), BigInt paise, deterministic ground truth | Accepted |
| [0005](./0005-job-queue.md) | Background Job Queue | `pg-boss` on PostgreSQL (no Redis), worker as `reconly_app`, `Idempotency-Key` support | Accepted |
| [0006](./0006-file-storage-and-upload.md) | File Storage & Upload | `LocalFileStore` (`0700`/`0600`), streaming `busboy` upload, SHA-256 deduplication | Accepted |
| [0007](./0007-csv-parsing-and-preview.md) | CSV Parsing & Preview | Streaming `csv-parse`, UTF-8 / Windows-1252, bounded 50-row preview, no UTF-16 | Accepted |
| [0008](./0008-mapping-profiles-and-normalization.md) | Mapping Profiles & Normalization | Versioned append-only mapping profiles, suggestion engine, pure BigInt normalizers | Accepted |
| [0009](./0009-reconciliation-engine-design.md) | Reconciliation Engine Design | Pure 5-stage BigInt engine (`@reconly/engine`), no DB/clock, partition per currency | Accepted |
| [0010](./0010-exceptions-and-continuity.md) | Exceptions & Continuity | Fingerprint over sorted member IDs only; scope-aware auto-resolve/supersede; human resolutions stand | Accepted |
| [0011](./0011-exception-workflow-and-four-eyes.md) | Exception Workflow & Four-Eyes | Service + DB trigger four-eyes enforcement above `reviewerRequiredAboveMinor`; `reviewer`-only approve/reject | Accepted |
| [0012](./0012-dashboard-and-exports.md) | Dashboard & CSV Exports | Single-run dashboard figures, streaming cursor CSV exports with formula-injection escaping | Accepted |
| [0013](./0013-ai-tools-and-scoped-token.md) | AI Tools & Scoped Token | Short-lived HMAC-SHA256 `ai:read` bearer token, per-call DB re-validation, 6 read-only tools | Accepted |
| [0014](./0014-ai-service.md) | Python AI Service | Isolated FastAPI service, `LlmProvider` abstraction, strict JSON & citation resolver | Accepted |
| [0015](./0015-ai-chat-endpoint.md) | AI Chat Endpoint | SSE progress + validated final answer (never raw tokens), per-user session visibility, org budgets | Accepted |
| [0016](./0016-ai-evaluation.md) | AI Evaluation Suite | Frozen pipeline-built cases, deterministic scorer, CI `recorded_replay`, local-only `live` runner | Accepted |
| [0017](./0017-self-hosted-deployment.md) | Self-Hosted Deployment | Single-machine `docker-compose.prod.yml` + Caddy HTTPS/CSP, `tools` vs `runtime` stages, single API replica | Accepted |
| [0019](./0019-auth-pages-visual-exception.md) | Auth Pages Visual Exception | Dedicated `--color-auth-*` navy/royal-blue tokens and split layout scoped to sign-in and select-organization | Accepted |

