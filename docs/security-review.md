# Reconly Security Review (Phase 7a)

## 1. Threats and Controls Checklist

Every threat from the system design ("Threats and controls") mapped to its implementation and automated test coverage:

| Threat / Risk | Control & Implementation | Proving Test (File & Test Name) | Status |
| --- | --- | --- | --- |
| Cross-tenant data access / IDOR | PostgreSQL forced RLS (`app.org_id`), composite FKs, `requireOrgMembership` returning `404` (`apps/api/src/db/tenant.ts`, `auth.middleware.ts`, `database/migrations/*`) | `auth.integration.test.ts` (`g) enforces tenant isolation`, `h) tenant isolation and RBAC endpoint matrix`), `route-policy.unit.test.ts` | Tested |
| Privilege escalation / missing RBAC | Central `ROUTE_POLICY` + `requirePermission` middleware (`apps/api/src/http/route-policy.ts`, `auth.middleware.ts`) | `route-policy.unit.test.ts` (all 59 routes + middleware stacks), `auth.integration.test.ts` (`h)`) | Tested |
| CSRF / cross-origin state mutation | `Origin`/`Referer` check + `X-CSRF-Token` `timingSafeEqual` (`auth.middleware.ts`) | `auth.integration.test.ts` (`f)`), `security-hardening.integration.test.ts` (every mutating route in `ROUTE_POLICY`, CORS preflight) | Tested |
| Credential brute force / timing leak | Argon2id (`$argon2id$`), dummy hash verify, 5-failure lockout (`auth.router.ts`, `password.service.ts`) | `auth.integration.test.ts` (`b)`, `c)`), `security-hardening.integration.test.ts` | Tested |
| Session hijacking / fixation | `HttpOnly`, `SameSite=Lax`, `Secure` (prod), SHA-256 token hash, revoke-on-login & logout (`session.service.ts`, `auth.router.ts`) | `auth.integration.test.ts` (`a)`, `d)`, `e)`), `security-hardening.integration.test.ts` (prod cookie flags) | Tested |
| Sensitive response caching / clickjacking | `helmet()` (`nosniff`, `Referrer-Policy`, `X-Frame-Options`), `x-powered-by` disabled, `Cache-Control: no-store` on `/auth`, `/me`, exports download, AI messages | `security-hardening.integration.test.ts` (`sets security headers...`), `tests/e2e/csp.spec.ts` (Phase 8 CSP) | Tested |
| Error / stack / SQL / key leakage | Central `errorHandler` returning RFC 9457 `application/problem+json` (`apps/api/src/http/errors.ts`), `413` for >100 KB JSON | `security-hardening.integration.test.ts` (`sanitizes error responses...`), `env.test.ts` | Tested |
| Secrets in logs or repository | Pino redaction (`cookie`, `authorization`, `body`, `set-cookie`, `password`, `token`, `csrfToken`), `scripts/scan-secrets.ts` | `auth.integration.test.ts` (`j)`), `security-hardening.integration.test.ts`, `npm run security:scan-secrets` | Tested |
| Malicious CSV upload / path traversal | `busboy` streaming, `MAX_UPLOAD_BYTES`, `MAX_UPLOAD_LINES_HARD`, NUL/magic sniffing (`415`), `0600` UUID keys (`file-store.ts`, `imports.router.ts`) | `upload-validation.unit.test.ts`, `imports.integration.test.ts` | Tested |
| CSV formula injection in exports | Single-quote prefix on `=`, `+`, `-`, `@`, TAB, CR; numeric exemption only for `/^-?\d+(\.\d+)?$/` (`csv-writer.ts`) | `csv-writer.unit.test.ts`, `phase5.integration.test.ts` | Tested |
| Four-eyes bypass on exception decisions | Service check (`403 four_eyes_violation`) + DB trigger `trg_decisions_four_eyes` + `uq_decisions_proposal_decided_once` (`014_exception_workflow.sql`) | `exception-workflow.integration.test.ts` | Tested |
| AI prompt injection / data exfiltration | Scoped HMAC bearer token (`ai:read`), DB re-validation per call, untrusted-data notice, citation resolver, `services/ai-service` DB isolation | `ai-tools.integration.test.ts`, `ai-chat.integration.test.ts`, `test_evalkit.py` | Tested |
| Cross-tenant cleanup privilege abuse | Owner-owned `SECURITY DEFINER` functions `cleanup_idempotency_keys` & `list_expired_exports` (`018_cleanup.sql`, `SET search_path = pg_catalog, public`, no dynamic SQL) | `cleanup.integration.test.ts` (function enumeration + SQLi arg rejection + boundary cleanup) | Tested |

---

## 2. Rate Limiters Review

All HTTP rate limiters using `express-rate-limit` currently use the default **in-memory per-process store** (`MemoryStore`). This is safe for a single API process in Phases 1–7, and **must be replaced with a shared store (e.g. PostgreSQL or Redis) before horizontal scaling across multiple API replicas in Phase 8**.

| Route Group | Key | Window | Max | Env Variable | Store |
| --- | --- | --- | --- | --- | --- |
| `POST /api/v1/auth/login` | Client IP | 15 min | 10 (default) | `RATE_LIMIT_LOGIN_MAX` | In-memory (per process) |
| `/api/v1/*` (general API) | Client IP | 1 min | 300 (default) | `RATE_LIMIT_GENERAL_MAX` | In-memory (per process) |
| `POST /api/v1/orgs/:orgId/imports` | `userId:IP` | 1 hour | 20 | — | In-memory (per process) |
| `POST /api/v1/orgs/:orgId/imports/:id/mapping/check` | `userId` | 1 min | 60 | — | In-memory (per process) |
| `POST /api/v1/orgs/:orgId/exports` | `userId` | 1 hour | 20 | — | In-memory (per process) |
| `/api/v1/orgs/:orgId/ai-tools/*` | Token `jti`/signature | 1 min | 30 | — | In-memory (per process) |
| `POST /api/v1/orgs/:orgId/exceptions/:id/ai/messages` | `userId` (DB query) | 1 min | 6 (default) | `AI_RATE_LIMIT_PER_USER_PER_MINUTE` | PostgreSQL (`ai_messages`) |

---

## 3. Dependency Audit & Policy

- **CI Policy:** `.github/workflows/ci.yml` runs `npm audit --omit=dev --audit-level=high` and `pip-audit` as **non-blocking informational steps** (`continue-on-error: true`) so upstream advisories are surfaced on every run without blocking urgent security patches.
- **Node (`npm audit --omit=dev`) findings as of 2026-12-30:** **2 total** (`0 critical`, `1 high`, `1 moderate`, `0 low`):
  - `zod` (**high**): *"Zod can exhaust memory while validating oversized constrained collections"*. **Reachability:** Mitigated by `express.json({ limit: '100kb' })` on all JSON routes and bounded `MAX_UPLOAD_BYTES` / `PREVIEW_MAX_BYTES` on file parsing. **Action:** Upgrade `zod` when a compatible 3.x patch/minor fix is released (avoid unverified major upgrades).
  - `csv-parse` (**moderate**): *"node-csv: Prototype replacement still reachable via columns path"*. **Reachability:** Low/not reachable — Reconly passes `columns: false` and reads raw positional cell arrays without object-key `columns` mapping. **Action:** Monitor for upstream patch.
- **Python (`services/ai-service`) `pip-audit`:** `pip-audit` is not pre-installed in the local offline `.venv`; CI installs and runs `pip-audit` in `.github/workflows/ci.yml`.

