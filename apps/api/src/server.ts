import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { loadEnv } from './config/env.js';

dotenv.config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)) });
dotenv.config();
import { createDbHealthCheck, createPool } from './db/pool.js';
import { createApp } from './http/app.js';
import { createLogger } from './http/logger.js';

const env = loadEnv();
const logger = createLogger(env.LOG_LEVEL);
const pool = createPool(env.DATABASE_URL);
const checkDb = createDbHealthCheck(pool);

const app = createApp({
  checkDb,
  pool,
  env,
  logger,
  version: '0.1.0',
});

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV }, 'Reconly API listening');
});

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
    await new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
    });
    await pool.end();
    logger.info('Shutdown complete');
    process.exit(0);
  } catch (err) {
    logger.error({ err }, 'Error during shutdown');
    process.exit(1);
  }
}

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
