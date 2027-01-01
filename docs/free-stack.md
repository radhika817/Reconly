# Reconly Free-Stack Audit

Reconly is designed to run end-to-end using **free software only**, with no paid services, paid API keys, or cloud subscriptions required in the default setup.

## 1. External Tools, Services, Images & Dependency Categories

| Category | Component | Purpose | License / Terms | Cost Status | Default Setup Works Without Paid Account? |
| --- | --- | --- | --- | --- | --- |
| Database | PostgreSQL (`postgres:16-alpine`) | Primary multi-tenant store with RLS | PostgreSQL License (permissive) | Free | Yes |
| Job Queue | `pg-boss` | PostgreSQL-backed background job queue & scheduler | MIT | Free | Yes (no Redis needed) |
| API Runtime | Node.js 22, Express, `pg`, `zod`, `argon2`, `csv-parse` | REST API, auth, streaming CSV import/export | MIT / Apache-2.0 / BSD | Free | Yes |
| Web Frontend | React, Vite, Tailwind CSS, TanStack Query | Single-page application | MIT | Free | Yes |
| Fonts | `@fontsource-variable/inter`, `@fontsource-variable/jetbrains-mono` | Self-hosted UI & monospace fonts | SIL Open Font License 1.1 (`OFL-1.1`) | Free | Yes (no Google Fonts CDN) |
| AI Service | Python 3.14, FastAPI, `httpx`, Pydantic v2 | AI tool-calling & citation verification | MIT / BSD-3-Clause | Free | Yes |
| AI Model (Default) | `openai_compatible` + Ollama (`ollama.com`) | Local-first LLM inference (`http://localhost:11434/v1`) | Ollama MIT; model weights vary per model (check current terms) | Free | Yes |
| AI Model (Gemini Free Tier) | `openai_compatible` + Google Gemini (`generativelanguage.googleapis.com`) | Optional remote OpenAI-compatible inference (`AI_ALLOW_REMOTE_PROVIDER=true`) | Google API terms apply (check current terms) | Free within limits, check current terms; data leaves the machine | Yes (synthetic data only; inactive by default) |
| AI Model (Optional Hosted Free Tiers) | `openai_compatible` (Groq, OpenRouter free tiers) | Optional remote OpenAI-compatible inference (requires `AI_ALLOW_REMOTE_PROVIDER=true`) | Provider terms apply (check current terms) | Free within limits, check current terms; data leaves the machine | Yes (synthetic data only; inactive by default) |
| AI Model (Optional) | `AnthropicProvider` (`anthropic` SDK) | Optional hosted LLM adapter | MIT SDK; hosted API is commercial (check current terms) | Paid-optional | Yes (inactive unless `AI_PROVIDER=anthropic` + key set) |
| Testing | Vitest, Playwright (Chromium), `pytest`, `ruff`, `mypy`, `@axe-core/playwright` | Unit, integration, E2E, a11y, and AI replay tests | MIT / Apache-2.0 | Free | Yes |
| CI | GitHub Actions (`ci.yml`) | Build, lint, typecheck, tests, recorded AI replay | GitHub Actions (free tier for public/standard usage; check current terms) | Free within limits | Yes (runs locally too; zero secrets required) |
| Containerization & Hosting (Phase 8) | Docker, Docker Compose, Caddy (`caddy:2-alpine`), multi-stage Node 22 images | Self-hosted deployment & automatic local HTTPS | Apache-2.0 (Docker Compose, Caddy); check current Docker Desktop terms on commercial workstations | Free | Yes (no cloud account required) |

There are **zero `paid-required` entries**.

---

## 2. Dependency License Allowlist & Exceptions (`npm run security:licenses`)

`scripts/check-licenses.ts` inspects all third-party **npm production dependencies** (from `package-lock.json`) and **Python packages** (from `services/ai-service/.venv` metadata) and fails if any package falls outside the allowlist or has an unknown license.

- **Allowlist:** `MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, `MPL-2.0`, `0BSD`, `BlueOak-1.0.0`, `CC0-1.0`, `Unlicense`, `Python-2.0`, `PSF-2.0`, `OR` combinations containing at least one allowlisted license, and `AND` combinations where all branches are allowlisted.
- **Documented Exceptions:**
  - `@fontsource-variable/inter` (`OFL-1.1`) and `@fontsource-variable/jetbrains-mono` (`OFL-1.1`): SIL Open Font License 1.1, standard free/libre font license for self-hosted typography.
  - `busboy@1.6.0` and `streamsearch@1.1.0`: `package-lock.json` reports `UNKNOWN` because the legacy npm manifest omits an SPDX `license` field; upstream repository (`mscdex/busboy`, `mscdex/streamsearch`) is MIT-licensed.
- **Latest Run Counts:** 185 third-party npm production packages + 37 third-party Python packages scanned (`0` disallowed, `0` unreviewed unknown).

---

## 3. Paid-Service & Cloud Reference Scan

| File | Reference Found | Disposition |
| --- | --- | --- |
| `.github/workflows/ai-live-eval.yml` | `ANTHROPIC_API_KEY` secret workflow | **Removed** (live evaluation runs locally only) |
| `docker-compose.yml` | `AI_PROVIDER: ${AI_PROVIDER:-anthropic}` | **Updated** default to `openai_compatible` (`AI_BASE_URL` added); `ANTHROPIC_API_KEY` kept optional |
| `services/ai-service/pyproject.toml` | `anthropic==2.25.0` | **Kept as optional** adapter dependency (inactive unless `AI_PROVIDER=anthropic`) |
| `services/ai-service/src/reconly_ai/providers.py`, `config.py`, `evalkit/live.py` | `AnthropicProvider` / `ANTHROPIC_API_KEY` | **Kept as optional** adapter; `openai_compatible` is default |
| `.env.example` | `AI_PROVIDER=openai_compatible` comment | **Documented** local-first default |
| `docs/ai-service.md`, `docs/ai-evaluation.md` | `anthropic` / `openai_compatible` | **Documented as optional** hosted adapter vs local-first default |

---

## 4. Phase 8 Self-Hosted Deployment Plan

Phase 8 deployment is **100% self-hosted** using Docker Compose, a local reverse proxy (serving the static `apps/web/dist` bundle with strict CSP headers and proxying `/api/`), and local PostgreSQL/filesystem backups. No cloud account or managed service is required.

