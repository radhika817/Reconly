# ADR 0018: Remote-Endpoint Guard, Rate-Limit Retries, and AI Doctor

- **Status:** Accepted
- **Date:** 2027-01-01

## Context

`OpenAICompatibleProvider` enables Reconly's AI investigation service to talk to local Ollama servers or hosted free-tier endpoints. Sending financial exception data to a remote server by accident—or hitting strict free-tier `429`/`503` limits without graceful handling—would violate Reconly's privacy-first and reliability goals.

## Decision

1. **Remote-Endpoint Guard (`AI_ALLOW_REMOTE_PROVIDER`):** Classify `AI_BASE_URL` at startup as `local` (`localhost`, `127.0.0.0/8`, `::1`, `host.docker.internal`, RFC 1918 private IPs, or single-label Docker service names) or `remote` (all other hosts; `AI_PROVIDER=anthropic` is always `remote`). Remote endpoints refuse to start unless `AI_ALLOW_REMOTE_PROVIDER=true`, log one startup warning naming only the host, and report `"endpoint": "local" | "remote"` on `/healthz`.
2. **Bounded Rate-Limit Retries & Pacing:** Handle HTTP `429` and `503` in `OpenAICompatibleProvider` by honouring `Retry-After` (seconds or HTTP-date, capped at `20s`) with at most 2 retries and seeded/injectable jittered backoff inside the turn timeout, plus optional client-side pacing (`AI_MIN_SECONDS_BETWEEN_CALLS`). Exhausted retries return `insufficient_evidence` with `"the model provider's rate limit was reached; try again later"` and record `provider_retries` (and `provider_errors` in `evalkit`).
3. **Pre-Flight Doctor (`reconly_ai.doctor`):** Provide `npm run ai:doctor` to check configuration, endpoint guard, `/models` reachability/auth/listing, chat round-trip, dummy tool calling (`get_time_zone_name`), and strict 3-field JSON output in <= 4 model calls without ever printing API keys.

## Consequences

- Hosted free-tier providers cannot be used accidentally with sensitive data.
- Users can verify any OpenAI-compatible model before starting the service.

