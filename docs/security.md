# Reconly Security Architecture (Phase 1)

## Authentication Flow

1. Client submits `POST /api/v1/auth/login` with `{ email, password }` and a matching `Origin` (or `Referer`) header.
2. Email is trimmed and normalized to lower-case.
3. Account lockout check: if 5 or more `login_failure` events exist in `auth_events` for `sha256(email)` within the last 15 minutes, the API logs a `lockout` event and returns `429` (`too_many_attempts`) with a `Retry-After` header before checking any password.
4. Password verification uses **Argon2id** (`memoryCost = 19456` KiB, `timeCost = 2`, `parallelism = 1`). When the user does not exist or is inactive, the API still runs `argon2.verify` against a dummy Argon2id hash so response timing does not leak account existence. Unknown users, inactive users, and wrong passwords all return an identical `401` (`invalid_credentials`) response.
5. On success, any previously presented `reconly_sid` cookie session is revoked (preventing session fixation), a new 32-byte random token is generated, and only its hex SHA-256 hash is stored in `sessions`.

## Session & Cookie Settings

- Cookie name: `reconly_sid`
- Flags: `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` when `NODE_ENV=production`
- Idle expiry: `SESSION_IDLE_MINUTES` (default `30` minutes, sliding `last_seen_at` updated at most once every 60 seconds)
- Absolute expiry: `SESSION_ABSOLUTE_HOURS` (default `12` hours)
- `POST /api/v1/auth/logout` revokes the session row in PostgreSQL and clears the cookie.

## CSRF Protection

- Every session stores a random `csrf_token`, returned by `POST /api/v1/auth/login` and `GET /api/v1/me`.
- All state-changing routes (`POST`, `PUT`, `PATCH`, `DELETE`) require:
  1. `Origin` (or `Referer` origin fallback) matching `WEB_ORIGIN`.
  2. `X-CSRF-Token` header matching the session's `csrf_token`, compared with `crypto.timingSafeEqual`.
- `POST /api/v1/auth/login` is exempt from `X-CSRF-Token` (no session exists yet) but enforces the `Origin` check.

## Rate Limiting & Lockout

- Login IP limit: `10` requests per `15` minutes per IP on `/api/v1/auth/login`.
- General API IP limit: `300` requests per `1` minute per IP on `/api/v1/*`.
- Account lockout: `5` failed logins per `email_hash` within `15` minutes triggers `429` (`too_many_attempts`).
- Proxy handling is configurable via `TRUST_PROXY` (default `false`).

## Permission Matrix

Defined in [`packages/shared/src/permissions.ts`](../packages/shared/src/permissions.ts) and enforced server-side by `requirePermission(action)`:

| Action | `admin` | `analyst` | `reviewer` | `auditor` |
| --- | :---: | :---: | :---: | :---: |
| `imports.upload_commit` | Yes | Yes | — | — |
| `mappings.edit` | Yes | Yes | — | — |
| `recon.run` | Yes | Yes | — | — |
| `rules.manage` | Yes | — | — | — |
| `data.view` | Yes | Yes | Yes | Yes |
| `exceptions.work` | Yes | Yes | — | — |
| `exceptions.decide` | — | — | Yes | — |
| `ai.use` | Yes | Yes | Yes | — |
| `exports.create` | Yes | Yes | Yes | Yes |
| `audit.view` | Yes | — | — | Yes |
| `users.manage` | Yes | — | — | — |

## Organization Scoping Rule (`404`, not `403`)

All tenant routes live under `/api/v1/orgs/:orgId/*`. `requireOrgMembership` validates that `:orgId` is a UUID and queries `memberships` inside `withUser` (enforcing PostgreSQL RLS). If the user is not a member—or `:orgId` is invalid—the API responds with `404` (`not_found`), never `403`, so organization existence is never leaked.

## Logging Redaction

Pino is configured to redact `req.headers.cookie`, `req.headers.authorization`, `req.body`, `res.headers["set-cookie"]`, `set-cookie`, and any `password`, `token`, `csrfToken`, or `csrf_token` fields. Failed-login audit rows in `auth_events` store `email_hash` (SHA-256) rather than plaintext emails.

## Background Worker, Idempotency & Error Sanitization (Phase 2)

- **Worker least privilege:** The worker (`apps/api/src/worker.ts`) connects as `reconly_app` (same non-superuser, `NOBYPASSRLS` role as the API). Queue schemas and queues are created only by owner-run migrations (`005_pgboss_queue.sql`); the worker refuses to start if `pgboss.version` is missing.
- **Tenant re-entry:** Every job payload carries `orgId` and `userId`, and handlers re-enter PostgreSQL RLS via `withTenant`. Handlers validate tenant boundaries and never trust unverified cross-tenant IDs.
- **Error sanitization:** Job failures store only a machine `error_code` and a single-line, <=500-character `error_summary`. Stack traces are never written to `jobs.error_summary` or returned by `GET /jobs/:jobId`.
- **Idempotency-Key:** `POST` routes using `idempotent()` or `withIdempotency()` scope keys by `(org_id, user_id, route, key)`, hash canonicalized JSON bodies (or `sourceId:file_sha256` on uploads) with SHA-256, reject payload mismatches with `422 idempotency_key_reuse`, and never persist `5xx` responses. Keys are retained for 24 hours with privileged cleanup planned in a later phase.
- **Queue payload rule:** Because `pgboss` tables are not covered by PostgreSQL RLS, job payloads carry identifiers only (`orgId`, `userId`, `batchId`), never raw file contents or financial rows.

## CSV Upload Controls (Phase 2)

- **Streaming & limits:** Multipart uploads stream via `busboy` to `STORAGE_DIR/tmp` with incremental SHA-256, `MAX_UPLOAD_BYTES` (`413`), and `MAX_UPLOAD_LINES_HARD` (`422`). Temp files are deleted on any validation error, size/line overflow, or client abort.
- **Content sniffing:** First 4 KiB is checked for NUL bytes and binary magic signatures (PDF, ZIP/XLSX, PNG, JPEG, GZIP), returning `415 unsupported_file_type` while tolerating UTF-8 BOMs.
- **Private storage & path safety:** Files are stored with mode `0600` under `0700` directories using random UUID keys (`imports/<orgId>/<uuid>`). Original filenames are sanitized for display metadata only and `storage_key` is never returned in API responses.
- **Composite tenant FK:** `import_batches` references `data_sources(id, org_id)` via a composite foreign key so a batch can never reference another organization's source.
- **Upload rate limit:** `POST /api/v1/orgs/:orgId/imports` enforces a per-`(userId, IP)` limit of 20 uploads per hour.
- **Preview data containment & parser limits:** CSV preview samples are bounded to `PREVIEW_MAX_BYTES` (1 MiB), 50 rows, 200 columns, 200 chars per cell, and 512 KiB JSON. Preview data is stored only in `import_batches.preview` (RLS-protected), returned only to `data.view` callers, and never written to `pgboss` payloads, `jobs.result`, `jobs.error_summary`, `audit_events`, or logs. Parser errors are sanitized to a code and optional record number.
- **Mapping profiles & normalization safety:** `mapping_profiles` is append-only (`SELECT`, `INSERT` only) with forced RLS and a composite FK to `data_sources(id, org_id)`. Profiles contain only column names and normalization options (never cell values), and dry-run `RowIssue` messages never echo raw cell contents.
- **Validation sample containment:** `validation_report.samples` contains truncated file cells (at most 100 chars per cell, 100 samples overall). It is stored solely in `import_batches.validation_report` (RLS-protected), returned only to `data.view` roles, and never written to `pgboss`, `jobs.result`, `jobs.error_summary`, `audit_events`, or logs.
- **Immutable raw & transaction storage:** `raw_records` and `transactions` are append-only (`SELECT`, `INSERT` only for `reconly_app`), protected by forced RLS and composite `(source_id, org_id)` / `(batch_id, org_id, source_id)` foreign keys. `raw_records.payload` is never returned by import endpoints, and commit job outputs contain counts only.
- **Rule sets & activations (`rule_sets`, `rule_set_activations`):** Both tables are append-only (`SELECT` and `INSERT` only for `reconly_app`) with forced RLS by `app.org_id` and a composite FK `(rule_set_id, org_id)` preventing cross-tenant activation. Reading rule sets (`GET /rule-sets`, `/active`, `/:id`) requires `data.view` (all roles); creating or activating a rule set (`POST /rule-sets`, `/:id/activate`) requires `rules.manage` (**`admin` only**), CSRF verification, and writes `rule_set.created` / `rule_set.activated` audit events.
- **Reconciliation runs & match groups (`recon_runs`, `match_groups`, `match_group_members`):** All three tables enforce forced RLS by `app.org_id`; `match_groups` and `match_group_members` are append-only (`SELECT`, `INSERT` only) and `recon_runs` disallows `DELETE`/`TRUNCATE`. `recon.run` job payloads carry `{ orgId, userId, runId }` only (never transaction data), `POST /recon-runs` requires `recon.run` + CSRF, and read endpoints require `data.view`. Audit events record run IDs and aggregate summary counts only.
- **Exceptions & exception events (`exceptions`, `exception_events`, `decisions`):** All three tables enforce forced RLS by `app.org_id` and composite FKs to `recon_runs`, `match_groups`, and `exceptions`. `exception_events` and `decisions` are append-only (`SELECT`, `INSERT` only) and `exceptions` disallows `DELETE`/`TRUNCATE`. Event bodies record IDs, outcomes, severities, and minor-unit amounts only (never transaction descriptions or raw CSV cells). Audit events for workflow actions (`exception.assigned`, `exception.note_added`, `exception.resolution_proposed`, `exception.approved`, `exception.rejected`, `exception.reopened`) never store plain-text notes or reasons—only character lengths (`noteLength`, `reasonLength`). Read endpoints (`GET /exceptions`, `/exceptions/summary`, `/exceptions/:id`, `/assignees`) require `data.view`.
- **Two-layer four-eyes enforcement & workflow permissions:** Workflow actions (`POST /exceptions/:id/assign`, `/start`, `/notes`, `/propose`, `/reopen`) require `exceptions.work` (**`admin`** or **`analyst`**) + CSRF + `If-Match`; approval and rejection (`POST /exceptions/:id/approve`, `/reject`) require `exceptions.decide` (**`reviewer` only** — admins cannot approve) + CSRF + `If-Match`. When `basis_minor > approval.reviewerRequiredAboveMinor`, the approver or rejecter must be a different user from the proposer, enforced both in the API service (`403 four_eyes_violation`) and by the database trigger `trg_decisions_four_eyes` on `decisions`, with `uq_decisions_proposal_decided_once` preventing double decisions.
- **CSV exports (`exports`) & formula-injection defense:** Creating, listing, and downloading exports require `exports.create` (all four roles) + CSRF on `POST /exports` + 20/hour per-user rate limit. Access to an export (`GET /exports/:id`, `/download`) is restricted to its creator or an `admin` (`404` otherwise), and downloads expire after `EXPORT_TTL_HOURS` (`410 export_expired`). Generated CSVs are streamed to `STORAGE_DIR/exports/<orgId>/<exportId>` (mode `0600`), never buffered in memory, never expose `storage_key`, and stream with `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, and `Cache-Control: no-store`. All text cells starting with `=`, `+`, `-`, `@`, TAB, or CR are single-quote prefixed; numeric cells are exempt only when matching `/^-?\d+(\.\d+)?$/`.

## AI Tools & Scoped Token Security (Phase 6a)

- **Scoped read-only token:** `/api/v1/orgs/:orgId/ai-tools/*` accepts only a short-lived HMAC-SHA256 bearer token (`payload.signature` base64url, verified with `crypto.timingSafeEqual` against `AI_TOKEN_SECRET`, TTL `AI_TOKEN_TTL_SECONDS`, default `300s`). Claims bind `{ v: 1, userId, orgId, sessionId, messageId, exceptionId, scope: "ai:read", iat, exp }`. Session cookies are ignored on `/ai-tools/*`, and any non-`/ai-tools` route rejects `Authorization: Bearer ...` with `401 unauthenticated` even when a session cookie is also present.
- **Per-call database re-validation:** Every tool call re-checks `memberships` (`ai.use` from DB role, never from token), `ai_sessions` (`open` and owned by user/exception), `ai_messages` (`status = 'pending'`, returning `409 message_not_pending` otherwise), and `exceptions` inside `withTenant` (`SET LOCAL app.org_id`). Exception-scoped tools (`get_exception_details`, `get_related_transactions`, `get_matching_rule_explanation`) reject any `:exceptionId !== claims.exceptionId` with `404 not_found`.
- **Two-layer limits & untrusted-data containment:** Server-side caps enforce `AI_MAX_TOOL_CALLS_PER_MESSAGE` (default `8`, `429 tool_budget_exceeded` logged as `denied`), `30 req/min` per token, `<= 50` rows per result, `<= 300` characters per string (`truncated: true`), and stripping of ASCII/Unicode control and bidi override characters. Every response wraps data in `{ toolCallId, tool, data, truncated, notice }` where `notice` marks imported values as untrusted data.
- **What the AI can and cannot see:** Tools return normalized transaction fields, exception metadata, event type counts/timestamps, decision reason codes, rule explanations (`derivedFromStoredEvidence: true`), run summaries, and import validation issue counts. They never return `raw_records.payload`, `storage_key`, `validation_report.samples`, user note text, or `decision.note`, and `ai_tool_calls` logs args and count-only `result_summary` (`rowCount`, `truncated`).
- **AI service isolation & startup guards (Phase 6b / 6f):** `services/ai-service` has no database credentials or `AI_TOKEN_SECRET`, disables HTTP redirects, restricts outbound calls to `API_BASE_URL`, enforces `AI_ALLOW_FAKE_PROVIDER=true` before `fake` or `demo` can be used, and never logs tokens, questions, tool results, or answers. Remote `AI_BASE_URL` hosts (outside `localhost`, loopback, `host.docker.internal`, RFC 1918 private networks, or single-label Docker service names) and `AI_PROVIDER=anthropic` are blocked at startup unless `AI_ALLOW_REMOTE_PROVIDER=true` is explicitly set (logging a startup warning with host only and reporting `"endpoint": "local" | "remote"` on `/healthz`); hosted free tiers must only be used with synthetic data. In `NODE_ENV=production`, the API refuses to start if `AI_TOKEN_SECRET` is a `local-dev` placeholder. `RATE_LIMIT_GENERAL_MAX` (default `300`) is configurable for isolated test environments.
- **AI chat endpoint, storage, visibility & budgets (Phase 6c):** `POST` and `GET /api/v1/orgs/:orgId/exceptions/:id/ai/messages` require `ai.use` (`admin`, `analyst`, `reviewer`; `auditor` receives `403`), CSRF on `POST`, and org membership (`404` otherwise). Analyst question text is stored only in `ai_messages.content` (never in `audit_events` or logs beyond `textLength`). Conversation history is scoped to the calling user (`ai_sessions.user_id = tenant.userId`); admins do not read other users' AI sessions in v1. The API re-verifies every cited `tool_call_id` against `ai_tool_calls` before marking an assistant message `complete`, enforces `AI_RATE_LIMIT_PER_USER_PER_MINUTE`, `AI_DAILY_TOKEN_BUDGET_PER_ORG`, and `AI_MAX_PENDING_PER_USER`, and degrades to `503 ai_unavailable` when `AI_SERVICE_URL` is unset or unreachable.

## Maintenance Cleanup & Cross-Tenant Surface (Phase 7a)

- **Only cross-tenant read/write surface:** `public.cleanup_idempotency_keys(older_than interval, max_rows int)` and `public.list_expired_exports(max_rows int)` (Migration `018_cleanup.sql`). Both are `SECURITY DEFINER`, owned by the database owner, use `SET search_path = pg_catalog, public`, contain zero dynamic SQL, accept no `org_id` or `id` parameters, enforce `max_rows` in `1..5000`, and are executable only by `reconly_app`.
- **Daily scheduled cleanup:** `maintenance.cleanup` runs daily at `03:15 UTC` via `pg-boss` (`singletonKey: 'maintenance.cleanup.daily'`) to expire old exports (updating inside `withTenant`, deleting stored export files, writing `export.expired` audit events), purge `idempotency_keys` > 24h, purge revoked/expired `sessions` > 7d, and remove `STORAGE_DIR/tmp` and unreferenced `STORAGE_DIR/exports` files > 24h old. `STORAGE_DIR/imports` is never touched.

## Reverse Proxy CSP & Security Headers (Phase 8 Target)

The reverse proxy serving the `apps/web` SPA in Phase 8 must emit the following headers:

```text
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self' data:; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
X-Frame-Options: DENY
```

> Note: `style-src 'self' 'unsafe-inline'` is currently required only if third-party/runtime inline style attributes are present; scripts remain strictly `script-src 'self'` with zero inline scripts.

## Not Yet Implemented

- Multi-factor authentication (MFA)
- Self-service password reset / email verification
- User invitation and role management endpoints
- Active session listing / remote revocation UI

