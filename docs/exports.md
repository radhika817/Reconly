# CSV Exports

CSV exports are generated asynchronously by the worker (`exports.generate`) and streamed from the private `FileStore` (`STORAGE_DIR/exports/<orgId>/<exportId>`).

## Contract

| Endpoint | Permission | Purpose |
| --- | --- | --- |
| `POST /api/v1/orgs/:orgId/exports` | `exports.create` (all roles) + CSRF | Request a new CSV export (`202 { export, jobId }`). Supports `Idempotency-Key`. Rate-limited to 20/hour per user. |
| `GET /api/v1/orgs/:orgId/exports` | `exports.create` | Cursor-paginated list of exports (own exports for non-admins, all org exports for admins). |
| `GET /api/v1/orgs/:orgId/exports/:id` | `exports.create` | Export status, progress, checksum, and `downloadUrl` (`404` if not creator/admin or wrong org). |
| `GET /api/v1/orgs/:orgId/exports/:id/download` | `exports.create` | Stream CSV with `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`. Returns `410 export_expired` after expiry. |

Storage keys and filesystem paths are never exposed in any API response.

## Export Kinds and Columns

### 1. `exceptions`
Filters: `status`, `outcome`, `severity`, `assigneeId`, `runId`.
Columns:
`exception_id`, `outcome`, `severity`, `status`, `resolution_kind`, `resolution_action`, `resolution_reason`, `assignee_email`, `currency`, `expected`, `observed`, `difference`, `basis`, `opened_as_of`, `opened_run_id`, `last_run_id`, `created_at`, `resolved_at`.

### 2. `transactions`
Filters: `sourceId`, `sourceKind`, `kind`, `direction`, `currency`, `reference`, `amountMinorFrom`, `amountMinorTo`, `valueDateFrom`, `valueDateTo`, `status`, `batchId`.
Columns:
`transaction_id`, `source_name`, `source_kind`, `kind`, `direction`, `external_id`, `reference`, `reference_alt`, `settlement_id`, `currency`, `amount`, `gross`, `fee`, `tax`, `net`, `occurred_at`, `value_date`, `status`, `flags`.

### 3. `run_results`
Params: `runId` (required). Flattens every match group and its members to one row per member.
Columns:
`run_id`, `group_index`, `group_id`, `outcome`, `rule_id`, `stage`, `confidence_class`, `currency`, `expected`, `observed`, `difference`, `member_role`, `transaction_id`, `source_name`, `kind`, `direction`, `reference`, `member_amount`, `value_date`.

## Formula-Injection Escaping & Formatting

- **Text columns:** Any text value whose first character is `=`, `+`, `-`, `@`, TAB (`\t`), or CR (`\r`) is prefixed with a single quote (`'`), e.g. `=HYPERLINK("...")` → `'=HYPERLINK("...")`, `-2+3` → `'-2+3`.
- **Numeric columns:** Exempt from prefixing **only** when the entire value matches `/^-?\d+(\.\d+)?$/` (so `-25.00` remains `-25.00`, while `-2+3` in a numeric column is still escaped to `'-2+3`).
- **Amounts:** Formatted with `formatMinorUnitsPlain` using `BigInt` arithmetic and the ISO 4217 currency exponent (`.` decimal separator, no grouping separators).
- **Framing:** RFC 4180 double-quoting when needed, UTF-8 without BOM, `\n` line endings.

## Limits & Expiry

- `EXPORT_MAX_ROWS` (default `1,000,000`): exceeding it fails the export with `export_too_large` and deletes any temporary file.
- `EXPORT_TTL_HOURS` (default `24`): completed exports expire after this window; download returns `410 export_expired`. Scheduled physical cleanup of expired files is deferred to Phase 7.

