# Reconly API Reference

This document is generated from [`apps/api/src/http/route-policy.ts`](../apps/api/src/http/route-policy.ts) via `npm run docs:generate` and verified by `npm run docs:check`.

- **Total classified routes:** 59
- **Error format:** RFC 9457 `application/problem+json` (`{ type, title, status, detail, code, request_id, errors? }`)
- **Tenant isolation rule:** Non-members and invalid `:orgId` parameters receive `404 not_found` (never `403`).

## Endpoints by Area

### Auth & Health

| Method | Path | Category | Required Permission | Headers / Preconditions |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/health` | `public` | — | — |
| `POST` | `/api/v1/auth/login` | `public` | — | — |
| `POST` | `/api/v1/auth/logout` | `session_only` | — | CSRF |
| `GET` | `/api/v1/me` | `session_only` | — | — |

### Organizations

| Method | Path | Category | Required Permission | Headers / Preconditions |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/orgs/:orgId` | `org_scoped` | `data.view` | — |

### Audit Log

| Method | Path | Category | Required Permission | Headers / Preconditions |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/orgs/:orgId/audit-events` | `org_scoped` | `audit.view` | — |

### Background Jobs

| Method | Path | Category | Required Permission | Headers / Preconditions |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/orgs/:orgId/jobs` | `org_scoped` | `data.view` | — |
| `GET` | `/api/v1/orgs/:orgId/jobs/:jobId` | `org_scoped` | `data.view` | — |

### Data Sources & Mapping Profiles

| Method | Path | Category | Required Permission | Headers / Preconditions |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/orgs/:orgId/sources` | `org_scoped` | `data.view` | — |
| `POST` | `/api/v1/orgs/:orgId/sources` | `org_scoped` | `mappings.edit` | CSRF |
| `GET` | `/api/v1/orgs/:orgId/sources/:sourceId/mapping-profiles` | `org_scoped` | `data.view` | — |
| `GET` | `/api/v1/orgs/:orgId/sources/:sourceId/mapping-profiles/:profileId` | `org_scoped` | `data.view` | — |

### CSV Imports

| Method | Path | Category | Required Permission | Headers / Preconditions |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/orgs/:orgId/imports` | `org_scoped` | `data.view` | — |
| `POST` | `/api/v1/orgs/:orgId/imports` | `org_scoped` | `imports.upload_commit` | CSRF |
| `GET` | `/api/v1/orgs/:orgId/imports/:id` | `org_scoped` | `data.view` | — |
| `GET` | `/api/v1/orgs/:orgId/imports/:id/preview` | `org_scoped` | `data.view` | — |
| `POST` | `/api/v1/orgs/:orgId/imports/:id/preview` | `org_scoped` | `imports.upload_commit` | CSRF |
| `GET` | `/api/v1/orgs/:orgId/imports/:id/mapping` | `org_scoped` | `data.view` | — |
| `POST` | `/api/v1/orgs/:orgId/imports/:id/mapping/check` | `org_scoped` | `mappings.edit` | CSRF |
| `PUT` | `/api/v1/orgs/:orgId/imports/:id/mapping` | `org_scoped` | `mappings.edit` | CSRF, `If-Match` |
| `POST` | `/api/v1/orgs/:orgId/imports/:id/validate` | `org_scoped` | `imports.upload_commit` | CSRF, `Idempotency-Key` |
| `GET` | `/api/v1/orgs/:orgId/imports/:id/validation` | `org_scoped` | `data.view` | — |
| `POST` | `/api/v1/orgs/:orgId/imports/:id/commit` | `org_scoped` | `imports.upload_commit` | CSRF, `Idempotency-Key`, `If-Match` |

### Reconciliation Rule Sets

| Method | Path | Category | Required Permission | Headers / Preconditions |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/orgs/:orgId/rule-sets` | `org_scoped` | `data.view` | — |
| `GET` | `/api/v1/orgs/:orgId/rule-sets/active` | `org_scoped` | `data.view` | — |
| `GET` | `/api/v1/orgs/:orgId/rule-sets/:id` | `org_scoped` | `data.view` | — |
| `POST` | `/api/v1/orgs/:orgId/rule-sets` | `org_scoped` | `rules.manage` | CSRF |
| `POST` | `/api/v1/orgs/:orgId/rule-sets/:id/activate` | `org_scoped` | `rules.manage` | CSRF |

### Reconciliation Runs

| Method | Path | Category | Required Permission | Headers / Preconditions |
| --- | --- | --- | --- | --- |
| `POST` | `/api/v1/orgs/:orgId/recon-runs` | `org_scoped` | `recon.run` | CSRF, `Idempotency-Key` |
| `GET` | `/api/v1/orgs/:orgId/recon-runs` | `org_scoped` | `data.view` | — |
| `GET` | `/api/v1/orgs/:orgId/recon-runs/:id` | `org_scoped` | `data.view` | — |
| `GET` | `/api/v1/orgs/:orgId/recon-runs/:id/groups` | `org_scoped` | `data.view` | — |

### Exceptions & Workflow

| Method | Path | Category | Required Permission | Headers / Preconditions |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/orgs/:orgId/exceptions` | `org_scoped` | `data.view` | — |
| `GET` | `/api/v1/orgs/:orgId/exceptions/summary` | `org_scoped` | `data.view` | — |
| `GET` | `/api/v1/orgs/:orgId/assignees` | `org_scoped` | `data.view` | — |
| `GET` | `/api/v1/orgs/:orgId/exceptions/:id` | `org_scoped` | `data.view` | — |
| `POST` | `/api/v1/orgs/:orgId/exceptions/:id/assign` | `org_scoped` | `exceptions.work` | CSRF, `Idempotency-Key`, `If-Match` |
| `POST` | `/api/v1/orgs/:orgId/exceptions/:id/start` | `org_scoped` | `exceptions.work` | CSRF, `Idempotency-Key`, `If-Match` |
| `POST` | `/api/v1/orgs/:orgId/exceptions/:id/notes` | `org_scoped` | `exceptions.work` | CSRF, `Idempotency-Key`, `If-Match` |
| `POST` | `/api/v1/orgs/:orgId/exceptions/:id/propose` | `org_scoped` | `exceptions.work` | CSRF, `Idempotency-Key`, `If-Match` |
| `POST` | `/api/v1/orgs/:orgId/exceptions/:id/approve` | `org_scoped` | `exceptions.decide` | CSRF, `Idempotency-Key`, `If-Match` |
| `POST` | `/api/v1/orgs/:orgId/exceptions/:id/reject` | `org_scoped` | `exceptions.decide` | CSRF, `Idempotency-Key`, `If-Match` |
| `POST` | `/api/v1/orgs/:orgId/exceptions/:id/reopen` | `org_scoped` | `exceptions.work` | CSRF, `Idempotency-Key`, `If-Match` |

### AI Assistant Chat

| Method | Path | Category | Required Permission | Headers / Preconditions |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/orgs/:orgId/exceptions/:exceptionId/ai/messages` | `org_scoped` | `ai.use` | — |
| `POST` | `/api/v1/orgs/:orgId/exceptions/:exceptionId/ai/messages` | `org_scoped` | `ai.use` | CSRF |

### Dashboard

| Method | Path | Category | Required Permission | Headers / Preconditions |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/orgs/:orgId/dashboard/summary` | `org_scoped` | `data.view` | — |
| `GET` | `/api/v1/orgs/:orgId/dashboard/trends` | `org_scoped` | `data.view` | — |

### Transaction Explorer

| Method | Path | Category | Required Permission | Headers / Preconditions |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/orgs/:orgId/transactions` | `org_scoped` | `data.view` | — |
| `GET` | `/api/v1/orgs/:orgId/transactions/:id` | `org_scoped` | `data.view` | — |

### CSV Exports

| Method | Path | Category | Required Permission | Headers / Preconditions |
| --- | --- | --- | --- | --- |
| `POST` | `/api/v1/orgs/:orgId/exports` | `org_scoped` | `exports.create` | CSRF, `Idempotency-Key` |
| `GET` | `/api/v1/orgs/:orgId/exports` | `org_scoped` | `exports.create` | — |
| `GET` | `/api/v1/orgs/:orgId/exports/:id` | `org_scoped` | `exports.create` | — |
| `GET` | `/api/v1/orgs/:orgId/exports/:id/download` | `org_scoped` | `exports.create` | — |

### AI Tools (Internal Scoped Bearer)

| Method | Path | Category | Required Permission | Headers / Preconditions |
| --- | --- | --- | --- | --- |
| `GET` | `/api/v1/orgs/:orgId/ai-tools/exceptions/:exceptionId` | `ai_tool` | — | — |
| `GET` | `/api/v1/orgs/:orgId/ai-tools/exceptions/:exceptionId/transactions` | `ai_tool` | — | — |
| `GET` | `/api/v1/orgs/:orgId/ai-tools/exceptions/:exceptionId/rule-explanation` | `ai_tool` | — | — |
| `GET` | `/api/v1/orgs/:orgId/ai-tools/runs/:runId/summary` | `ai_tool` | — | — |
| `GET` | `/api/v1/orgs/:orgId/ai-tools/transactions/search` | `ai_tool` | — | — |
| `GET` | `/api/v1/orgs/:orgId/ai-tools/imports/:batchId/summary` | `ai_tool` | — | — |

## Standard Problem Codes

| HTTP | Code | Meaning |
| ---: | --- | --- |
| `400` | `invalid_json` | Malformed JSON request body |
| `401` | `unauthenticated` | Missing, expired, or invalid session/bearer token |
| `403` | `forbidden` / `csrf_failed` / `four_eyes_violation` | Missing permission, missing/invalid CSRF token, or same-user four-eyes violation |
| `404` | `not_found` | Resource or organization not found (or non-member) |
| `409` | `version_conflict` / `import_state_invalid` / `message_not_pending` | Stale `If-Match` version or invalid state transition |
| `410` | `export_expired` | Export download past `expires_at` |
| `413` | `payload_too_large` | JSON (>100 KiB) or upload (> `MAX_UPLOAD_BYTES`) exceeded |
| `415` | `unsupported_file_type` | Binary/NUL-byte upload rejected |
| `422` | `validation_failed` / `idempotency_key_reuse` | Schema validation or idempotency payload mismatch |
| `428` | `precondition_required` | Missing `If-Match` header on optimistic-locked endpoint |
| `429` | `too_many_attempts` / `tool_budget_exceeded` | Rate limit, lockout, or AI budget exceeded |
| `503` | `ai_unavailable` / `database_unavailable` | AI service or database unreachable |

