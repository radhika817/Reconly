import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.js';

describe('parseEnv', () => {
  it('parses valid environment variables and applies defaults', () => {
    const env = parseEnv({
      DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
    });

    expect(env).toEqual({
      NODE_ENV: 'development',
      PORT: 4000,
      DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
      LOG_LEVEL: 'info',
      WEB_ORIGIN: 'http://localhost:5173',
      SESSION_IDLE_MINUTES: 30,
      SESSION_ABSOLUTE_HOURS: 12,
      TRUST_PROXY: false,
      RATE_LIMIT_LOGIN_MAX: 10,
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
    });
  });

  it('parses upload limits and resolves STORAGE_DIR to an absolute path', () => {
    const env = parseEnv({
      DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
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
      RATE_LIMIT_LOGIN_MAX: '200',
    });
    expect(env.RATE_LIMIT_LOGIN_MAX).toBe(200);

    expect(() =>
      parseEnv({
        DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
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
    });

    expect(env.DATABASE_URL).toContain('reconly_app');
  });

  it('parses EXPORT_TTL_HOURS and EXPORT_MAX_ROWS defaults and overrides', () => {
    const defaults = parseEnv({
      DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
    });
    expect(defaults.EXPORT_TTL_HOURS).toBe(24);
    expect(defaults.EXPORT_MAX_ROWS).toBe(1_000_000);

    const custom = parseEnv({
      DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
      EXPORT_TTL_HOURS: '48',
      EXPORT_MAX_ROWS: '50000',
    });
    expect(custom.EXPORT_TTL_HOURS).toBe(48);
    expect(custom.EXPORT_MAX_ROWS).toBe(50000);

    expect(() =>
      parseEnv({
        DATABASE_URL: 'postgresql://reconly:password@localhost:5432/reconly',
        EXPORT_TTL_HOURS: '0',
      }),
    ).toThrow(/EXPORT_TTL_HOURS/);
  });
});

