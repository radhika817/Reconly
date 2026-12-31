# Reconly Operations Runbook (Single-Machine Deployment)

## 1. Deploy with Docker Compose (Production-Style Single Machine)

1. Generate `.env.prod` (`0600`): `npm run deploy:gen-env` (use `--origin http://localhost:8080` for HTTP-only mode behind an external proxy).
2. Build & start (`postgres`, one-shot `migrate`, single-replica `api`, `worker`, Caddy `web`):
   `docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build`
3. Create the initial admin (never run `db:seed` in production):
   run `npm run deploy:create-admin` inside the `migrate` (`tools` stage) container with `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ORG_NAME`, and `MIGRATION_DATABASE_URL`.
4. Verify with `npm run deploy:smoke -- https://localhost:8443 --insecure` (or `NODE_EXTRA_CA_CERTS` pointing to Caddy's local root CA in `caddy_data`).
5. Back up `pgdata` (via `backup:create` in `tools`) and `storage` (`--with-storage`). Never run `down -v` against production volumes.

## 2. Manual Single-Machine Start Order

1. **PostgreSQL:** `docker compose up -d postgres` (wait for `pg_isready`).
2. **Database migrations (owner role):** `npm run db:migrate && npm run db:status`.
3. **AI Service (optional, local-first):** Start `services/ai-service` (`uvicorn reconly_ai.main:get_app --factory --host 127.0.0.1 --port 8001`).
4. **Background worker (`reconly_app`):** `npm run start --workspace=@reconly/api` / `node apps/api/dist/worker.js` (refuses to start if `pgboss.version` is missing).
5. **API server (`reconly_app`):** `node apps/api/dist/server.js`.
6. **Reverse proxy / Web UI:** Serve static `apps/web/dist/` with strict Phase 8 CSP headers ([security.md](./security.md)) and proxy `/api/*` to the API port.

---

## 2. Database Migrations Policy

- **Forward-only:** Never edit or delete an already-applied migration in `database/migrations/`.
- **One-release backward compatibility:** Additive columns/tables/indexes first; never drop or rename a column still read by the running API/worker until the next release.
- **Verification:** Run `npm run db:status` before and after `npm run db:migrate`.

---

## 3. Environment Variables

Secrets live in `.env` (file mode `0600`, never committed) or the host secret manager—never in source control.

| Variable | Required | Default | Purpose / Notes |
| --- | --- | --- | --- |
| `NODE_ENV` | Yes | `development` | `development`, `test`, or `production` |
| `PORT` / `WEB_PORT` | No | `4000` / `5173` | API and web dev ports |
| `DATABASE_URL` | Yes | — | `reconly_app` runtime connection string |
| `MIGRATION_DATABASE_URL` | Migrations/Backup | — | Owner connection string (never used by API/worker) |
| `DB_POOL_MAX` | No | `10` | Max `pg.Pool` connections per process (`1..100`) |
| `WEB_ORIGIN` | Yes | `http://localhost:5173` | Allowed CORS/Origin for session & CSRF checks |
| `TRUST_PROXY` | No | `false` | Set `true` behind reverse proxy |
| `SESSION_IDLE_MINUTES` | No | `30` | Sliding idle session timeout |
| `SESSION_ABSOLUTE_HOURS` | No | `12` | Absolute session lifetime |
| `RATE_LIMIT_LOGIN_MAX` / `RATE_LIMIT_GENERAL_MAX` | No | `10` / `300` | Per-IP login (15m) and general (1m) limits |
| `STORAGE_DIR` | No | `./.storage` | Private local FileStore root (`0700`) |
| `MAX_UPLOAD_BYTES` / `MAX_UPLOAD_LINES_HARD` | No | `52428800` / `400000` | CSV upload caps |
| `PREVIEW_MAX_BYTES` / `MAX_IMPORT_ROWS` | No | `1048576` / `200000` | CSV preview & validation row caps |
| `EXPORT_TTL_HOURS` / `EXPORT_MAX_ROWS` | No | `24` / `1000000` | Export retention & row cap |
| `WORKER_CONCURRENCY` / `WORKER_SHUTDOWN_SECONDS` | No | `2` / `30` | Worker concurrency & graceful drain |
| `AI_TOKEN_SECRET` | Yes | — | >=32-char HMAC secret; `local-dev` forbidden in prod |
| `AI_TOKEN_TTL_SECONDS` / `AI_MAX_TOOL_CALLS_PER_MESSAGE` | No | `300` / `8` | Scoped AI token TTL & tool-call cap |
| `AI_SERVICE_URL` / `AI_SERVICE_TIMEOUT_SECONDS` | No | unset / `45` | Set `150` for slow local Ollama models |
| `AI_RATE_LIMIT_PER_USER_PER_MINUTE` / `AI_DAILY_TOKEN_BUDGET_PER_ORG` / `AI_MAX_PENDING_PER_USER` | No | `6` / `200000` / `1` | Per-user/org AI chat budgets |
| `AI_PROVIDER` / `AI_BASE_URL` / `AI_MODEL` / `AI_API_KEY` | AI service | `openai_compatible` / `http://localhost:11434/v1` | Local-first Ollama default; `AI_API_KEY` optional |

---

## 4. Backup & Retention Schedule

Backups write to `backups/` (`0700` dir, `0600` `.dump`, `.json` sidecar, optional `-storage.tar.gz`).

- **Linux `cron` (daily 02:30 UTC + weekly restore drill + prune to 7):**
  ```cron
  30 2 * * * cd /opt/reconly && /usr/bin/npm run backup:create -- --with-storage >> /var/log/reconly-backup.log 2>&1
  45 2 * * * cd /opt/reconly && /usr/bin/npx tsx scripts/backup/prune.ts --keep 7 --apply >> /var/log/reconly-backup.log 2>&1
  0 4 * * 0  cd /opt/reconly && /usr/bin/npm run backup:restore-test >> /var/log/reconly-restore-drill.log 2>&1
  ```
- **Windows Task Scheduler:** Schedule `npm.cmd run backup:create -- --with-storage` daily in `C:\opt\reconly` and `npx.cmd tsx scripts/backup/prune.ts --keep 7 --apply` immediately after.

---

## 5. Step-by-Step Restore Procedure

1. Stop API and worker processes so no writes occur during restore.
2. Verify the dump SHA-256 against its `.json` sidecar (`sha256sum backups/<file>.dump`).
3. Create a fresh target database as the owner role and restore via `docker compose exec -T postgres pg_restore -U reconly -d <target_db> --no-owner --role reconly < backups/<file>.dump`.
4. Verify migrations (`npm run db:status`), row counts, and `reconly_app` RLS/grants (or run `npm run backup:restore-test -- --dump backups/<file>.dump` beforehand).
5. If restoring storage files, verify the `-storage.tar.gz` SHA-256 against the sidecar and extract into `STORAGE_DIR`:
   ```bash
   tar -xzf backups/<stem>-storage.tar.gz -C "$STORAGE_DIR"
   ```
6. Start worker, API, and reverse proxy, then check `/api/v1/health`.

---

## 6. Point-in-Time Recovery (PITR) — Documented Only (Not Drilled)

> **Status:** Continuous WAL archiving is **documented only and NOT drilled** in Phase 7b. It is disabled in the default `docker-compose.yml` and provided as an opt-in override in [docker-compose.pitr.yml](../docker-compose.pitr.yml).

To enable continuous WAL archiving with the free `postgres:16-alpine` image:
1. Start Postgres with the PITR override:
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.pitr.yml up -d postgres
   ```
   This sets `wal_level=replica`, `archive_mode=on`, and `archive_command='test ! -f /var/lib/postgresql/wal_archive/%f && cp %p /var/lib/postgresql/wal_archive/%f'`.
2. Take a base backup with `pg_basebackup -D backups/base -Ft -z -P`.
3. To recover to a target timestamp, restore the base backup, place `recovery.signal` in `PGDATA`, and set `restore_command = 'cp /var/lib/postgresql/wal_archive/%f %p'` and `recovery_target_time = '2026-12-30 14:00:00 UTC'` in `postgresql.conf` before starting Postgres.

---

## 7. Cleanup Job (`maintenance.cleanup`)

- Runs automatically daily at `03:15 UTC` via `pg-boss` (`singletonKey: 'maintenance.cleanup.daily'`).
- Expires `exports` past `expires_at` (inside `withTenant`, deletes file, writes `export.expired` audit event), deletes `idempotency_keys` > 24h (`cleanup_idempotency_keys`), deletes revoked/expired `sessions` > 7d, and removes `STORAGE_DIR/tmp` and unreferenced `STORAGE_DIR/exports` files > 24h old. **`STORAGE_DIR/imports` is never touched.**
- **Run on demand:** `npx tsx scripts/dev-run-cleanup.ts`.

---

## 8. Logs & Health Endpoints

- **Logs:** API and worker emit structured JSON to stdout/stderr via Pino (`LOG_LEVEL`). Cookies, `Authorization` headers, request bodies, passwords, CSRF tokens, and `AI_TOKEN_SECRET` are redacted.
- **Health endpoints:**
  - API: `GET /api/v1/health` -> `200 { status: "ok", checks: { database: "up" } }` or `503`.
  - AI Service: `GET /healthz` -> `200 { status: "ok", provider, model, prompt_version }`.

---

## 9. Secret & Password Rotation

- **Rotating `AI_TOKEN_SECRET`:** Update `AI_TOKEN_SECRET` in `.env` and restart the API. Any in-flight AI tool tokens (max TTL `AI_TOKEN_TTL_SECONDS=300s`) will immediately fail verification (`401`) and analysts can simply re-ask their question; no data is lost.
- **Rotating session/CSRF state:** Sessions are random tokens stored as SHA-256 hashes in `sessions`. To force-invalidate all active sessions, `UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL;` as owner.
- **Rotating `reconly_app` password:**
  1. As owner: `ALTER ROLE reconly_app WITH PASSWORD '<new-password>';`
  2. Update `DATABASE_URL` in `.env` for API and worker.
  3. Restart worker and API.

---

## 10. Troubleshooting & Known Limitations

- **Stale port `5173` or `4000` (`strictPort`):** Vite and API fail fast if the port is already bound. Set `WEB_PORT=5273` and `WEB_ORIGIN=http://localhost:5273` (or stop the conflicting process) rather than disabling `strictPort`.
- **Uploads stay in `uploaded` status:** The background worker (`dev:worker` / `worker.js`) is not running. Start it and check `/api/v1/health`.
- **Cold planner statistics after bulk load:** `reconly_app` does not own tables and cannot run `ANALYZE`. Reconly avoids write-then-read-back plans in critical paths; after an out-of-band bulk load, run `ANALYZE` as the owner role.
- **`pg_dump` / `pg_restore` version mismatch (`SET transaction_timeout`):** If the host has PostgreSQL 17/18 client tools against the PG 16 container, use `docker compose exec -T postgres pg_dump` / `pg_restore` (default in `scripts/backup/`).
- **Rate limits during tests:** Raise `RATE_LIMIT_LOGIN_MAX` and `RATE_LIMIT_GENERAL_MAX` via env for test harnesses; never weaken production defaults in code.
- **In-memory rate limiters (known single-process limitation):** The 6 `express-rate-limit` HTTP limiters use per-process `MemoryStore` (`docs/security-review.md`). Before scaling horizontally across multiple API replicas, replace `MemoryStore` with a shared PostgreSQL or Redis store.

