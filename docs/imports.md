# CSV Imports (Upload & Preview Phases)

## Lifecycle

```text
uploaded ──(imports.preview job)──▶ previewed ──▶ mapped ──▶ validated ──▶ committed
   │                                    │
   └──────────(structural/missing)──────┴──▶ failed / cancelled
```

## Upload Contract

- **Endpoint:** `POST /api/v1/orgs/:orgId/imports`
- **Auth & RBAC:** Session cookie (`reconly_sid`), `Origin` + `X-CSRF-Token`, org membership, and `imports.upload_commit` permission (`admin`, `analyst`).
- **Rate limit:** 20 requests per hour per `(userId, IP)`.
- **Content-Type:** `multipart/form-data`
  - `sourceId` (text field, UUID of a `data_sources` row in `:orgId`) — **must precede** `file`.
  - `file` (single CSV/TXT file part; accepted declared types: `text/csv`, `application/csv`, `application/vnd.ms-excel`, `text/plain`).
- **Optional Header:** `Idempotency-Key` (1–255 printable ASCII characters). Request hash is `sha256("<sourceId>:<file_sha256>")`.
- **Response:** `201 Created` `{ batch, duplicate: false, jobId }` (enqueues `imports.preview` atomically in the same transaction) or `200 OK` `{ batch, duplicate: true, jobId: null }` with `Idempotent-Replayed: true`.

### Upload Limits & Validation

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

## Preview Contract

- **Get preview:** `GET /api/v1/orgs/:orgId/imports/:id/preview` (`data.view`) → `200 OK` `{ status, preview }` (`preview` is `null` until `previewed`; `404` for unknown or cross-org IDs).
- **Re-trigger preview:** `POST /api/v1/orgs/:orgId/imports/:id/preview` (`imports.upload_commit`, supports `Idempotency-Key`) → `202 Accepted` `{ jobId }` for batches in `uploaded`, `previewed`, or `failed`; `409 import_state_invalid` for later states (`mapped`, `validated`, `committed`, `cancelled`).
- **Limits:** Reads at most `PREVIEW_MAX_BYTES` (`1048576` / 1 MiB), up to 50 data rows, 200 columns max (`too_many_columns`), 200 chars per cell (`cell_truncated`), and caps serialized preview JSON at 512 KiB (`preview_truncated`).
- **Encoding policy:** Strict UTF-8 (with or without BOM); falls back to Windows-1252 (`assumed: true`, warning `encoding_assumed`). UTF-16 and UTF-32 are unsupported because uploads reject NUL bytes with `415`.
- **Header fingerprint:** Each header is normalized (`strip leading U+FEFF` → `NFKC` → `trim` → collapse whitespace → `lowercase`), joined with `U+001F`, and hashed with SHA-256 hex (order-sensitive).

### Preview JSON Shape

| Field | Type | Description |
| --- | --- | --- |
| `encoding` | `{ name, hasBom, assumed }` | `"utf-8"` or `"windows-1252"` |
| `delimiter` | `{ name, confidence }` | `"comma" \| "semicolon" \| "tab" \| "pipe"`, `"high" \| "medium" \| "low"` |
| `lineEnding` | `string` | `"lf" \| "crlf" \| "cr" \| "mixed"` |
| `headerFingerprint` | `string` | 64-char lowercase SHA-256 hex |
| `columns` | `array` | `{ index, name, normalizedName, detectedType, numberFormat?, dateFormatCandidates?, nonEmptyCount, emptyCount, formulaLikeCount }` |
| `rows` | `string[][]` | Up to 50 data records |
| `previewRowCount` | `number` | Number of rows in `rows` |
| `moreRowsAvailable` | `boolean` | `true` when the file has more records beyond the 50-row preview |
| `truncated` | `boolean` | `true` only when the 512 KiB JSON size cap forced preview rows to be dropped |
| `warnings` | `array` | `{ code, message, record? }` |

### Warning & Failure Codes

- **Warning codes:** `encoding_assumed`, `delimiter_low_confidence`, `single_column`, `duplicate_header`, `empty_header`, `ragged_row`, `formula_like_cells`, `no_data_rows`, `preview_truncated`, `cell_truncated`, `mixed_line_endings`.
- **Batch failure codes (non-retryable):** `storage_file_missing`, `empty_or_no_header`, `too_many_columns`, `csv_parse_error`, `batch_not_found`.

## Mapping Contract

- **List source profiles:** `GET /api/v1/orgs/:orgId/sources/:sourceId/mapping-profiles` (`data.view`) returns the latest version and count per `headerFingerprint`. `GET .../mapping-profiles/:fingerprint` returns all versions.
- **Get batch mapping & dry-run check:** `GET /api/v1/orgs/:orgId/imports/:id/mapping` (`data.view`, requires batch status `>= previewed`) returns `{ status, fieldCatalogue, current: { origin, profile, profileVersion, needsConfirmation, fieldConfidence, notes }, check }`. Precedence: batch snapshot (`batch`) → latest saved profile (`saved`) → suggestion engine (`suggested`).
- **Apply & optionally save mapping:** `PUT /api/v1/orgs/:orgId/imports/:id/mapping` (`mappings.edit`, requires `If-Match: <batchVersion>`, supports `Idempotency-Key`) validates `{ profile, saveAsProfile }` against the batch preview, optionally inserts a new immutable version in `mapping_profiles` (or reuses an existing row with identical canonical `config_hash`), stores `mapping_snapshot` on `import_batches`, moves status to `mapped`, and returns `200 OK` `{ batch, profileId, profileVersion, check }`. Errors: `428 precondition_required`, `409 version_conflict` / `import_state_invalid`, `422 validation_failed` (`mapping_column_not_found`, `date_format_not_in_candidates`, `source_kind_mismatch`), `404 not_found`.
- **Amount modes:** `single`, `debit_credit` (bank), `gross_fee_tax_net` (gateway). `unit` is `major_decimal` or `minor_integer`; `grouping` is `none`, `western`, `indian`, or `auto`. Only `.` decimal separator is supported in v1.
- **Direction & date rules:** Gateway direction derives from `kind` (`payment`/`settlement` → `credit`, `refund`/`chargeback` → `debit`). Bank direction derives from `debit_credit`. Dates use integer calendar checks and IANA timezone resolution via `Intl.DateTimeFormat` (DST gap → `nonexistent_local_time`; DST overlap → earlier instant with `ambiguous_local_time` warning).
- **Issue codes:** `missing_required_field`, `invalid_amount`, `amount_precision_loss`, `amount_not_positive`, `amount_out_of_range`, `invalid_currency`, `invalid_date`, `nonexistent_local_time`, `ambiguous_local_time`, `unknown_kind`, `invalid_direction`, `debit_and_credit_both`, `debit_and_credit_neither`, `ragged_row`, `net_mismatch`.

## Validation Contract

- **Trigger validation:** `POST /api/v1/orgs/:orgId/imports/:id/validate` (`imports.upload_commit`, supports `Idempotency-Key`) requires status `mapped` or `validated` (`409 import_state_invalid` otherwise) and returns `202 Accepted` `{ jobId }`.
- **Get validation report:** `GET /api/v1/orgs/:orgId/imports/:id/validation` (`data.view`) returns `200 OK` `{ status, report }` (`report` is `null` until validated; `404` for unknown or cross-org IDs). The report is also included on `GET /imports/:id` (`validationReport`).
- **Remapping reset:** Calling `PUT /imports/:id/mapping` on a `validated` batch resets status to `mapped`, clears `validation_report` and validation counts, and writes an `import.validation_reset` audit event.
- **Limits & rules:** `imports.validate` streams the whole file via `csv-parse` using `detected_encoding`, `detected_delimiter`, and `mapping_snapshot`. Byte-identical duplicate records within the file are counted as `duplicate_row` warnings (not rejected). Exceeding `MAX_IMPORT_ROWS` (default `200000`) fails the batch with `too_many_rows`. Rejected rows do not fail the batch.
- **Report shape (`validationReport`):** `{ totalRecords, validRecords, rejectedRecords, warningRecords, duplicateRecords, issueCounts: [{ code, severity, count }], samples: [{ recordNumber, issues: [{ code, field? }], cells }], samplesTruncated, allRecordsRejected }`. Samples are capped at 10 per issue code and 100 overall, with cells truncated to 100 characters.

## Commit Contract

- **Trigger commit:** `POST /api/v1/orgs/:orgId/imports/:id/commit` (`imports.upload_commit`, requires `If-Match: <batchVersion>`, supports `Idempotency-Key`) requires batch status `validated` (`409 import_state_invalid` otherwise) and returns `202 Accepted` `{ jobId }`.
- **Single-transaction commit (`imports.commit`):** Streams the stored CSV in 1,000-row chunks using `UNNEST` multi-row inserts inside one `withTenant` transaction:
  - Skips rejected rows (`skippedRejectedCount`) and in-file byte-identical duplicates (`skippedInFileDuplicates`).
  - Inserts `raw_records` (`ON CONFLICT (org_id, source_id, row_hash) DO NOTHING RETURNING id, row_hash`) and inserts normalized `transactions` **only** for newly inserted `raw_records`. Rows whose `row_hash` already existed for the same source are counted as `skippedExistingCount`.
  - Updates `import_batches` to `committed` with counts and `committed_at`, and writes `import.committed` to `audit_events` in the same transaction. Any failure rolls back the entire transaction and leaves the batch `validated`.
  - Re-running on a `committed` batch is a no-op with no duplicate rows or audit events.

## Deduplication & Storage Layout

- Files stream to `STORAGE_DIR/tmp/<uuid>.tmp` and are promoted (`0600`) to `STORAGE_DIR/imports/<orgId>/<uuid>`.
- `import_batches` enforces `UNIQUE (org_id, source_id, file_sha256)`. Re-uploading the same bytes to the same source returns `200` with `{ batch, duplicate: true, jobId: null }` and `Idempotent-Replayed: true`, and deletes the redundant file.
- `storage_key` is internal only and never returned by API responses.

## Queue Payload Rule

Because `pgboss` schema tables are not covered by PostgreSQL RLS, any background job enqueued for import processing carries identifiers only (`orgId`, `userId`, `batchId`), never file contents or financial rows.

## Repeatable Demo Data Loader (`npm run demo:load`)

- **Script:** `scripts/dev-load-demo-data.ts` (refuses to run when `NODE_ENV=production`).
- **Dataset:** Generates deterministic synthetic data (`seed 2026`, `volume 300`, `gateway-format a`, `as-of 2026-03-31`) into `samples/generated/dev-demo/` so it never collides with earlier dev uploads, then uploads `gateway-transactions.csv` to `"Demo Gateway"` and `bank-statement.csv` to `"Demo Bank"` as `analyst@acme.test`, applies the confirmed fixture profiles (`tests/fixtures/mapping-profiles/gateway-a.json` and `bank.json`), validates, and commits.
- **Prerequisites:** PostgreSQL running (`docker compose up -d`), migrations & seed applied (`npm run db:migrate && npm run db:seed`), and both API (`npm run dev:api`) and worker (`npm run dev:worker`) running.
- **Idempotency:** Safe to re-run; duplicate uploads resume from the batch's current status and already-committed batches are reported as done.

## Intentionally Deferred (Later Phase 2 Steps)

- Authenticated file download endpoint
