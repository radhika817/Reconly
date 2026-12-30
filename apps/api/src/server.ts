import type http from 'node:http';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { loadEnv } from './config/env.js';

dotenv.config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)) });
dotenv.config();
import { createDbHealthCheck, createPool } from './db/pool.js';
import { createApp } from './http/app.js';
import { createLogger } from './http/logger.js';
import { assertQueueSchemaMigrated, createQueueClient } from './modules/jobs/jobs.queue.js';

const env = loadEnv();
const logger = createLogger(env.LOG_LEVEL);
const pool = createPool(env.DATABASE_URL, env.DB_POOL_MAX);
const checkDb = createDbHealthCheck(pool);
const boss = createQueueClient(env.DATABASE_URL);

let server: http.Server | null = null;
let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down gracefully');

  const forceTimer = setTimeout(() => {
    logger.error('Graceful shutdown timed out; forcing exit');
    process.exit(1);
  }, 10_000);
  forceTimer.unref();

  try {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((err) => {
          if (err) {
            reject(err);
            return;
          }
          resolve();
        });
      });
    }
    await boss.stop({ timeout: 5_000 }).catch(() => undefined);
    await pool.end();
    logger.info('Shutdown complete');
    process.exit(0);
  } catch (err) {
    logger.error({ err }, 'Error during shutdown');
    process.exit(1);
  }
}

async function main(): Promise<void> {
  await assertQueueSchemaMigrated(pool);
  boss.on('error', (err) => {
    logger.error({ err }, 'pg-boss error');
  });
  await boss.start();

  const app = createApp({
    checkDb,
    pool,
    boss,
    env,
    logger,
    version: '0.1.0',
  });

  server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT, env: env.NODE_ENV }, 'Reconly API listening');
    logger.info(
      {
        store: 'in-memory (express-rate-limit)',
        generalMaxPerMin: env.RATE_LIMIT_GENERAL_MAX ?? 300,
        loginMaxPer15Min: env.RATE_LIMIT_LOGIN_MAX ?? 10,
        importUploadMaxPerHour: 20,
        mappingCheckMaxPerMin: 60,
        exportCreateMaxPerHour: 20,
        aiToolsMaxPerMin: 30,
        aiChatMaxPerMinDbBacked: env.AI_RATE_LIMIT_PER_USER_PER_MINUTE ?? 6,
      },
      'Active rate limiter settings',
    );
  });
}

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

main().catch((err) => {
  logger.error({ err }, 'Failed to start Reconly API');
  process.exit(1);
});
