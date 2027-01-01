# Known Limitations & Open Decisions

This file consolidates all known limitations and deferred decisions across Reconly's ADRs and design documents:

1. **No live AI evaluation run yet:** AI evaluation (`docs/ai-evaluation.md`) has been verified with `recorded_replay` (`FakeProvider`) and `OpenAICompatibleProvider` mock transport tests only. No live model evaluation result file exists yet. Hosted free-tier endpoints require `AI_ALLOW_REMOTE_PROVIDER=true` and must only be used with synthetic data.
2. **Selected-outcome approval triggers & manual actions deferred:** Manual match confirmation, severity override, and bulk assign are not implemented. Exception workflow covers assign, start, notes, propose (`resolve`/`exclude`), approve, reject, and reopen.
3. **Rule set & severity defaults are placeholders:** `DEFAULT_RULE_SET` (`windowDays: 3`, `expectedDays: 3`, `maxDays: 7`, `reviewerRequiredAboveMinor: "100000"`) and `high` severity threshold are baseline defaults subject to domain calibration.
4. **Multi-currency reconciliation is partitioned:** `@reconly/engine` partitions transactions strictly by `currency`; cross-currency FX conversion and cross-currency netting are not supported.
5. **Subset-sum & partial settlements:** Stage 3 matches 1-to-many batches grouped by `settlementId` (and 1-to-1 fee-aware matches). Arbitrary subset-sum matching without a `settlementId` or partial/split settlements are not implemented.
6. **In-memory HTTP rate limiters:** The 6 `express-rate-limit` middleware limiters use per-process `MemoryStore` ([security-review.md](./security-review.md)). Before scaling horizontally across multiple API replicas, replace with a shared PostgreSQL or Redis store.
7. **AI session visibility:** In v1, `ai_sessions` are scoped to the calling `user_id`; admins do not read other analysts' AI conversation threads.
8. **PII / masking list empty:** Normalized transaction fields are passed to the AI tools without a field-masking allowlist/redaction configuration (synthetic data only in v1).
9. **CSV encoding (UTF-16/UTF-32 unsupported):** Uploads reject NUL bytes with `415 unsupported_file_type`; only UTF-8 (with/without BOM) and Windows-1252 fallback are supported ([imports.md](./imports.md)).
10. **Export cleanup & `imports/` immutability:** `maintenance.cleanup` expires old `exports` and deletes `tmp/` and unreferenced `exports/` files > 24h old; `imports/` source files are immutable and never deleted automatically.
11. **Load test targets on a single machine:** Under 50 concurrent connections on a 393k-transaction dataset on a single machine sharing client, API, worker, and PostgreSQL, scenarios `c` and `d` met `<= 500 ms` p95 (`235 ms`, `224 ms`), while `a`, `b`, `e`, `f`, `g`, `h` exceeded single-machine latency targets ([performance.md](./performance.md)).
12. **Pinned dependency majors (`zod` 3.x, `csv-parse` 5.x):** Kept on current majors due to semver-major advisories (`GHSA-mrhx-c7xc-m3w5`, `GHSA-8cw4-87c7-c6xx`), mitigated by 100 KiB JSON limits and positional CSV parsing ([security-review.md](./security-review.md)).
13. **Port conflicts (`5173` / `4000`):** `strictPort` is enabled; if port `5173` is occupied, set `WEB_PORT` and `WEB_ORIGIN` together (e.g. `5273` and `http://localhost:5273`).
14. **Single API replica in self-hosted Compose (`Phase 8a`):** `docker-compose.prod.yml` runs one `api` replica by design because HTTP rate limiters are in-memory per process (see item 6 and [ADR 0017](./decisions/0017-self-hosted-deployment.md)).
15. **Phases 9 & 10 not started:** Historical intelligence, what-if simulator, settlement prediction, anomaly detection, reconciliation graph, natural-language analytics, and MCP interface are not built.

