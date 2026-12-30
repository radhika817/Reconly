import 'dotenv/config';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { getTestDbConfig } from '../../apps/api/src/test/test-db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const RESULTS_DIR = path.join(REPO_ROOT, 'load/results');
const OUT_DOC = path.join(REPO_ROOT, 'docs/performance.md');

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

async function main(): Promise<void> {
  if (!fs.existsSync(RESULTS_DIR)) {
    throw new Error('No load/results directory found. Run npm run load:run first.');
  }

  const files = fs
    .readdirSync(RESULTS_DIR)
    .filter((f) => /^[a-h]-\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort();
  if (files.length === 0) {
    throw new Error('No scenario result files found in load/results.');
  }

  const latestByScenario = new Map<string, ScenarioResult>();
  for (const f of files) {
    const data = JSON.parse(fs.readFileSync(path.join(RESULTS_DIR, f), 'utf8')) as ScenarioResult;
    latestByScenario.set(data.scenario, data);
  }
  const rows = Array.from(latestByScenario.values()).sort((a, b) =>
    a.scenario.localeCompare(b.scenario),
  );

  const cpus = os.cpus();
  const cpuModel = cpus[0]?.model ?? 'unknown';
  const cores = cpus.length;
  const totalRamGb = (os.totalmem() / (1024 * 1024 * 1024)).toFixed(1);
  const nodeVer = process.version;

  let pgVersion = 'PostgreSQL 16';
  try {
    const cfg = getTestDbConfig();
    const pool = new Pool({ connectionString: cfg.ownerTestUrl });
    const r = await pool.query<{ v: string }>('SELECT version() AS v');
    pgVersion = r.rows[0]?.v.split(',')[0] ?? pgVersion;
    await pool.end();
  } catch {
    // keep default
  }

  const date = rows[0]?.date ?? new Date().toISOString().slice(0, 10);
  const lines: string[] = [
    '# Reconly Load & Performance Report',
    '',
    '## Environment & Dataset',
    '',
    '- **Note:** All measurements were collected on **one machine** running the load client (`autocannon`), API server, background worker, and PostgreSQL simultaneously.',
    `- **Date:** ${date}`,
    `- **Machine:** ${cpuModel} (${cores} cores, ${totalRamGb} GiB RAM)`,
    `- **Runtime:** Node ${nodeVer}, ${pgVersion}`,
    '- **Dataset:** 2 organizations in `reconly_test`; primary org holds **393,000 transactions** (200k gateway + 193k bank), 1 succeeded reconciliation run, and resulting exceptions; 50 concurrent real cookie/CSRF sessions.',
    '',
    '## Load Test Results (5s warm-up + 30s measured, 50 concurrent connections)',
    '',
    '| Scenario | Description | Requests | RPS | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) | Errors | Peak API RSS (MB) | Max PG Conns | Target p95 | Met? |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |',
  ];

  for (const r of rows) {
    lines.push(
      `| \`${r.scenario}\` | ${r.label} | ${r.requests} | ${r.rps} | ${r.p50Ms} | ${r.p95Ms} | ${r.p99Ms} | ${r.maxMs} | ${r.unexpectedErrors} | ${r.peakApiRssMb} | ${r.maxPgConnections} | <= ${r.targetP95Ms} ms | ${r.targetMet ? 'Yes' : 'No'} |`,
    );
  }

  lines.push('');
  lines.push('## Notes & Contention Details');
  lines.push('');
  for (const r of rows) {
    if (r.notes) {
      lines.push(`- **Scenario \`${r.scenario}\`:** ${r.notes}`);
    }
  }

  lines.push('');
  lines.push('## Connection Pool Sizing (`DB_POOL_MAX`)');
  lines.push('');
  lines.push('- `DB_POOL_MAX` (default `10`, configurable `1..100`) bounds the `pg.Pool` size per process.');
  lines.push('- **Single-machine deployment recommendation:**');
  lines.push('  - **API process:** `DB_POOL_MAX=10` (handles 50 concurrent HTTP requests cleanly without saturating Postgres).');
  lines.push('  - **Worker process:** `DB_POOL_MAX=4` (sufficient for `WORKER_CONCURRENCY=2` plus `pg-boss` polling).');
  lines.push('  - **AI service:** `0` Postgres connections (communicates only via `/api/v1/orgs/:orgId/ai-tools/*` HTTP endpoints).');
  lines.push('  - Total peak connections remain well below PostgreSQL default `max_connections=100`, preventing pool starvation between API, worker, and AI-tool calls.');
  lines.push('');

  fs.writeFileSync(OUT_DOC, `${lines.join('\n')}\n`, 'utf8');
  console.log(`Rendered ${OUT_DOC} from ${rows.length} scenarios.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

