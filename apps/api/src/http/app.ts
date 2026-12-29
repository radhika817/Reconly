import cookieParser from 'cookie-parser';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import type { Pool } from 'pg';
import type { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import type { Env } from '../config/env.js';
import type { DbHealthCheck } from '../db/pool.js';
import { rejectBearerTokenOnNonAiRoutes } from '../modules/ai-tools/ai-tools.middleware.js';
import { createAuthRouter } from '../modules/auth/auth.router.js';
import { createHealthRouter } from '../modules/health/health.router.js';
import { createOrgsRouter } from '../modules/orgs/orgs.router.js';
import { LocalFileStore } from '../storage/file-store.js';
import { AppError, errorHandler, notFoundHandler } from './errors.js';
import { createLogger } from './logger.js';
import { requestIdMiddleware } from './middleware/request-id.js';

export const GENERAL_RATE_LIMIT_MAX = 300;
export const GENERAL_RATE_LIMIT_WINDOW_MS = 60_000;
export const LOGIN_RATE_LIMIT_MAX = 10;
export const LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60_000;

export interface AppDependencies {
  checkDb: DbHealthCheck;
  pool?: Pool;
  boss?: PgBoss;
  env?: Pick<
    Env,
    | 'NODE_ENV'
    | 'WEB_ORIGIN'
    | 'SESSION_IDLE_MINUTES'
    | 'SESSION_ABSOLUTE_HOURS'
    | 'TRUST_PROXY'
  > & {
    RATE_LIMIT_LOGIN_MAX?: number;
    RATE_LIMIT_GENERAL_MAX?: number;
    STORAGE_DIR?: string;
    MAX_UPLOAD_BYTES?: number;
    MAX_UPLOAD_LINES_HARD?: number;
    AI_TOKEN_SECRET?: string;
    AI_TOKEN_TTL_SECONDS?: number;
    AI_MAX_TOOL_CALLS_PER_MESSAGE?: number;
    AI_SERVICE_URL?: string;
    AI_SERVICE_TIMEOUT_SECONDS?: number;
    AI_RATE_LIMIT_PER_USER_PER_MINUTE?: number;
    AI_DAILY_TOKEN_BUDGET_PER_ORG?: number;
    AI_MAX_PENDING_PER_USER?: number;
  };
  logger?: Logger;
  version?: string;
  disableIpRateLimit?: boolean;
  now?: () => Date;
  mountTestRoutes?: (app: Express) => void;
}

const noopMiddleware = (_req: Request, _res: Response, next: NextFunction): void => {
  next();
};

export function createApp(deps: AppDependencies): Express {
  const app = express();
  const logger = deps.logger ?? createLogger('silent');
  const version = deps.version ?? '0.1.0';
  const env = deps.env ?? {
    NODE_ENV: 'test',
    WEB_ORIGIN: 'http://localhost:5173',
    SESSION_IDLE_MINUTES: 30,
    SESSION_ABSOLUTE_HOURS: 12,
    TRUST_PROXY: false,
    RATE_LIMIT_LOGIN_MAX: LOGIN_RATE_LIMIT_MAX,
  };
  const loginRateLimitMax = env.RATE_LIMIT_LOGIN_MAX ?? LOGIN_RATE_LIMIT_MAX;
  const generalRateLimitMax = env.RATE_LIMIT_GENERAL_MAX ?? GENERAL_RATE_LIMIT_MAX;
  const fileStore = new LocalFileStore(env.STORAGE_DIR ?? './.storage');
  const maxUploadBytes = env.MAX_UPLOAD_BYTES ?? 52_428_800;
  const maxUploadLinesHard = env.MAX_UPLOAD_LINES_HARD ?? 400_000;
  const aiTokenSecret =
    env.AI_TOKEN_SECRET ??
    process.env.AI_TOKEN_SECRET ??
    'test-ai-token-secret-minimum-32-chars-long';
  const maxToolCallsPerMessage = env.AI_MAX_TOOL_CALLS_PER_MESSAGE ?? 8;

  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY);
  app.use(helmet());
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());
  app.use(requestIdMiddleware(logger));

  const generalLimiter = deps.disableIpRateLimit
    ? noopMiddleware
    : rateLimit({
      windowMs: GENERAL_RATE_LIMIT_WINDOW_MS,
      limit: generalRateLimitMax,
      standardHeaders: true,
      legacyHeaders: false,
      handler: (_req, _res, next) => {
        next(
          new AppError({
            status: 429,
            code: 'too_many_attempts',
            title: 'Too Many Requests',
            detail: 'Rate limit exceeded. Please try again shortly.',
          }),
        );
      },
    });

  const loginLimiter = deps.disableIpRateLimit
    ? noopMiddleware
    : rateLimit({
      windowMs: LOGIN_RATE_LIMIT_WINDOW_MS,
      limit: loginRateLimitMax,
      standardHeaders: true,
      legacyHeaders: false,
      handler: (_req, _res, next) => {
        next(
          new AppError({
            status: 429,
            code: 'too_many_attempts',
            title: 'Too Many Requests',
            detail: 'Too many login requests from this IP. Please try again later.',
          }),
        );
      },
    });

  app.use('/api/v1', generalLimiter);
  app.use(rejectBearerTokenOnNonAiRoutes);
  app.use('/api/v1/health', createHealthRouter({ checkDb: deps.checkDb, version }));

  if (deps.pool) {
    app.use(
      '/api/v1',
      createAuthRouter({
        pool: deps.pool,
        isProduction: env.NODE_ENV === 'production',
        webOrigin: env.WEB_ORIGIN,
        idleMinutes: env.SESSION_IDLE_MINUTES,
        absoluteHours: env.SESSION_ABSOLUTE_HOURS,
        loginRateLimiter: loginLimiter,
        now: deps.now,
      }),
    );

    app.use(
      '/api/v1/orgs',
      createOrgsRouter({
        pool: deps.pool,
        idleMinutes: env.SESSION_IDLE_MINUTES,
        webOrigin: env.WEB_ORIGIN,
        fileStore,
        maxUploadBytes,
        maxUploadLinesHard,
        boss: deps.boss,
        disableRateLimit: deps.disableIpRateLimit,
        aiTokenSecret,
        aiTokenTtlSeconds: env.AI_TOKEN_TTL_SECONDS ?? 300,
        maxToolCallsPerMessage,
        aiServiceUrl: env.AI_SERVICE_URL,
        aiServiceTimeoutSeconds: env.AI_SERVICE_TIMEOUT_SECONDS ?? 45,
        aiRateLimitPerUserPerMinute: env.AI_RATE_LIMIT_PER_USER_PER_MINUTE ?? 6,
        aiDailyTokenBudgetPerOrg: env.AI_DAILY_TOKEN_BUDGET_PER_ORG ?? 200_000,
        aiMaxPendingPerUser: env.AI_MAX_PENDING_PER_USER ?? 1,
        now: deps.now,
      }),
    );
  }

  if (env.NODE_ENV === 'test' && deps.mountTestRoutes) {
    deps.mountTestRoutes(app);
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
