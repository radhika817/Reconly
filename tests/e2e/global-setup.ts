import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { seedE2eFixtures } from './support/seed-fixtures.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
const workerPidPath = path.join(__dirname, '.artifacts/worker.pid');

dotenv.config({ path: path.join(rootDir, '.env'), override: false });

async function waitForHealth(url: string, label: string, deadlineMs: number): Promise<void> {
  let lastDetail = 'no response';
  while (Date.now() < deadlineMs) {
    try {
      const res = await fetch(url);
      const text = await res.text();
      if (res.ok) {
        const parsed = JSON.parse(text) as { checks?: { database?: string } };
        if (parsed.checks?.database === 'up') {
          return;
        }
        lastDetail = `status ${res.status}, database=${String(parsed.checks?.database)}`;
      } else {
        lastDetail = `status ${res.status}: ${text.slice(0, 120)}`;
      }
    } catch (err) {
      lastDetail = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${label} (${url}) did not become ready within 60s (last: ${lastDetail})`);
}

async function waitForWebPage(url: string, deadlineMs: number): Promise<void> {
  let lastDetail = 'no response';
  while (Date.now() < deadlineMs) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        return;
      }
      lastDetail = `status ${res.status}`;
    } catch (err) {
      lastDetail = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Web UI (${url}) did not become ready within 60s (last: ${lastDetail})`);
}

export default async function globalSetup(): Promise<void> {
  const webPort = Number(process.env.WEB_PORT ?? 5173);
  const apiPort = Number(process.env.API_PORT ?? process.env.PORT ?? 4000);
  const webOrigin = `http://localhost:${webPort}`;
  const apiBase = `http://localhost:${apiPort}`;
  const apiHealthUrl = `${apiBase}/api/v1/health`;
  const proxyHealthUrl = `${webOrigin}/api/v1/health`;

  const deadlineMs = Date.now() + 60_000;
  await waitForHealth(apiHealthUrl, 'API health endpoint', deadlineMs);
  await waitForWebPage(webOrigin, deadlineMs);
  await waitForHealth(proxyHealthUrl, 'Vite proxy to API health endpoint', deadlineMs);

  // Start a dedicated worker for the E2E run so background jobs (imports, recon, exports)
  // complete even on a fresh checkout with no external worker running.
  await mkdir(path.dirname(workerPidPath), { recursive: true });
  const worker = spawn('npm', ['run', 'dev:worker'], {
    cwd: rootDir,
    env: process.env,
    stdio: 'ignore',
    detached: true,
  });
  worker.unref();
  if (worker.pid) {
    await writeFile(workerPidPath, String(worker.pid), 'utf8');
  }

  await seedE2eFixtures(apiBase, webOrigin);
}
