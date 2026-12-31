import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { restoreRuleSetIfChanged } from './support/seed-fixtures.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '../..');
const workerPidPath = path.join(__dirname, '.artifacts/worker.pid');

dotenv.config({ path: path.join(rootDir, '.env'), override: false });

export default async function globalTeardown(): Promise<void> {
  const webPort = Number(process.env.WEB_PORT ?? 5173);
  const apiPort = Number(process.env.API_PORT ?? process.env.PORT ?? 4000);
  const webOrigin = `http://localhost:${webPort}`;
  const apiBase = `http://localhost:${apiPort}`;

  try {
    await restoreRuleSetIfChanged(apiBase, webOrigin);
  } finally {
    try {
      const pidText = await readFile(workerPidPath, 'utf8');
      const pid = Number(pidText.trim());
      if (Number.isInteger(pid) && pid > 0) {
        try {
          process.kill(-pid, 'SIGTERM');
        } catch {
          try {
            process.kill(pid, 'SIGTERM');
          } catch {
            // Process already exited
          }
        }
      }
      await rm(workerPidPath, { force: true });
    } catch {
      // No worker pid file
    }
  }
}

