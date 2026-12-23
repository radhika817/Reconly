# ADR 0007: CSV Parsing and Preview

- **Status:** Accepted
- **Date:** 2026-12-23
- **Deciders:** Reconly engineering

## Context

After a CSV file is uploaded to private storage and recorded in `import_batches` (`uploaded`), the system must inspect its encoding, delimiter, line endings, headers, and sample column types so the user can review and map columns in a later step (`uploaded → previewed`).

## Decisions

1. **Streaming bounded sample (`csv-parse` + `PREVIEW_MAX_BYTES`):**
   - `apps/api` uses `csv-parse` for quote-aware RFC 4180 CSV parsing.
   - The `imports.preview` worker reads at most `PREVIEW_MAX_BYTES` (default `1048576` / 1 MiB) from the beginning of the stored file via `FileStore.getStream()` and stops after the header plus 50 data records. Whole files are never loaded into memory during preview.
2. **Encoding policy and UTF-16/UTF-32 limitation:**
   - Sample bytes are decoded as strict UTF-8 (`TextDecoder('utf-8', { fatal: true })`, stripping a UTF-8 BOM if present).
   - If strict UTF-8 decoding fails, the sample falls back to Windows-1252 via `iconv-lite`, marked `assumed: true` with an `encoding_assumed` warning.
   - UTF-16 and UTF-32 are not supported: `POST /imports` rejects files containing NUL bytes (`0x00`) with `415 unsupported_file_type` before preview runs.
3. **Delimiter detection:**
   - Candidates are evaluated in fixed tie-break order: `comma`, `semicolon`, `tab`, `pipe`.
   - Each candidate is parsed quote-aware and scored by the fraction of sampled records matching the modal field count, requiring a modal field count of at least 2 (`high` ≥ 0.95, `medium` ≥ 0.80, otherwise `low`). Single-column files default to `comma` with `low` confidence and a `single_column` warning.
4. **String-only type detection (no floats or JS `Date`):**
   - Column type inference uses strict regular expressions and integer calendar/leap-year checks only. `parseFloat`, `Number()` on user decimals, `Date.parse`, and `new Date()` are forbidden in the preview module.
5. **Sensitive data containment:**
   - Preview JSON (containing up to 50 sample rows) is stored only on `import_batches.preview` (protected by PostgreSQL RLS) and returned only to callers with `data.view`.
   - Preview contents are never placed in `pgboss` job payloads, job results, `audit_events`, error summaries, or application logs. Parser errors are mapped to sanitized messages containing at most a code and record number.

## Consequences

- `imports.preview` is pre-created in `pgboss` by owner-run migration `007_import_preview.sql`.
- Both API and web UI share `normalizeHeaderName` and `computeHeaderFingerprint` from `@reconly/shared`.

