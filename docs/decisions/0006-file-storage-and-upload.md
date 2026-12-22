# ADR 0006: Private Streaming File Storage and Idempotent CSV Upload

- **Status:** Accepted
- **Date:** 2026-12-22

## Context

Phase 2 ingestion requires accepting gateway and bank CSV uploads up to 50 MB / 200k rows without buffering entire files in memory, storing raw files privately, and guaranteeing idempotent uploads per source.

## Decision

1. **Private `FileStore` abstraction (`LocalFileStore` for v1).**
   - `FileStore` defines `putStream`, `getStream`, `delete`, and `exists` (`apps/api/src/storage/file-store.ts`).
   - `LocalFileStore` writes under `STORAGE_DIR` (mode `0700` directories, `0600` files) using random UUID keys (`imports/<orgId>/<uuid>`). Original filenames are sanitized for display metadata only and never influence storage paths.
   - Files are never served statically and there is no download endpoint in this step. An S3-compatible implementation can be swapped in Phase 8 without changing callers.

2. **Streaming multipart upload (`busboy`) with incremental hashing and limits.**
   - Uploads stream directly to `STORAGE_DIR/tmp/<uuid>.tmp` while computing SHA-256, byte count, and newline count incrementally.
   - `sourceId` must precede the `file` part and be verified as belonging to the active organization before any file bytes are written to disk.
   - Exceeding `MAX_UPLOAD_BYTES` (`413 payload_too_large`), exceeding `MAX_UPLOAD_LINES_HARD` (`422 too_many_lines`), empty files (`422 empty_file`), invalid MIME/extension or binary signatures/NUL bytes in the first 4 KiB (`415 unsupported_file_type`), or client abort immediately destroy the stream and delete the temp file.

3. **Database-enforced checksum idempotency.**
   - `import_batches` enforces `UNIQUE (org_id, source_id, file_sha256)`. On conflict (`200 { batch, duplicate: true }` with `Idempotent-Replayed: true`), the newly promoted file is deleted and the existing batch keeps its original file.

4. **Queue payload rule.**
   - Because `pgboss` tables are not covered by PostgreSQL RLS, background job payloads must carry identifiers only (`orgId`, `userId`, `batchId`, etc.) — never file contents or financial rows.

## Consequences

- **Positive:**
  - Bounded memory usage during large uploads, safe concurrent duplicate handling, and strict tenant isolation.
- **Negative / Trade-offs:**
  - `LocalFileStore` assumes single-host disk storage until Phase 8 object storage is added.

