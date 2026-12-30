import 'dotenv/config';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import autocannon from 'autocannon';
import { Pool } from 'pg';
import { getTestDbConfig } from '../../apps/api/src/test/test-db.js';

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to run load:run in NODE_ENV=production');
  process.exit(1);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const RESULTS_DIR = path.join(REPO_ROOT, 'load/results');
const LOAD_TEST_PASSWORD = 'LoadTestPassword123!';
const API_PORT = Number(process.env.LOAD_API_PORT ?? 4019);
const BASE_URL = `http://127.0.0.1:${API_PORT}`;
const WEB_ORIGIN = 'http://localhost:5173';

interface PreparedData {
  largeOrgId: string;
  smallOrgId: string;
  largeRunId: string;
  smallRunId: string;
  transactionCountLarge: number;
  users: Array<{ id: string; email: string; role: string }>;
  sampleRefs: string[];
  exceptionIds: string[];
}

interface SessionCreds {
  email: string;
  role: string;
  cookie: string;
  csrfToken: string;
}

interface ScenarioResult {
  scenario: string;
  label: string;
  date: string;
  requests: number;
  rps: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  errorsByStatus: Record<string, number>;
  unexpectedErrors: number;
  peakApiRssMb: number;
  maxPgConnections: number;
  targetP95Ms: number;
  targetMet: boolean;
  notes?: string;
}

async function waitForApiReady(url: string, deadlineMs: number): Promise<void> {
  while (Date.now() < deadlineMs) {
    try {
      const r = await fetch(`${url}/api/v1/health`);
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Load API (${url}) did not become ready in time`);
}

function readProcessRssMb(pid: number): number {
  try {
    const out = execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim();
    const kb = Number(out);
    return Number.isFinite(kb) ? Number((kb / 1024).toFixed(1)) : 0;
  } catch {
    return 0;
  }
}

async function login50Sessions(users: PreparedData['users']): Promise<SessionCreds[]> {
  const sessions: SessionCreds[] = [];
  for (let i = 0; i < 50; i++) {
    const u = users[i % users.length]!;
    const res = await fetch(`${BASE_URL}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: WEB_ORIGIN },
      body: JSON.stringify({ email: u.email, password: LOAD_TEST_PASSWORD }),
    });
    if (!res.ok) {
      throw new Error(`Login failed for ${u.email}: ${res.status} ${await res.text()}`);
    }
    const setCookie = res.headers.get('set-cookie') ?? '';
    const cookie = setCookie.split(';')[0] ?? '';
    const body = (await res.json()) as { csrfToken: string };
    sessions.push({ email: u.email, role: u.role, cookie, csrfToken: body.csrfToken });
  }
  return sessions;
}

function runAutocannon(opts: autocannon.Options): Promise<autocannon.Result> {
  return new Promise((resolve, reject) => {
    const instance = autocannon(opts, (err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
    autocannon.track(instance, { renderProgressBar: false, renderResultsTable: false });
  });
}

async function runWithMetrics(
  apiPid: number,
  ownerPool: Pool,
  fn: () => Promise<autocannon.Result>,
): Promise<{ result: autocannon.Result; peakApiRssMb: number; maxPgConnections: number }> {
  let peakRss = readProcessRssMb(apiPid);
  let maxPg = 0;
  const sampler = setInterval(async () => {
    const r = readProcessRssMb(apiPid);
    if (r > peakRss) peakRss = r;
    try {
      const pgRes = await ownerPool.query<{ c: number }>(
        "SELECT count(*)::int AS c FROM pg_stat_activity WHERE datname = 'reconly_test'",
      );
      const c = pgRes.rows[0]?.c ?? 0;
      if (c > maxPg) maxPg = c;
    } catch {
      // ignore
    }
  }, 500);

  try {
    const result = await fn();
    return { result, peakApiRssMb: peakRss, maxPgConnections: maxPg };
  } finally {
    clearInterval(sampler);
  }
}

function summarizeAutocannon(
  scenario: string,
  label: string,
  date: string,
  targetP95Ms: number,
  metrics: { result: autocannon.Result; peakApiRssMb: number; maxPgConnections: number },
  notes?: string,
): ScenarioResult {
  const r = metrics.result;
  const errorsByStatus: Record<string, number> = {};
  if (r.non2xx > 0) {
    errorsByStatus['non2xx'] = r.non2xx;
  }
  if (r.errors > 0) {
    errorsByStatus['network_or_timeout'] = r.errors;
  }
  const unexpectedErrors = r.non2xx + r.errors;
  return {
    scenario,
    label,
    date,
    requests: r.requests.total,
    rps: Number(r.requests.average.toFixed(1)),
    p50Ms: Number(r.latency.p50.toFixed(1)),
    p95Ms: Number((r.latency as unknown as { p97_5?: number; p99: number; p95?: number }).p95 ?? r.latency.p97_5 ?? r.latency.p99).toFixed(1) as unknown as number,
    p99Ms: Number(r.latency.p99.toFixed(1)),
    maxMs: Number(r.latency.max.toFixed(1)),
    errorsByStatus,
    unexpectedErrors,
    peakApiRssMb: metrics.peakApiRssMb,
    maxPgConnections: metrics.maxPgConnections,
    targetP95Ms,
    targetMet:
      Number((r.latency as unknown as { p97_5?: number; p99: number }).p97_5 ?? r.latency.p99) <= targetP95Ms &&
      unexpectedErrors === 0,
    notes,
  };
}

async function runScenario(
  id: string,
  label: string,
  targetP95Ms: number,
  requests: autocannon.Request[],
  connections: number,
  apiPid: number,
  ownerPool: Pool,
  date: string,
  notes?: string,
): Promise<ScenarioResult> {
  // 5s warm-up
  await runAutocannon({
    url: BASE_URL,
    connections,
    duration: 5,
    requests,
  });

  // 30s measured run
  const metrics = await runWithMetrics(apiPid, ownerPool, () =>
    runAutocannon({
      url: BASE_URL,
      connections,
      duration: 30,
      requests,
    }),
  );

  // autocannon exposes p50, p75, p90, p97_5, p99; use p97_5 as conservative upper bound for p95 if p95 is absent.
  const res = summarizeAutocannon(id, label, date, targetP95Ms, metrics, notes);
  res.p95Ms = Number(
    (
      (metrics.result.latency as unknown as { p95?: number }).p95 ??
      metrics.result.latency.p97_5 ??
      metrics.result.latency.p99
    ).toFixed(1),
  );
  res.targetMet = res.p95Ms <= targetP95Ms && res.unexpectedErrors === 0;
  return res;
}

async function main(): Promise<void> {
  const preparedPath = path.join(RESULTS_DIR, 'prepared.json');
  if (!fs.existsSync(preparedPath)) {
    throw new Error('Missing load/results/prepared.json. Run npm run load:prepare first.');
  }
  const prep = JSON.parse(fs.readFileSync(preparedPath, 'utf8')) as PreparedData;
  const onlyScenario = process.argv.includes('--scenario')
    ? process.argv[process.argv.indexOf('--scenario') + 1]
    : null;

  const cfg = getTestDbConfig();
  const ownerPool = new Pool({ connectionString: cfg.ownerTestUrl });
  const storageDir = await mkdtemp(path.join(os.tmpdir(), 'reconly-load-storage-'));
  const dateStr = new Date().toISOString().slice(0, 10);

  const envVars: Record<string, string> = {
    ...process.env,
    NODE_ENV: 'test',
    PORT: String(API_PORT),
    DATABASE_URL: cfg.appTestUrl,
    DB_POOL_MAX: process.env.DB_POOL_MAX ?? '10',
    WEB_ORIGIN,
    RATE_LIMIT_LOGIN_MAX: '5000',
    RATE_LIMIT_GENERAL_MAX: '100000',
    STORAGE_DIR: storageDir,
    MAX_UPLOAD_BYTES: String(104_857_600),
    MAX_UPLOAD_LINES_HARD: '1000000',
    MAX_IMPORT_ROWS: '500000',
    LOG_LEVEL: 'warn',
    AI_TOKEN_SECRET: 'load-test-ai-token-secret-minimum-32-chars',
  };

  const tsxBin = path.join(REPO_ROOT, 'node_modules/.bin/tsx');
  const apiProc: ChildProcess = spawn(tsxBin, ['apps/api/src/server.ts'], {
    cwd: REPO_ROOT,
    env: envVars,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const workerProc: ChildProcess = spawn(tsxBin, ['apps/api/src/worker.ts'], {
    cwd: REPO_ROOT,
    env: envVars,
    stdio: ['ignore', 'ignore', 'inherit'],
  });

  try {
    await waitForApiReady(BASE_URL, Date.now() + 30_000);
    const sessions = await login50Sessions(prep.users);
    const adminSess = sessions.find((s) => s.role === 'admin')!;
    const analystSess = sessions.find((s) => s.role === 'analyst')!;
    const headers = { Cookie: adminSess.cookie };
    const orgId = prep.largeOrgId;

    const results: ScenarioResult[] = [];
    const want = (id: string) => !onlyScenario || onlyScenario === id;

    if (want('a')) {
      results.push(
        await runScenario(
          'a',
          'Dashboard summary and trends',
          500,
          [
            { method: 'GET', path: `/api/v1/orgs/${orgId}/dashboard/summary`, headers },
            { method: 'GET', path: `/api/v1/orgs/${orgId}/dashboard/trends`, headers },
          ],
          50,
          apiProc.pid!,
          ownerPool,
          dateStr,
        ),
      );
    }

    if (want('b')) {
      const excId = prep.exceptionIds[0]!;
      results.push(
        await runScenario(
          'b',
          'Exceptions list (filtered) and detail',
          500,
          [
            {
              method: 'GET',
              path: `/api/v1/orgs/${orgId}/exceptions?status=open&limit=50`,
              headers,
            },
            { method: 'GET', path: `/api/v1/orgs/${orgId}/exceptions/${excId}`, headers },
          ],
          50,
          apiProc.pid!,
          ownerPool,
          dateStr,
        ),
      );
    }

    if (want('c')) {
      const ref = prep.sampleRefs[0]!;
      results.push(
        await runScenario(
          'c',
          'Transaction explorer (3 filter combos + reference)',
          500,
          [
            { method: 'GET', path: `/api/v1/orgs/${orgId}/transactions?limit=50`, headers },
            {
              method: 'GET',
              path: `/api/v1/orgs/${orgId}/transactions?sourceKind=gateway&limit=50`,
              headers,
            },
            {
              method: 'GET',
              path: `/api/v1/orgs/${orgId}/transactions?kind=bank_credit&currency=INR&limit=50`,
              headers,
            },
            {
              method: 'GET',
              path: `/api/v1/orgs/${orgId}/transactions?reference=${encodeURIComponent(ref)}`,
              headers,
            },
          ],
          50,
          apiProc.pid!,
          ownerPool,
          dateStr,
        ),
      );
    }

    if (want('d')) {
      results.push(
        await runScenario(
          'd',
          'Reconciliation runs list and groups',
          500,
          [
            { method: 'GET', path: `/api/v1/orgs/${orgId}/recon-runs`, headers },
            {
              method: 'GET',
              path: `/api/v1/orgs/${orgId}/recon-runs/${prep.largeRunId}/groups?limit=50`,
              headers,
            },
          ],
          50,
          apiProc.pid!,
          ownerPool,
          dateStr,
        ),
      );
    }

    if (want('e')) {
      const excId = prep.exceptionIds[0]!;
      const ref = prep.sampleRefs[0]!;
      // 40% dashboard (4), 30% exceptions (3), 20% explorer (2), 10% run groups (1)
      results.push(
        await runScenario(
          'e',
          'Mixed read workload (40/30/20/10)',
          500,
          [
            { method: 'GET', path: `/api/v1/orgs/${orgId}/dashboard/summary`, headers },
            { method: 'GET', path: `/api/v1/orgs/${orgId}/dashboard/summary`, headers },
            { method: 'GET', path: `/api/v1/orgs/${orgId}/dashboard/trends`, headers },
            { method: 'GET', path: `/api/v1/orgs/${orgId}/dashboard/summary`, headers },
            { method: 'GET', path: `/api/v1/orgs/${orgId}/exceptions?status=open&limit=50`, headers },
            { method: 'GET', path: `/api/v1/orgs/${orgId}/exceptions?status=open&limit=50`, headers },
            { method: 'GET', path: `/api/v1/orgs/${orgId}/exceptions/${excId}`, headers },
            { method: 'GET', path: `/api/v1/orgs/${orgId}/transactions?limit=50`, headers },
            {
              method: 'GET',
              path: `/api/v1/orgs/${orgId}/transactions?reference=${encodeURIComponent(ref)}`,
              headers,
            },
            {
              method: 'GET',
              path: `/api/v1/orgs/${orgId}/recon-runs/${prep.largeRunId}/groups?limit=50`,
              headers,
            },
          ],
          50,
          apiProc.pid!,
          ownerPool,
          dateStr,
        ),
      );
    }

    if (want('f')) {
      // 10 analysts writing notes on distinct exceptions (tracking versions) + 40 concurrent readers + 10-way contention check
      const writerExceptions = prep.exceptionIds.slice(10, 20);
      const versions = new Map<string, number>();
      for (const eid of writerExceptions) versions.set(eid, 1);

      let writeStop = false;
      const writeLatencies: number[] = [];
      let writeErrors = 0;

      const readerPromise = runWithMetrics(apiProc.pid!, ownerPool, () =>
        runAutocannon({
          url: BASE_URL,
          connections: 40,
          duration: 30,
          requests: [{ method: 'GET', path: `/api/v1/orgs/${orgId}/exceptions?limit=50`, headers }],
        }),
      );

      const writerLoop = async (idx: number) => {
        const eid = writerExceptions[idx]!;
        let step = 0;
        while (!writeStop) {
          step++;
          const ver = versions.get(eid) ?? 1;
          const t0 = performance.now();
          const r = await fetch(`${BASE_URL}/api/v1/orgs/${orgId}/exceptions/${eid}/notes`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: WEB_ORIGIN,
              Cookie: analystSess.cookie,
              'X-CSRF-Token': analystSess.csrfToken,
              'If-Match': String(ver),
            },
            body: JSON.stringify({ note: `Load note ${step}` }),
          });
          writeLatencies.push(performance.now() - t0);
          if (r.ok) {
            const b = (await r.json()) as { version?: number };
            versions.set(eid, b.version ?? ver + 1);
          } else {
            writeErrors++;
          }
          await new Promise((res) => setTimeout(res, 100));
        }
      };

      const writers = Array.from({ length: 10 }, (_, i) => writerLoop(i));
      const readerMetrics = await readerPromise;
      writeStop = true;
      await Promise.all(writers);

      // 10-way contention on one exception with stale If-Match=1
      const contendedEid = prep.exceptionIds[25]!;
      const contendRes = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          fetch(`${BASE_URL}/api/v1/orgs/${orgId}/exceptions/${contendedEid}/notes`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: WEB_ORIGIN,
              Cookie: analystSess.cookie,
              'X-CSRF-Token': analystSess.csrfToken,
              'If-Match': '1',
            },
            body: JSON.stringify({ note: `Contention ${i}` }),
          }),
        ),
      );
      const c200 = contendRes.filter((r) => r.ok).length;
      const c409 = contendRes.filter((r) => r.status === 409).length;

      writeLatencies.sort((a, b) => a - b);
      const wp95 = writeLatencies[Math.floor(writeLatencies.length * 0.95)] ?? 0;
      const res = summarizeAutocannon(
        'f',
        'Workflow writes (10 writers + 40 readers) & 10-way 409 contention',
        dateStr,
        800,
        readerMetrics,
        `writeCount=${writeLatencies.length}, writeP95=${wp95.toFixed(1)}ms, writeErrors=${writeErrors}, contention(ok=${c200}, 409=${c409})`,
      );
      res.p95Ms = Number(wp95.toFixed(1));
      res.unexpectedErrors += writeErrors;
      res.targetMet = wp95 <= 800 && res.unexpectedErrors === 0 && c200 === 1 && c409 === 9;
      results.push(res);
    }

    if (want('g')) {
      // Generate a 50 MB CSV file and upload while 40 connections read
      const srcRes = await fetch(`${BASE_URL}/api/v1/orgs/${orgId}/sources`, {
        headers,
      });
      const srcJson = (await srcRes.json()) as { items: Array<{ id: string; kind: string }> };
      const gwSourceId = srcJson.items.find((s) => s.kind === 'gateway')!.id;

      const line = 'PAY-LOAD-00000001,2026-03-20T10:00:00Z,100.00,2.00,0.36,97.64,INR,payment,captured,Load 50MB row\n';
      const repeats = Math.ceil((50 * 1024 * 1024) / Buffer.byteLength(line));
      const csvBuf = Buffer.from(
        'reference,occurred_at,gross,fee,tax,net,currency,kind,status,description\n' +
          line.repeat(repeats),
        'utf8',
      );

      let readMetrics: { result: autocannon.Result; peakApiRssMb: number; maxPgConnections: number } | null = null;
      const readerTask = runWithMetrics(apiProc.pid!, ownerPool, () =>
        runAutocannon({
          url: BASE_URL,
          connections: 40,
          duration: 30,
          requests: [{ method: 'GET', path: `/api/v1/orgs/${orgId}/dashboard/summary`, headers }],
        }),
      ).then((m) => {
        readMetrics = m;
      });

      const tUp = performance.now();
      const form = new FormData();
      form.append('sourceId', gwSourceId);
      form.append('file', new Blob([csvBuf], { type: 'text/csv' }), 'load-50mb.csv');
      const upRes = await fetch(`${BASE_URL}/api/v1/orgs/${orgId}/imports`, {
        method: 'POST',
        headers: {
          Origin: WEB_ORIGIN,
          Cookie: adminSess.cookie,
          'X-CSRF-Token': adminSess.csrfToken,
        },
        body: form,
      });
      const uploadMs = Math.round(performance.now() - tUp);
      if (!upRes.ok) {
        throw new Error(`50MB upload failed: ${upRes.status} ${await upRes.text()}`);
      }
      await readerTask;
      const res = summarizeAutocannon(
        'g',
        'Reads during 50 MB CSV upload',
        dateStr,
        1000,
        readMetrics!,
        `uploadSizeMb=${(csvBuf.length / (1024 * 1024)).toFixed(1)}, uploadMs=${uploadMs}`,
      );
      res.p95Ms = Number(
        (
          (readMetrics!.result.latency as unknown as { p95?: number }).p95 ??
          readMetrics!.result.latency.p97_5 ??
          readMetrics!.result.latency.p99
        ).toFixed(1),
      );
      res.targetMet = res.p95Ms <= 1000 && res.unexpectedErrors === 0;
      results.push(res);
    }

    if (want('h')) {
      // Trigger a 200k-dataset reconciliation run while 40 connections read
      const tRun = performance.now();
      const runRes = await fetch(`${BASE_URL}/api/v1/orgs/${orgId}/recon-runs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: WEB_ORIGIN,
          Cookie: adminSess.cookie,
          'X-CSRF-Token': adminSess.csrfToken,
          'Idempotency-Key': `load-run-${Date.now()}`,
        },
        body: JSON.stringify({ asOf: '2026-04-01' }),
      });
      if (!runRes.ok) {
        throw new Error(`Recon run trigger failed: ${runRes.status} ${await runRes.text()}`);
      }
      const runJson = (await runRes.json()) as { run: { id: string } };

      const readMetrics = await runWithMetrics(apiProc.pid!, ownerPool, () =>
        runAutocannon({
          url: BASE_URL,
          connections: 40,
          duration: 30,
          requests: [{ method: 'GET', path: `/api/v1/orgs/${orgId}/dashboard/summary`, headers }],
        }),
      );
      const runElapsedMs = Math.round(performance.now() - tRun);
      const res = summarizeAutocannon(
        'h',
        'Reads during 393k reconciliation run',
        dateStr,
        1000,
        readMetrics,
        `runId=${runJson.run.id}, elapsedDuringLoadMs=${runElapsedMs}`,
      );
      res.p95Ms = Number(
        (
          (readMetrics.result.latency as unknown as { p95?: number }).p95 ??
          readMetrics.result.latency.p97_5 ??
          readMetrics.result.latency.p99
        ).toFixed(1),
      );
      res.targetMet = res.p95Ms <= 1000 && res.unexpectedErrors === 0;
      results.push(res);
    }

    for (const r of results) {
      const outFile = path.join(RESULTS_DIR, `${r.scenario}-${dateStr}.json`);
      fs.writeFileSync(outFile, JSON.stringify(r, null, 2));
      console.log(
        `LOAD|${r.scenario}|rps=${r.rps}|p50=${r.p50Ms}ms|p95=${r.p95Ms}ms|p99=${r.p99Ms}ms|err=${r.unexpectedErrors}|rss=${r.peakApiRssMb}MB|pg=${r.maxPgConnections}|met=${r.targetMet}`,
      );
    }
  } finally {
    apiProc.kill('SIGTERM');
    workerProc.kill('SIGTERM');
    await ownerPool.end();
    await rm(storageDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

