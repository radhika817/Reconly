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
    });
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
});

