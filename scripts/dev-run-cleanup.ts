import 'dotenv/config';
import { loadEnv } from '../apps/api/src/config/env.js';
import { createPool } from '../apps/api/src/db/pool.js';
import { createLogger } from '../apps/api/src/http/logger.js';
import { runMaintenanceCleanup } from '../apps/api/src/modules/jobs/cleanup.job.js';
import { LocalFileStore } from '../apps/api/src/storage/file-store.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const logger = createLogger(env.LOG_LEVEL);
  const pool = createPool(env.DATABASE_URL);
  const fileStore = new LocalFileStore(env.STORAGE_DIR);

  try {
    const summary = await runMaintenanceCleanup({ pool, fileStore, logger });
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
