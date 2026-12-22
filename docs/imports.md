# CSV Imports (Upload Phase)

## Upload Contract

- **Endpoint:** `POST /api/v1/orgs/:orgId/imports`
- **Auth & RBAC:** Session cookie (`reconly_sid`), `Origin` + `X-CSRF-Token`, org membership, and `imports.upload_commit` permission (`admin`, `analyst`).
- **Rate limit:** 20 requests per hour per `(userId, IP)`.
- **Content-Type:** `multipart/form-data`
  - `sourceId` (text field, UUID of a `data_sources` row in `:orgId`) — **must precede** `file`.
  - `file` (single CSV/TXT file part; accepted declared types: `text/csv`, `application/csv`, `application/vnd.ms-excel`, `text/plain`).
- **Optional Header:** `Idempotency-Key` (1–255 printable ASCII characters). Request hash is `sha256("<sourceId>:<file_sha256>")`.

### Limits & Validation

| Check | Default | Status | Error Code |
| --- | --- | ---: | --- |
| `sourceId` missing, non-UUID, or after `file` | — | `422` | `validation_failed` |
| `sourceId` not in `:orgId` | — | `404` | `not_found` |
| Empty file (`0` bytes) | — | `422` | `empty_file` |
| Byte size limit (`MAX_UPLOAD_BYTES`) | `52428800` (50 MiB) | `413` | `payload_too_large` |
| Hard line bound (`MAX_UPLOAD_LINES_HARD`, `\n` count) | `400000` | `422` | `too_many_lines` |
| Unsupported MIME/ext, NUL bytes, or binary magic bytes (PDF/ZIP/PNG/JPEG/GZIP) | First 4 KiB | `415` | `unsupported_file_type` |
| `Idempotency-Key` reused with different `(sourceId, file_sha256)` | — | `422` | `idempotency_key_reuse` |

Note: `MAX_UPLOAD_LINES_HARD` is an early streaming abuse bound; exact 200k-row CSV validation is enforced in the parse/validate step in a later phase.

## Deduplication & Storage Layout

- Files stream to `STORAGE_DIR/tmp/<uuid>.tmp` and are promoted (`0600`) to `STORAGE_DIR/imports/<orgId>/<uuid>`.
- `import_batches` enforces `UNIQUE (org_id, source_id, file_sha256)`. Re-uploading the same bytes to the same source returns `200` with `{ batch, duplicate: true }` and `Idempotent-Replayed: true`, and deletes the redundant file.
- `storage_key` is internal only and never returned by API responses.

## Queue Payload Rule

Because `pgboss` schema tables are not covered by PostgreSQL RLS, any background job enqueued for import processing must carry identifiers only (`orgId`, `userId`, `batchId`), never file contents or financial rows.

## Intentionally Deferred (Later Phase 2 Steps)

- CSV parsing and preview (`previewed`)
- Column mapping editor (`mapped`)
- Row-level validation (`validated`)
- Idempotent transaction commit (`committed`)
- Authenticated file download endpoint

