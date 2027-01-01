# Reconly AI Investigation Service (`services/ai-service`)

- **Runtime:** Python 3.11+ (verified on Python 3.14.6), FastAPI, `httpx`, Pydantic v2.
- **Role:** Runs the read-only tool-calling loop against Reconly's `/api/v1/orgs/:orgId/ai-tools/*` endpoints and returns a schema-validated, citation-checked `InvestigateResponse`.
- **Database access:** None. The service holds no PostgreSQL credentials and no `AI_TOKEN_SECRET`.

## Environment Variables

| Variable | Default | Notes |
| --- | --- | --- |
| `API_BASE_URL` | `http://localhost:4000` | Reconly API base URL; client rejects redirects and external hosts. |
| `AI_PROVIDER` | `openai_compatible` | `openai_compatible` (default), `demo`, `fake`, or optional `anthropic`. |
| `AI_BASE_URL` | `http://localhost:11434/v1` | Base URL for `openai_compatible` (must be `http`/`https`, no credentials). |
| `AI_MODEL` | *(required for `openai_compatible` / `anthropic`)* | Model ID passed to the provider. No default in code. |
| `AI_API_KEY` | *(optional)* | Optional bearer key for `openai_compatible` (unused by Ollama; never logged). |
| `AI_ALLOW_REMOTE_PROVIDER` | `false` | Required (`true`) when `AI_BASE_URL` is a remote host or `AI_PROVIDER=anthropic`. |
| `AI_MIN_SECONDS_BETWEEN_CALLS` | `0` | Minimum client-side pacing interval (seconds, `0..120`) between provider calls. |
| `AI_TOOL_SCHEMA_COMPAT` | `standard` | `standard` or `minimal` (strips `additionalProperties`, `$schema`, `title`, `default`, `examples` from tool schemas sent to hosted providers). |
| `ANTHROPIC_API_KEY` | *(optional)* | Only used if `AI_PROVIDER=anthropic` is explicitly chosen; inactive otherwise. |
| `AI_ALLOW_FAKE_PROVIDER` | `false` | Must be `true` to start with `AI_PROVIDER=fake` or `AI_PROVIDER=demo`. |
| `AI_MAX_TOOL_CALLS` | `8` | Max tool calls per turn (`1..50`). |
| `AI_TURN_TIMEOUT_SECONDS` | `30` | Wall-clock timeout for the full turn (`0.05..300`). Recommended `120` for local models; set `AI_SERVICE_TIMEOUT_SECONDS=150` on the API. |
| `AI_MAX_OUTPUT_TOKENS` | `2000` | Max tokens per model completion (`100..16000`). |
| `AI_MAX_TOOL_RESULT_CHARS` | `20000` | Max serialized chars per tool result sent back to the model. |

## Local Setup & Run

```bash
npm run ai:setup
npm run ai:doctor   # verify configured provider, model, tool calling & JSON output
npm run ai:check
```

See [docs/ai-models.md](./ai-models.md) for local and hosted free-tier presets (`.env.ai.example`), privacy rules, and doctor troubleshooting.

## HTTP Contract

- `GET /healthz` -> `{ "status": "ok", "provider": "openai_compatible|anthropic|demo|fake", "model": "<model-name>", "prompt_version": "v1", "endpoint": "local|remote" }`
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

## Run a Free Local Model

Reconly's default provider is `openai_compatible`, which works with a local [Ollama](https://ollama.com) server with no API keys or paid subscriptions:

1. **Install Ollama** from `ollama.com` and start the local server (`ollama serve`).
2. **Pull a tool-capable model:** Check Ollama's model library for models tagged as supporting tool/function calling, then run:
   ```bash
   ollama pull <model>
   ```
   Smaller quantized models are weaker at strict JSON schema and citation adherence and may trigger more repair retries or `insufficient_evidence` responses.
3. **Set environment variables:**
   - On `services/ai-service`:
     ```bash
     AI_PROVIDER=openai_compatible
     AI_BASE_URL=http://localhost:11434/v1
     AI_MODEL=<model>
     AI_TURN_TIMEOUT_SECONDS=120
     API_BASE_URL=http://localhost:4000
     ```
   - On `apps/api` (`.env`):
     ```bash
     AI_SERVICE_URL=http://localhost:8001
     AI_SERVICE_TIMEOUT_SECONDS=150
     ```
4. **Start everything:**
   ```bash
   # Terminal 1: AI service
   cd services/ai-service && .venv/bin/uvicorn reconly_ai.main:get_app --factory --host 127.0.0.1 --port 8001
   # Terminal 2: API + Worker + Web
   npm run dev:api
   npm run dev:worker
   npm run dev:web
   ```
5. **Live evaluation (local only):** Live evaluation (`npm run ai:eval:live`) runs only locally against `openai_compatible` (or optional `anthropic`); there is no paid-key CI workflow.
6. **Speed, quality & privacy:** On a machine without a dedicated GPU, local inference can take 30–120+ seconds per turn, which is why `AI_TURN_TIMEOUT_SECONDS=120` and `AI_SERVICE_TIMEOUT_SECONDS=150` are recommended for local use. With a local model, **no data leaves your machine**; with a hosted endpoint, questions and sanitized tool results leave the machine. `AnthropicProvider` remains an inactive optional adapter that does nothing unless `AI_PROVIDER=anthropic` and `ANTHROPIC_API_KEY` are explicitly set.

