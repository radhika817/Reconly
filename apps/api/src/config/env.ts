import path from 'node:path';
import { z } from 'zod';

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z
    .string()
    .trim()
    .min(1, 'DATABASE_URL is required')
    .refine(
      (val) => val.startsWith('postgres://') || val.startsWith('postgresql://'),
      'DATABASE_URL must be a valid postgres:// or postgresql:// connection string',
    ),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  WEB_ORIGIN: z
    .string()
    .trim()
    .url('WEB_ORIGIN must be a valid URL')
    .default('http://localhost:5173'),
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(1).max(1440).default(30),
  SESSION_ABSOLUTE_HOURS: z.coerce.number().int().min(1).max(720).default(12),
  TRUST_PROXY: z
    .enum(['true', 'false'])
    .default('false')
    .transform((val) => val === 'true'),
  RATE_LIMIT_LOGIN_MAX: z.coerce.number().int().min(1).max(10000).default(10),
  RATE_LIMIT_GENERAL_MAX: z.coerce.number().int().min(1).max(100_000).default(300),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(2),
  WORKER_SHUTDOWN_SECONDS: z.coerce.number().int().min(1).max(300).default(30),
  ENABLE_SYSTEM_TEST_JOBS: z
    .enum(['true', 'false'])
    .default('false')
    .transform((val) => val === 'true'),
  STORAGE_DIR: z
    .string()
    .trim()
    .min(1)
    .default('./.storage')
    .transform((val) => path.resolve(val)),
  MAX_UPLOAD_BYTES: z.coerce.number().int().min(1).max(524_288_000).default(52_428_800),
  MAX_UPLOAD_LINES_HARD: z.coerce.number().int().min(1).max(5_000_000).default(400_000),
  PREVIEW_MAX_BYTES: z.coerce.number().int().min(128).max(10_485_760).default(1_048_576),
  MAX_IMPORT_ROWS: z.coerce.number().int().min(1).max(2_000_000).default(200_000),
  EXPORT_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  EXPORT_MAX_ROWS: z.coerce.number().int().min(1).max(5_000_000).default(1_000_000),
  AI_TOKEN_SECRET: z
    .string()
    .min(32, 'AI_TOKEN_SECRET must be at least 32 characters'),
  AI_TOKEN_TTL_SECONDS: z.coerce.number().int().min(10).max(3600).default(300),
  AI_MAX_TOOL_CALLS_PER_MESSAGE: z.coerce.number().int().min(1).max(50).default(8),
  AI_SERVICE_URL: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v.replace(/\/$/, '') : undefined))
    .refine(
      (v) => v === undefined || /^https?:\/\/.+/.test(v),
      'AI_SERVICE_URL must be a valid http:// or https:// URL',
    ),
  AI_SERVICE_TIMEOUT_SECONDS: z.coerce.number().int().min(1).max(300).default(45),
  AI_RATE_LIMIT_PER_USER_PER_MINUTE: z.coerce.number().int().min(1).max(1000).default(6),
  AI_DAILY_TOKEN_BUDGET_PER_ORG: z.coerce
    .number()
    .int()
    .min(1000)
    .max(50_000_000)
    .default(200_000),
  AI_MAX_PENDING_PER_USER: z.coerce.number().int().min(1).max(20).default(1),
}).superRefine((data, ctx) => {
  if (
    data.NODE_ENV === 'production' &&
    (data.AI_TOKEN_SECRET === 'local-dev-only-ai-token-secret-minimum-32-chars' ||
      data.AI_TOKEN_SECRET.includes('local-dev'))
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['AI_TOKEN_SECRET'],
      message: 'AI_TOKEN_SECRET must not use a local-dev placeholder in production',
    });
  }
});

export type Env = z.infer<typeof envSchema>;

export function parseEnv(rawEnv: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => {
        const key = issue.path.join('.') || 'env';
        return `  - ${key}: ${issue.message}`;
      })
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  return result.data;
}

export function loadEnv(): Env {
  try {
    return parseEnv(process.env);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid environment configuration';
    console.error(message);
    process.exit(1);
  }
}
