# ADR 0015: AI Chat Endpoint, SSE Progress Streaming, Budgets, and Graceful Absence

- **Status:** Accepted
- **Date:** 2026-12-29
- **Context:** Phase 6, step 6c connects the Reconly API (`POST /exceptions/:id/ai/messages`, `GET /exceptions/:id/ai/messages`) and the Exception Workspace UI to the isolated Python AI service.

## Decisions

1. **SSE progress streaming (deliberate deviation from design text):**
   - The system design mentions streaming model tokens over SSE. Instead, `services/ai-service` returns one complete, schema-validated and citation-checked `InvestigateResponse`, and the API streams SSE events (`started` -> `working` every 2s with elapsed seconds -> `answer` or `error`) before closing. Raw model tokens are never streamed because unvalidated text must never reach the analyst.

2. **Defense-in-depth validation in the API:**
   - After `services/ai-service` replies, the API validates the response against the shared Zod schema (`aiInvestigateResponseSchema`) and verifies against PostgreSQL that every cited `tool_call_id` exists in `ai_tool_calls` for **that** `message_id` with `status = 'ok'`.
   - Any response failing this check is stored as `status = 'failed'` (`failure_code = 'ai_response_invalid'`) and presented as `insufficient_evidence`, never as unverified text.

3. **Per-user conversation history (open decision):**
   - `GET /exceptions/:id/ai/messages` returns only the calling user's own `ai_sessions` and `ai_messages` for that exception. Admins do not read other users' AI conversations in v1.

4. **Budgets & pending limits:**
   - `AI_RATE_LIMIT_PER_USER_PER_MINUTE` (default `6`) -> `429 ai_rate_limited`.
   - `AI_DAILY_TOKEN_BUDGET_PER_ORG` (default `200000`, sum of `input_tokens + output_tokens` for messages created since `00:00:00 UTC` today) -> `429 ai_budget_exceeded`.
   - `AI_MAX_PENDING_PER_USER` (default `1`) -> `429 ai_rate_limited`. Stale `pending` messages older than `AI_SERVICE_TIMEOUT_SECONDS + 30s` are automatically transitioned to `failed` (`failure_code = 'stale_timeout'`) when the user next asks.

5. **Graceful absence:**
   - If `AI_SERVICE_URL` is unset, unreachable, times out (`AI_SERVICE_TIMEOUT_SECONDS`, default `45`), or returns an error, the API marks the pending assistant message `failed` (`ai_unavailable` or `ai_service_timeout`) and returns `503 ai_unavailable` (or an SSE `error` event). Every non-AI feature keeps working.

6. **Separate human note action:**
   - The assistant's `draft_note` is rendered as plain text with "Copy" and (for `exceptions.work` roles) "Use as note", which opens the existing Add note dialog prefilled and editable. Reviewers (`ai.use` without `exceptions.work`) can use the assistant without a note button.

