# Reconly AI Investigation Service (`services/ai-service`)

- **Runtime:** Python 3.11+ (verified on Python 3.14.6), FastAPI, `httpx`, Pydantic v2.
- **Role:** Runs the read-only tool-calling loop against Reconly's `/api/v1/orgs/:orgId/ai-tools/*` endpoints and returns a schema-validated, citation-checked `InvestigateResponse`.
- **Database access:** None. The service holds no PostgreSQL credentials and no `AI_TOKEN_SECRET`.

## Environment Variables

| Variable | Default | Notes |
| --- | --- | --- |
| `API_BASE_URL` | `http://localhost:4000` | Reconly API base URL; client rejects redirects and external hosts. |
| `AI_PROVIDER` | `anthropic` | `anthropic`, `demo`, or `fake`. |
| `AI_MODEL` | *(required for `anthropic`)* | Model ID passed to `AnthropicProvider`. No default in code. |
| `ANTHROPIC_API_KEY` | *(required for `anthropic`)* | API key read by the Anthropic SDK. |
| `AI_ALLOW_FAKE_PROVIDER` | `false` | Must be `true` to start with `AI_PROVIDER=fake` or `AI_PROVIDER=demo`. |
| `AI_MAX_TOOL_CALLS` | `8` | Max tool calls per turn (`1..50`). |
| `AI_TURN_TIMEOUT_SECONDS` | `30` | Wall-clock timeout for the full turn (`0.05..300`). |
| `AI_MAX_OUTPUT_TOKENS` | `2000` | Max tokens per model completion (`100..16000`). |
| `AI_MAX_TOOL_RESULT_CHARS` | `20000` | Max serialized chars per tool result sent back to the model. |

## Local Setup & Run

```bash
npm run ai:setup
npm run ai:check

# Run locally with FakeProvider:
cd services/ai-service
API_BASE_URL=http://localhost:4000 AI_PROVIDER=fake AI_ALLOW_FAKE_PROVIDER=true \
  .venv/bin/uvicorn reconly_ai.main:get_app --factory --host 127.0.0.1 --port 8001
```

## HTTP Contract

- `GET /healthz` -> `{ "status": "ok", "provider": "anthropic|fake", "prompt_version": "v1" }`
- `POST /v1/investigate` (body <= 64 KiB, strict schema):

```json
{
  "exception_id": "a0000000-0000-4000-8000-000000000001",
  "org_id": "10000000-0000-4000-8000-000000000001",
  "message_id": "40000000-0000-4000-8000-000000000004",
  "token": "<scoped-bearer-token>",
  "question": "Why did this exception occur?"
}
```

Response (`status` is `"ok"` or `"insufficient_evidence"`):

```json
{
  "status": "ok",
  "answer": {
    "summary": "Gateway payment differs from bank credit by fee and tax.",
    "findings": [
      {
        "claim": "Exception outcome is FEE_OR_TAX_DIFFERENCE with diff -236 paise.",
        "evidence": [
          { "tool_call_id": "11111111-1111-4111-8111-111111111111", "field": "data.outcome" }
        ]
      }
    ],
    "possible_causes": [
      {
        "cause": "Bank settled net of gateway fee and GST.",
        "likelihood": "high",
        "supporting_findings": [0]
      }
    ],
    "next_steps": ["Confirm fee and tax deduction against gateway statement."],
    "draft_note": "Fee 200 + tax 36 explain the -236 difference.",
    "limitations": []
  },
  "resolved_citations": [
    {
      "finding_index": 0,
      "tool_call_id": "11111111-1111-4111-8111-111111111111",
      "field": "data.outcome",
      "value": "FEE_OR_TAX_DIFFERENCE"
    }
  ],
  "tool_calls": [
    {
      "tool": "get_exception_details",
      "status": "ok",
      "toolCallId": "11111111-1111-4111-8111-111111111111",
      "truncated": false
    }
  ],
  "usage": { "input_tokens": 320, "output_tokens": 130 },
  "model": "fake-reconly-v1",
  "prompt_version": "v1",
  "latency_ms": 14
}
```

## Citation Rule, Limits & Logging

- **Citation rule:** Every finding must cite at least one `{ tool_call_id, field }` where `tool_call_id` came from a successful tool call in this turn and `field` (dotted path with optional `[index]`) resolves to a non-null value in that tool's envelope. One repair retry is allowed; a second failure returns `status: "insufficient_evidence"` with service-generated limitations and empty findings.
- **Limits:** `AI_MAX_TOOL_CALLS` (8), `AI_TURN_TIMEOUT_SECONDS` (30s), `AI_MAX_OUTPUT_TOKENS` (2000), `AI_MAX_TOOL_RESULT_CHARS` (20000), request body <= 64 KiB, string and list bounds enforced by Pydantic.
- **Logging:** Structured JSON logs record `request_id`, `message_id`, `status`, `tool_names`, `tool_call_count`, `input_tokens`, `output_tokens`, `latency_ms`, and `model`. Scoped tokens, analyst questions, tool results, raw model outputs, and answer texts are **never** logged.

## Privacy Note

When `AI_PROVIDER=anthropic` is enabled, the analyst's question text, sanitized tool results (normalized transaction descriptions, references, amounts, and rule evidence), and generated answers are sent to the configured LLM provider. Reconly v1 uses synthetic data only; before processing real financial data, ensure provider data-processing agreements, zero-retention settings, and PII policies are in place.

## API Connection, Budgets & Graceful Absence (Phase 6c)

- **API-to-service connection:** The Reconly API calls `${AI_SERVICE_URL}/v1/investigate` over HTTP (`POST /api/v1/orgs/:orgId/exceptions/:id/ai/messages`) with a timeout of `AI_SERVICE_TIMEOUT_SECONDS` (default `45s`), streaming `started`, `working` (every 2s), and `answer` (or `error`) SSE events to the browser. Raw model tokens are never streamed; the API validates the returned `InvestigateResponse` with `@reconly/shared` and verifies every cited `tool_call_id` against `ai_tool_calls` for that message.
- **Budgets:** `AI_RATE_LIMIT_PER_USER_PER_MINUTE` (`6`), `AI_DAILY_TOKEN_BUDGET_PER_ORG` (`200000`), and `AI_MAX_PENDING_PER_USER` (`1`, with stale pending recovery after `AI_SERVICE_TIMEOUT_SECONDS + 30s`).
- **Graceful absence:** When `AI_SERVICE_URL` is unset, unreachable, times out, or errors, the API marks the pending assistant message `failed` and returns `503 ai_unavailable` (or an SSE `error` event). Every non-AI feature continues working normally.
- **DemoProvider (`AI_PROVIDER=demo` + `AI_ALLOW_FAKE_PROVIDER=true`):** Deterministic templated provider that calls `get_exception_details` and `get_related_transactions` and builds a cited `demo-scripted` response without an LLM key so local UI workflows can be exercised and tested end to end.

