import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.js';

describe('parseEnv', () => {
  const validAiSecret = 'test-ai-token-secret-minimum-32-characters-long';

  it('parses valid environment variables and applies defaults', () => {
    const env = parseEnv({
      DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
      AI_TOKEN_SECRET: validAiSecret,
    });

    expect(env).toEqual({
      NODE_ENV: 'development',
      PORT: 4000,
      DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
      DB_POOL_MAX: 10,
      LOG_LEVEL: 'info',
      WEB_ORIGIN: 'http://localhost:5173',
      SESSION_IDLE_MINUTES: 30,
      SESSION_ABSOLUTE_HOURS: 12,
      TRUST_PROXY: false,
      RATE_LIMIT_LOGIN_MAX: 10,
      RATE_LIMIT_GENERAL_MAX: 300,
      WORKER_CONCURRENCY: 2,
      WORKER_SHUTDOWN_SECONDS: 30,
      ENABLE_SYSTEM_TEST_JOBS: false,
      STORAGE_DIR: path.resolve('./.storage'),
      MAX_UPLOAD_BYTES: 52_428_800,
      MAX_UPLOAD_LINES_HARD: 400_000,
      PREVIEW_MAX_BYTES: 1_048_576,
      MAX_IMPORT_ROWS: 200_000,
      EXPORT_TTL_HOURS: 24,
      EXPORT_MAX_ROWS: 1_000_000,
      AI_TOKEN_SECRET: validAiSecret,
      AI_TOKEN_TTL_SECONDS: 300,
      AI_MAX_TOOL_CALLS_PER_MESSAGE: 8,
      AI_SERVICE_URL: undefined,
      AI_SERVICE_TIMEOUT_SECONDS: 45,
      AI_RATE_LIMIT_PER_USER_PER_MINUTE: 6,
      AI_DAILY_TOKEN_BUDGET_PER_ORG: 200_000,
      AI_MAX_PENDING_PER_USER: 1,
    });
  });

  it('validates AI_TOKEN_SECRET minimum length and AI tool limits', () => {
    expect(() =>
      parseEnv({
        DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
        AI_TOKEN_SECRET: 'too-short',
      }),
    ).toThrow(/AI_TOKEN_SECRET/);

    expect(() =>
      parseEnv({
        DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
        AI_TOKEN_SECRET: 'local-dev-only-ai-token-secret-minimum-32-chars',
        NODE_ENV: 'production',
      }),
    ).toThrow(/AI_TOKEN_SECRET/);

    expect(() =>
      parseEnv({
        DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
        AI_TOKEN_SECRET: 'something-with-local-dev-in-production-32chars',
        NODE_ENV: 'production',
      }),
    ).toThrow(/AI_TOKEN_SECRET/);

    const env = parseEnv({
      DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
      AI_TOKEN_SECRET: validAiSecret,
      AI_TOKEN_TTL_SECONDS: '120',
      AI_MAX_TOOL_CALLS_PER_MESSAGE: '12',
      RATE_LIMIT_GENERAL_MAX: '5000',
      AI_SERVICE_URL: 'http://localhost:8001/',
      AI_SERVICE_TIMEOUT_SECONDS: '60',
      AI_RATE_LIMIT_PER_USER_PER_MINUTE: '10',
      AI_DAILY_TOKEN_BUDGET_PER_ORG: '500000',
      AI_MAX_PENDING_PER_USER: '2',
    });
    expect(env.AI_TOKEN_TTL_SECONDS).toBe(120);
    expect(env.AI_MAX_TOOL_CALLS_PER_MESSAGE).toBe(12);
    expect(env.RATE_LIMIT_GENERAL_MAX).toBe(5000);
    expect(env.AI_SERVICE_URL).toBe('http://localhost:8001');
    expect(env.AI_SERVICE_TIMEOUT_SECONDS).toBe(60);
    expect(env.AI_RATE_LIMIT_PER_USER_PER_MINUTE).toBe(10);
    expect(env.AI_DAILY_TOKEN_BUDGET_PER_ORG).toBe(500000);
    expect(env.AI_MAX_PENDING_PER_USER).toBe(2);

    expect(() =>
      parseEnv({
        DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
        AI_TOKEN_SECRET: validAiSecret,
        RATE_LIMIT_GENERAL_MAX: '0',
      }),
    ).toThrow(/RATE_LIMIT_GENERAL_MAX/);
  });

  it('parses upload limits and resolves STORAGE_DIR to an absolute path', () => {
    const env = parseEnv({
      DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
      AI_TOKEN_SECRET: validAiSecret,
      STORAGE_DIR: './tmp-test-storage',
      MAX_UPLOAD_BYTES: '1024',
      MAX_UPLOAD_LINES_HARD: '50',
      PREVIEW_MAX_BYTES: '2048',
      MAX_IMPORT_ROWS: '500',
    });
    expect(path.isAbsolute(env.STORAGE_DIR)).toBe(true);
    expect(env.MAX_UPLOAD_BYTES).toBe(1024);
    expect(env.MAX_UPLOAD_LINES_HARD).toBe(50);
    expect(env.PREVIEW_MAX_BYTES).toBe(2048);
    expect(env.MAX_IMPORT_ROWS).toBe(500);

    expect(() =>
      parseEnv({
        DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
        PREVIEW_MAX_BYTES: '10',
      }),
    ).toThrow(/PREVIEW_MAX_BYTES/);

    expect(() =>
      parseEnv({
        DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
        MAX_UPLOAD_BYTES: '0',
      }),
    ).toThrow(/MAX_UPLOAD_BYTES/);
  });

  it('parses worker env variables and rejects out-of-range values', () => {
    const env = parseEnv({
      DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
      AI_TOKEN_SECRET: validAiSecret,
      WORKER_CONCURRENCY: '4',
      WORKER_SHUTDOWN_SECONDS: '45',
      ENABLE_SYSTEM_TEST_JOBS: 'true',
    });
    expect(env.WORKER_CONCURRENCY).toBe(4);
    expect(env.WORKER_SHUTDOWN_SECONDS).toBe(45);
    expect(env.ENABLE_SYSTEM_TEST_JOBS).toBe(true);

    expect(() =>
      parseEnv({
        DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
        WORKER_CONCURRENCY: '0',
      }),
    ).toThrow(/WORKER_CONCURRENCY/);

    expect(() =>
      parseEnv({
        DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
        WORKER_SHUTDOWN_SECONDS: '0',
      }),
    ).toThrow(/WORKER_SHUTDOWN_SECONDS/);
  });

  it('allows overriding RATE_LIMIT_LOGIN_MAX and rejects non-positive values', () => {
    const env = parseEnv({
      DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
      AI_TOKEN_SECRET: validAiSecret,
      RATE_LIMIT_LOGIN_MAX: '200',
    });
    expect(env.RATE_LIMIT_LOGIN_MAX).toBe(200);

    expect(() =>
      parseEnv({
        DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
        AI_TOKEN_SECRET: validAiSecret,
        RATE_LIMIT_LOGIN_MAX: '0',
      }),
    ).toThrow(/RATE_LIMIT_LOGIN_MAX/);
  });

  it('rejects missing DATABASE_URL', () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL/);
  });

  it('rejects malformed DATABASE_URL', () => {
    expect(() =>
      parseEnv({
        DATABASE_URL: 'mysql://localhost:3306/reconly',
      }),
    ).toThrow(/DATABASE_URL/);
  });

  it('rejects invalid PORT', () => {
    expect(() =>
      parseEnv({
        DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
        PORT: '99999',
      }),
    ).toThrow(/PORT/);
  });

  it('does not require MIGRATION_DATABASE_URL or APP_DB_PASSWORD for the API', () => {
    const env = parseEnv({
      DATABASE_URL: 'postgresql://reconly_app:password@localhost:5432/reconly',
      AI_TOKEN_SECRET: validAiSecret,
    });

    expect(env.DATABASE_URL).toContain('reconly_app');
  });

  it('parses EXPORT_TTL_HOURS and EXPORT_MAX_ROWS defaults and overrides', () => {
    const defaults = parseEnv({
      DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
      AI_TOKEN_SECRET: validAiSecret,
    });
    expect(defaults.EXPORT_TTL_HOURS).toBe(24);
    expect(defaults.EXPORT_MAX_ROWS).toBe(1_000_000);

    const custom = parseEnv({
      DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
      AI_TOKEN_SECRET: validAiSecret,
      EXPORT_TTL_HOURS: '48',
      EXPORT_MAX_ROWS: '50000',
    });
    expect(custom.EXPORT_TTL_HOURS).toBe(48);
    expect(custom.EXPORT_MAX_ROWS).toBe(50000);

    expect(() =>
      parseEnv({
        DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
        AI_TOKEN_SECRET: validAiSecret,
        EXPORT_TTL_HOURS: '0',
      }),
    ).toThrow(/EXPORT_TTL_HOURS/);
  });
});

