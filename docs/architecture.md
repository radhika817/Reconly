# Reconly Architecture

## Request and Job Flow

1. **Authenticated API request:** The client sends a request with the `reconly_sid` session cookie (and `X-CSRF-Token` + matching `Origin` on mutating routes). Middleware validates the session, resolves organization membership and RBAC role, and opens a `withTenant` transaction (`SET LOCAL app.org_id`).
2. **Idempotent transactional enqueue:** For `POST` routes using `idempotent(routeTemplate)`, the middleware hashes the canonicalized JSON body and checks `idempotency_keys` inside the same `withTenant` transaction. On a new key, the handler inserts a `jobs` row (`status = 'queued'`), enqueues the work into `pgboss` using the **same** transaction client, records `job.enqueued` in `audit_events`, and stores the `2xx`/`4xx` response in `idempotency_keys` on commit.
3. **Worker execution and tenant re-entry:** The separate worker process (`apps/api/src/worker.ts`) connects as `reconly_app`, verifies `pgboss` migrations exist, and polls `pgboss` for queued work. For each job, it re-enters `withTenant` using the payload's `orgId` and `userId`, marks `jobs.status = 'running'`, runs the idempotent handler with rate-limited progress updates, and records `succeeded` (with `result`) or `failed` (with sanitized `error_code` and `error_summary` — never stack traces).
4. **Status polling:** The client polls `GET /api/v1/orgs/:orgId/jobs/:jobId` (permission-checked with `data.view` and RLS-scoped by `app.org_id`) to observe `queued`, `running`, `succeeded`, or `failed` state.

```mermaid
sequenceDiagram
  participant Client
  participant API
  participant DB as PostgreSQL (RLS + pgboss)
  participant Worker

  Client->>API: POST /orgs/:orgId/... (Idempotency-Key)
  API->>DB: BEGIN + SET LOCAL app.org_id
  API->>DB: Check idempotency_keys
  API->>DB: INSERT jobs (queued) + pgboss.send + audit_events
  API->>DB: INSERT idempotency_keys + COMMIT
  API-->>Client: 202 Accepted (jobId)

  Worker->>DB: Claim job from pgboss
  Worker->>DB: BEGIN + SET LOCAL app.org_id + UPDATE jobs (running)
  Worker->>DB: Rate-limited progress updates
  Worker->>DB: UPDATE jobs (succeeded/failed) + COMMIT

  Client->>API: GET /orgs/:orgId/jobs/:jobId
  API->>DB: SELECT jobs (RLS app.org_id)
  API-->>Client: 200 OK (status, progress, result/error)
```

## Upload & Preview Flow

`POST /api/v1/orgs/:orgId/imports` verifies the session, CSRF token, `imports.upload_commit` permission, and `sourceId` ownership before writing any file bytes. It streams the multipart CSV to `STORAGE_DIR/tmp` while computing SHA-256, byte size, line count, and 4 KiB header sniffing, promotes the file to a random UUID key (`0600`), and inserts into `import_batches` inside a `withTenant` transaction with `ON CONFLICT (org_id, source_id, file_sha256) DO NOTHING`. For new batches, the same transaction enqueues an `imports.preview` job (`{ orgId, userId, batchId }`). The worker reads up to `PREVIEW_MAX_BYTES`, detects encoding/delimiter/types, and updates the batch to `previewed`. Duplicates return `200` with `Idempotent-Replayed: true` (`jobId: null`) and delete the redundant file.

```mermaid
sequenceDiagram
  participant Client
  participant API
  participant Store as LocalFileStore (0600)
  participant DB as PostgreSQL (RLS + pgboss)
  participant Worker

  Client->>API: POST /orgs/:orgId/imports (sourceId + file)
  API->>DB: Verify sourceId in orgId
  API->>Store: Stream to tmp + SHA-256 + 4 KiB sniff
  API->>Store: Promote to imports/orgId/uuid
  API->>DB: BEGIN + INSERT import_batches ON CONFLICT DO NOTHING
  alt New batch
    API->>DB: INSERT audit_events + enqueue imports.preview + COMMIT
    API-->>Client: 201 Created (duplicate: false, jobId)
    Worker->>DB: Claim imports.preview + SET LOCAL app.org_id
    Worker->>Store: Read up to PREVIEW_MAX_BYTES
    Worker->>DB: UPDATE import_batches (previewed) + audit_events + COMMIT
    Client->>API: GET /orgs/:orgId/imports/:id/mapping
    API-->>Client: Suggested / saved profile + dry-run check
    Client->>API: PUT /orgs/:orgId/imports/:id/mapping (If-Match)
    API->>DB: Save mapping_profiles (if new) + UPDATE import_batches (mapped)
    API-->>Client: 200 OK (batch + mappingCheck)
    Client->>API: POST /orgs/:orgId/imports/:id/validate
    API->>DB: Enqueue imports.validate + COMMIT
    API-->>Client: 202 Accepted (jobId)
    Worker->>DB: Claim imports.validate + SET LOCAL app.org_id
    Worker->>Store: Stream full CSV through normalizeRow
    Worker->>DB: UPDATE import_batches (validated) + audit_events + COMMIT
    Client->>API: POST /orgs/:orgId/imports/:id/commit (If-Match)
    API->>DB: Enqueue imports.commit + COMMIT
    API-->>Client: 202 Accepted (jobId)
    Worker->>DB: BEGIN + stream chunks -> raw_records + transactions
    Worker->>DB: UPDATE import_batches (committed) + audit_events + COMMIT
  else Duplicate checksum
    API->>Store: Delete redundant file
    API-->>Client: 200 OK (duplicate: true, jobId: null, Idempotent-Replayed: true)
  end
```

## Reconciliation Run Flow (Phase 3)

```mermaid
sequenceDiagram
  participant Client
  participant API
  participant DB as PostgreSQL (RLS + pgboss)
  participant Worker
  participant Engine as "@reconly/engine"

  Client->>API: POST /orgs/:orgId/recon-runs (asOf, scope, ruleSetId?)
  API->>DB: Resolve rule set + validate sources + compute input_fingerprint
  alt Matching succeeded run exists
    API-->>Client: 200 OK (reused: true, jobId: null)
  else New run
    API->>DB: INSERT recon_runs (queued) + enqueue recon.run + audit_events + COMMIT
    API-->>Client: 202 Accepted (reused: false, jobId)
    Worker->>DB: Claim recon.run + SET LOCAL app.org_id + mark running
    Worker->>DB: REPEATABLE READ cursor (10k chunks) -> transactions + input_fingerprint
    Worker->>Engine: Partition by currency -> runEngine(txs, ruleSet, asOf)
    Worker->>DB: BEGIN -> UPDATE recon_runs (succeeded) + INSERT match_groups & members (1k chunks)
    Worker->>DB: syncExceptionsForRun (advisory lock) -> exceptions + exception_events + audit_events + COMMIT
  end
```

## Exception Workflow State Machine (Phase 4)

```mermaid
stateDiagram-v2
    [*] --> open: Reconciliation run creates exception
    open --> in_investigation: assign / start
    open --> resolution_proposed: propose (moves via in_investigation)
    in_investigation --> resolution_proposed: propose (resolve or exclude)
    resolution_proposed --> resolved: "basis_minor <= threshold (direct)"
    resolution_proposed --> pending_approval: "basis_minor > threshold"
    pending_approval --> resolved: "approve (different user, exceptions.decide)"
    pending_approval --> in_investigation: "reject with reason (different user)"
    resolved --> open: "reopen with reason (human resolutions only)"
    pending_approval --> resolved: "auto_resolved_by_match / superseded_by_run (clears pending_decision_id)"
```

## CSV Export Flow (Phase 5)

```mermaid
sequenceDiagram
    participant Client
    participant API
    participant DB as PostgreSQL (RLS)
    participant Worker
    participant Store as Private FileStore

    Client->>API: POST /exports (exports.create + CSRF + Idempotency-Key)
    API->>DB: BEGIN -> INSERT exports (queued) + enqueue exports.generate + audit_events -> COMMIT
    API-->>Client: 202 Accepted ({ export, jobId })
    Worker->>DB: Claim exports.generate + SET LOCAL app.org_id + mark running
    Worker->>DB: REPEATABLE READ cursor (FETCH 5000)
    Worker->>Store: Stream RFC 4180 escaped CSV + SHA-256 to tmp/
    Worker->>Store: Promote tmp file to exports/<orgId>/<exportId> (0600)
    Worker->>DB: BEGIN -> UPDATE exports (succeeded, expires_at) + audit_events -> COMMIT
    Client->>API: GET /exports/:id/download (creator or admin, not expired)
    API->>DB: Verify access & expiry + audit_events (export.downloaded)
    API->>Store: getStream(storage_key)
    API-->>Client: 200 text/csv (Content-Disposition: attachment, nosniff, no-store)
```

## AI Investigation Tool Flow (Phase 6)

```mermaid
sequenceDiagram
    participant Browser
    participant API
    participant AISvc as AI Service (services/ai-service)
    participant LLM as LlmProvider (OpenAICompatible / Demo / Fake / Optional Anthropic)
    participant DB as PostgreSQL (RLS)

    Browser->>API: POST /exceptions/:id/ai/messages (Accept: text/event-stream, Idempotency-Key)
    API->>DB: Recover stale pending + check user rate, pending & org daily token budgets
    API->>DB: BEGIN -> INSERT ai_sessions + ai_messages (user + pending assistant) + audit_events -> COMMIT
    API-->>Browser: SSE event: started { messageId } (plus working every 2s)
    API->>AISvc: POST /v1/investigate (exception_id, org_id, message_id, scoped token, question)
    loop Up to AI_MAX_TOOL_CALLS (8) within AI_TURN_TIMEOUT_SECONDS (30s)
        AISvc->>LLM: complete(messages, tools, system_v1, max_tokens)
        LLM-->>AISvc: tool_calls
        AISvc->>API: GET /orgs/:orgId/ai-tools/... (Authorization: Bearer <token>)
        API->>DB: withTenant -> re-check membership (ai.use), pending message, budget
        API->>DB: Read-only query (<= 50 rows) + INSERT ai_tool_calls (counts only)
        API-->>AISvc: 200 { toolCallId, tool, data, truncated, notice }
        AISvc->>AISvc: Strip control chars, cap AI_MAX_TOOL_RESULT_CHARS, wrap <tool_result>
    end
    AISvc->>AISvc: Validate JSON + resolve citations (1 repair retry, else insufficient_evidence)
    AISvc-->>API: 200 InvestigateResponse (answer, resolved_citations, tool_calls, usage)
    API->>DB: Verify every cited tool_call_id in ai_tool_calls (status ok) -> UPDATE ai_messages
    API-->>Browser: SSE event: answer { assistantMessage } (or error 503 ai_unavailable)
```



