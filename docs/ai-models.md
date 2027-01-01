# Free AI Model Options for Reconly

Reconly's AI investigation service (`services/ai-service`) uses `OpenAICompatibleProvider` by default so you can connect either a local model server or a free-tier hosted OpenAI-compatible endpoint.

> **Privacy Rule (Read First):** Hosted free-tier providers process prompts, tool outputs, and answers on external servers and may retain or use prompts under their terms. **Use hosted endpoints only with the synthetic datasets shipped with Reconly—never with real financial or customer data.** Reconly blocks remote endpoints by default unless `AI_ALLOW_REMOTE_PROVIDER=true` is explicitly set.

> **Currency Notice:** Endpoints and terms below are taken from each provider's public OpenAI-compatibility documentation as known at the time of writing and **must be re-checked** on the provider's current site before use. No specific model is guaranteed to work, and no specific rate limit or quota is guaranteed.

---

## Comparison Table

| Option | Endpoint (`AI_BASE_URL`) | API Key Needed? | Privacy | Main Limits to Watch |
| --- | --- | --- | --- | --- |
| **Ollama (Local)** | `http://localhost:11434/v1` | No | **Stays local** | Local CPU/RAM/VRAM and slower turn latency; needs a tool-capable model |
| **Gemini Free Tier** | `https://generativelanguage.googleapis.com/v1beta/openai/` | Yes | **Leaves the machine** | Check the provider's current terms and limits (Google AI Studio) |
| **Groq Free Tier** | `https://api.groq.com/openai/v1` | Yes | **Leaves the machine** | Check the provider's current terms and limits (Groq Console) |
| **OpenRouter Free Models** | `https://openrouter.ai/api/v1` | Yes | **Leaves the machine** | Check the provider's current terms and limits (OpenRouter) |

---

## Environment Blocks (Copy into `.env`)

Template presets are also checked in at [`.env.ai.example`](../.env.ai.example).

### 1. Ollama (Local)

```env
AI_PROVIDER=openai_compatible
AI_BASE_URL=http://localhost:11434/v1
AI_MODEL=<choose from your local Ollama models>
AI_API_KEY=
AI_ALLOW_REMOTE_PROVIDER=false
AI_MIN_SECONDS_BETWEEN_CALLS=0
AI_TURN_TIMEOUT_SECONDS=120
AI_SERVICE_URL=http://localhost:8001
AI_SERVICE_TIMEOUT_SECONDS=150
```

### 2. Gemini Free Tier (Hosted)

```env
AI_PROVIDER=openai_compatible
AI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/
AI_MODEL=<choose from Google's current model list with function calling>
AI_API_KEY=
AI_ALLOW_REMOTE_PROVIDER=true
AI_MIN_SECONDS_BETWEEN_CALLS=4
AI_TOOL_SCHEMA_COMPAT=minimal
AI_TURN_TIMEOUT_SECONDS=60
AI_SERVICE_URL=http://localhost:8001
```

#### Gemini Free Tier Setup

1. Create an API key in **Google AI Studio** with a Google account.
2. Put the block above into `.env` (never commit `.env`), filling in `AI_MODEL` and `AI_API_KEY`.
3. Verify your configuration without printing secrets: `npm run ai:env:check`.
4. Run the doctor: `npm run ai:doctor`.
5. Start the AI service and ask a question in the exception workspace **AI suggestion** panel.

> **Gemini Privacy & Terms:** Prompts, tool outputs, and answers leave this machine; free tiers may retain or use prompts under Google's terms. Use **synthetic data only**. Re-check the OpenAI-compatible endpoint URL and free-tier terms in Google's current documentation before use. If a key leaks, **revoke it immediately in Google AI Studio and create a new one**.

**Reading `ai:doctor` failures for Gemini:**
- `401` or `403`: invalid, missing, or restricted `AI_API_KEY`.
- `404`: `AI_MODEL` name does not match Google's current model list (or lacks OpenAI-compatible support).
- `429`: rate limit hit — raise `AI_MIN_SECONDS_BETWEEN_CALLS` (e.g. `4` or higher).
- `400` mentioning schema/parameters: ensure `AI_TOOL_SCHEMA_COMPAT=minimal` is set.

### 3. Groq Free Tier (Hosted)

```env
AI_PROVIDER=openai_compatible
AI_BASE_URL=https://api.groq.com/openai/v1
AI_MODEL=<choose from the provider's list>
AI_API_KEY=<your key>
AI_ALLOW_REMOTE_PROVIDER=true
AI_MIN_SECONDS_BETWEEN_CALLS=3
AI_SERVICE_URL=http://localhost:8001
```

### 4. OpenRouter Free Models (Hosted)

```env
AI_PROVIDER=openai_compatible
AI_BASE_URL=https://openrouter.ai/api/v1
AI_MODEL=<choose from the provider's list>
AI_API_KEY=<your key>
AI_ALLOW_REMOTE_PROVIDER=true
AI_MIN_SECONDS_BETWEEN_CALLS=3
AI_SERVICE_URL=http://localhost:8001
```

---

## First Run (Step by Step)

1. **Configure `.env`:** Paste one of the blocks above into `.env` (never commit `.env`).
2. **Run the AI Doctor:** Verify reachability, authentication, model listing, tool calling, and structured JSON output before starting the service:
   ```bash
   npm run ai:doctor
   ```
3. **Start the AI service:**
   ```bash
   cd services/ai-service
   PYTHONPATH=src .venv/bin/uvicorn reconly_ai.main:get_app --factory --host 127.0.0.1 --port 8001
   ```
4. **Ask a question in Reconly:** Open any exception workspace and ask a question in the **AI suggestion** panel.
5. **Optional small live evaluation trial:**
   ```bash
   AI_LIVE_EVAL=1 npm run ai:eval:live -- --max-cases 3 --delay-between-cases 5 --yes
   ```

---

## Troubleshooting (`ai:doctor` Failures)

| Doctor Message | Cause | Fix |
| --- | --- | --- |
| `Remote AI endpoint '...' is blocked` | Remote `AI_BASE_URL` without `AI_ALLOW_REMOTE_PROVIDER=true` | Set `AI_ALLOW_REMOTE_PROVIDER=true` only if using synthetic data |
| `Authentication rejected (HTTP 401/403)` | Missing, expired, or invalid `AI_API_KEY` | Update `AI_API_KEY` in `.env` (never commit keys) |
| `Model '...' not found in /models` | `AI_MODEL` does not match an available ID | Pull the model locally or pick one of the listed IDs shown by the doctor |
| `Endpoint reported that this model does not support tool calling` / `Model replied in prose` | Selected model does not emit OpenAI function/tool calls | Switch `AI_MODEL` to a tool-capable model |
| `Tool call returned invalid/malformed arguments` / `did not match the 3-field JSON schema` | Model struggled with strict JSON tool arguments or structured output | Try another model with stronger structured JSON support |
| `Rate limit (429/503) exhausted` | Free-tier per-minute or per-day quota reached | Wait and retry, or increase `AI_MIN_SECONDS_BETWEEN_CALLS` (and `--delay-between-cases` in live eval) |
| `Timed out connecting to /models` / `Model request timed out` | Local model still loading or network unreachable | Verify `AI_BASE_URL` is running and raise `AI_TURN_TIMEOUT_SECONDS` (e.g. `120`) |

