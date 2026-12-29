# ADR 0014: Python AI Investigation Service

- **Status:** Accepted
- **Date:** 2026-12-29
- **Context:** Phase 6, step 6b implements the isolated Python AI investigation service (`services/ai-service`) that calls the Phase 6a `/api/v1/orgs/:orgId/ai-tools/*` endpoints to investigate one exception at a time and return a schema-validated, citation-checked structured answer.

## Decisions

1. **Stack & Provider Abstraction:**
   - Python 3.11+, FastAPI, `httpx`, Pydantic v2, `pytest`, `ruff`, `mypy --strict`, with exact pinned dependencies in `services/ai-service/pyproject.toml`.
   - `LlmProvider` exposes one method `complete(messages, tools, system, max_tokens)` returning a normalized response (`text`, `tool_calls`, `usage`).
   - `AnthropicProvider` wraps the official `anthropic` SDK and requires `AI_MODEL` and `ANTHROPIC_API_KEY` from the environment (no default model name in code).
   - `FakeProvider` serves scripted responses for all automated tests and is selectable only when `AI_ALLOW_FAKE_PROVIDER=true` (default `false`) so it cannot be enabled accidentally in production.

2. **Zero Database Access:**
   - The AI service has no database drivers, credentials, or `AI_TOKEN_SECRET`. Its only outbound target is `API_BASE_URL` using the per-message scoped bearer token passed in `InvestigateRequest.token`.

3. **Strict Citation Verification:**
   - Every finding must cite at least one evidence item `{ tool_call_id, field }`.
   - Every `tool_call_id` must match a tool call recorded during the current message turn.
   - Every `field` (dotted path with optional `[index]` array indexing, e.g. `data.transactions[0].amountMinor`) must resolve to a non-missing value inside that tool call's recorded envelope.
   - Resolved values are returned in `resolved_citations` so the UI can display exact cited evidence.

4. **One Repair Retry & Safe Fallback:**
   - When Pydantic validation or citation resolution fails, the service sends one corrective message listing only the structural validation problems (never echoing untrusted tool data) and validates the retry.
   - A second failure returns a service-generated `status: "insufficient_evidence"` `InvestigateResponse` with empty `findings` and `limitations` listing the validation errors — never the model's unvalidated text.

5. **Per-Turn Limits:**
   - Defaults from the design: `AI_MAX_TOOL_CALLS=8`, `AI_TURN_TIMEOUT_SECONDS=30` (enforced with `asyncio.wait_for`), `AI_MAX_OUTPUT_TOKENS=2000`, `AI_MAX_TOOL_RESULT_CHARS=20000`.
   - Tool results are defensively sanitized (control/bidi characters stripped and truncated at `AI_MAX_TOOL_RESULT_CHARS`) before entering model context inside `<tool_result id="...">` data blocks.

