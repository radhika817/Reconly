# Testing & Quality Assurance

Reconly uses layered automated verification. Integration and load tests run exclusively against `reconly_test` (never `reconly`).

## Test Layers

| Layer | Command | What It Proves | Latest Verified Counts |
| --- | --- | --- | --- |
| Lint & Typecheck | `npm run lint && npm run typecheck` | ESLint rules and strict TypeScript across all 5 workspaces | Passed |
| Unit & Component | `npm test` (workspace unit suites) | `@reconly/shared` (24), `@reconly/synth` (9), `@reconly/engine` (24), `@reconly/web` (62), `@reconly/api` unit suites (`route-policy`, `backup`, `env`, normalizers, CSV writer) | Passed |
| API Integration (`reconly_test`) | `npm run test:integration --workspace=@reconly/api` | Forced RLS, RBAC matrix across all 49 `org_scoped` routes, CSRF on all mutating routes, upload/preview/validate/commit, 30-seed DB fuzz + golden hash, four-eyes DB trigger, cleanup job, backup & restore drill, dependency advisory bounds | Passed (21 integration files) |
| End-to-End (Playwright + axe) | `npm run test:e2e` | Real Chromium flows (sign-in, org switching, imports, mapping, validation, commit, recon runs, exceptions four-eyes, exports, Phase 8 CSP, WCAG AA axe checks) | **17/17 passed** |
| AI Service & Replay | `npm run ai:check` | `ruff`, `mypy --strict`, `pytest` (33 tests including `OpenAICompatibleProvider` mock transport), `ai:eval:replay` (30 frozen cases + 6 flawed recordings) | **33 pytest passed**, **30/30 replay + 6/6 flawed detected** |
| Security & Docs | `npm run security:scan-secrets && npm run security:licenses && npm run docs:check && npm run docs:links` | Zero secrets, 100% allowlisted licenses (185 npm prod + 37 Python), generated docs in sync, zero broken links | Passed |
| Load & Backup Drills | `npm run load:prepare && npm run load:run && npm run load:report` / `npm run backup:create && npm run backup:restore-test` | 50-user load benchmarks on 393k rows ([performance.md](./performance.md)) and full dump/restore/RLS/grant verification | Verified |

## Known Flaky Areas & Operational Notes

- **Long poll timeouts after machine sleep:** Integration tests using `pollUntil` (such as `signoff.integration.test.ts` 90s poll) can time out if the host machine suspends mid-run. Re-running with the machine awake passes cleanly.
- **Rate limits during E2E / load runs:** Production defaults (`RATE_LIMIT_LOGIN_MAX=10`, `RATE_LIMIT_GENERAL_MAX=300`) are intentionally strict; `tests/e2e/playwright.config.ts` and `scripts/load/run.ts` raise them via environment variables for the test API process only.
- **E2E worker requirement:** `tests/e2e/phase5.spec.ts` exercises background export jobs and requires `npm run dev:worker` running alongside Playwright.

