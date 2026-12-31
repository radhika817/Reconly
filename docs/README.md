# Reconly Documentation Index

> **Naming note:** The original design document [`ReconAI system design.pdf`](./ReconAI%20system%20design.pdf) predates the product rename from **ReconAI** to **Reconly**.

## Architecture & Design
- [System Architecture](./architecture.md) — Component topology, import/run/export flows, exception state machine, and AI sequence.
- [Database Design](./database-design.md) — Schema ER diagram, forced RLS, append-only tables, and `SECURITY DEFINER` cleanup functions.
- [API Reference](./api.md) — Generated route policy table (all 59 endpoints, permissions, CSRF/Idempotency/`If-Match`, problem codes).
- [Architecture Decision Records](./decisions/README.md) — Index of ADRs `0001`–`0016`.

## Domain & Pipelines
- [CSV Imports](./imports.md) — Streaming upload, SHA-256 deduplication, preview, mapping profiles, validation, and commit.
- [Matching Rules & Engine](./matching-rules.md) — Pure 5-stage deterministic engine (`@reconly/engine`), 10 outcomes, and golden-file policy.
- [CSV Exports](./exports.md) — Streaming cursor exports, formula-injection defense, and TTL expiration.
- [Synthetic Data Generator](./synthetic-data.md) — Deterministic `@reconly/synth` generator, scenarios, and ground truth.

## AI Service & Evaluation
- [AI Investigation Service](./ai-service.md) — `openai_compatible` (Ollama local-first default), `DemoProvider`, citation validation, and budgets.
- [AI Evaluation](./ai-evaluation.md) — Deterministic `recorded_replay` report and local-only `live` runner status.

## Security, Operations & Performance
- [Security Architecture](./security.md) — Auth, session cookies, CSRF, RBAC matrix, RLS, AI token scoping, and Phase 8 CSP headers.
- [Security Review](./security-review.md) — Threats-and-controls checklist, rate limiters table, and dependency audit findings.
- [Free-Stack Audit](./free-stack.md) — Zero-paid-dependency inventory, license allowlist (`security:licenses`), and scan results.
- [Operations Runbook](./operations.md) — Start order, migrations, backups, restore drill, PITR (documented only), cleanup job, and secret rotation.
- [Performance & Load Report](./performance.md) — 393k-transaction load benchmarks and `DB_POOL_MAX` recommendations.
- [Testing Guide](./testing.md) — Verification layers, commands, and known flaky areas.
- [Known Limitations](./known-limitations.md) — Consolidated list of current boundaries and unbuilt features.
