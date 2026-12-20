import express, { type Express } from 'express';
import helmet from 'helmet';
import type { Logger } from 'pino';
import type { DbHealthCheck } from '../db/pool.js';
import { createHealthRouter } from '../modules/health/health.router.js';
import { errorHandler, notFoundHandler } from './errors.js';
import { createLogger } from './logger.js';
import { requestIdMiddleware } from './middleware/request-id.js';

export interface AppDependencies {
  checkDb: DbHealthCheck;
  logger?: Logger;
  version?: string;
}

export function createApp(deps: AppDependencies): Express {
  const app = express();
  const logger = deps.logger ?? createLogger('silent');
  const version = deps.version ?? '0.1.0';

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(express.json({ limit: '100kb' }));
  app.use(requestIdMiddleware(logger));

  app.use('/api/v1/health', createHealthRouter({ checkDb: deps.checkDb, version }));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

