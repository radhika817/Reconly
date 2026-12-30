# Reconly Load & Performance Report

## Environment & Dataset

- **Note:** All measurements were collected on **one machine** running the load client (`autocannon`), API server, background worker, and PostgreSQL simultaneously.
- **Date:** 2026-12-30
- **Machine:** AMD Ryzen 5 5600H with Radeon Graphics (12 cores, 15.0 GiB RAM)
- **Runtime:** Node v24.19.0, PostgreSQL 16.15 on x86_64-pc-linux-musl
- **Dataset:** 2 organizations in `reconly_test`; primary org holds **393,000 transactions** (200k gateway + 193k bank), 1 succeeded reconciliation run, and resulting exceptions; 50 concurrent real cookie/CSRF sessions.

## Load Test Results (5s warm-up + 30s measured, 50 concurrent connections)

| Scenario | Description | Requests | RPS | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) | Errors | Peak API RSS (MB) | Max PG Conns | Target p95 | Met? |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |
| `a` | Dashboard summary and trends | 3425 | 114.2 | 402 | 903 | 992 | 1176 | 0 | 63.2 | 20 | <= 500 ms | No |
| `b` | Exceptions list (filtered) and detail | 2878 | 95.9 | 467 | 1030 | 1102 | 1254 | 0 | 63.2 | 19 | <= 500 ms | No |
| `c` | Transaction explorer (3 filter combos + reference) | 13711 | 457 | 93 | 235 | 258 | 313 | 0 | 63.6 | 14 | <= 500 ms | Yes |
| `d` | Reconciliation runs list and groups | 15642 | 521.4 | 84 | 224 | 241 | 285 | 0 | 63.2 | 13 | <= 500 ms | Yes |
| `e` | Mixed read workload (40/30/20/10) | 2657 | 88.6 | 512 | 1450 | 1544 | 1667 | 0 | 63.2 | 20 | <= 500 ms | No |
| `f` | Workflow writes (10 writers + 40 readers) & 10-way 409 contention | 1289 | 43 | 735 | 1199.4 | 3437 | 3580 | 0 | 63.2 | 19 | <= 800 ms | No |
| `g` | Reads during 50 MB CSV upload | 1619 | 54 | 623 | 1263 | 1308 | 1382 | 0 | 63.2 | 19 | <= 1000 ms | No |
| `h` | Reads during 393k reconciliation run | 1545 | 51.5 | 640 | 1382 | 1500 | 1632 | 0 | 63.2 | 19 | <= 1000 ms | No |

## Notes & Contention Details

- **Scenario `f`:** writeCount=338, writeP95=1199.4ms, writeErrors=0, contention(ok=1, 409=9)
- **Scenario `g`:** uploadSizeMb=50.0, uploadMs=1224
- **Scenario `h`:** runId=99165fda-d2cc-42a3-a451-e0fa2e12e597, elapsedDuringLoadMs=31132

## Connection Pool Sizing (`DB_POOL_MAX`)

- `DB_POOL_MAX` (default `10`, configurable `1..100`) bounds the `pg.Pool` size per process.
- **Single-machine deployment recommendation:**
  - **API process:** `DB_POOL_MAX=10` (handles 50 concurrent HTTP requests cleanly without saturating Postgres).
  - **Worker process:** `DB_POOL_MAX=4` (sufficient for `WORKER_CONCURRENCY=2` plus `pg-boss` polling).
  - **AI service:** `0` Postgres connections (communicates only via `/api/v1/orgs/:orgId/ai-tools/*` HTTP endpoints).
  - Total peak connections remain well below PostgreSQL default `max_connections=100`, preventing pool starvation between API, worker, and AI-tool calls.

