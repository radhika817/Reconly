import argon2 from 'argon2';
import { describe, expect, it } from 'vitest';
import { isValidUuidParam, timingSafeEqualStrings } from './auth.middleware.js';
import { hashPassword, needsRehash, verifyPassword } from './password.service.js';
import { getSessionCookieOptions } from './session.service.js';

describe('auth unit tests', () => {
  it('hashes and verifies passwords with Argon2id and detects rehash need', async () => {
    const hash = await hashPassword('CorrectHorseBatteryStaple!');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(hash, 'CorrectHorseBatteryStaple!')).toBe(true);
    expect(await verifyPassword(hash, 'WrongPassword')).toBe(false);
    expect(needsRehash(hash)).toBe(false);

    const legacyHash = await argon2.hash('legacy', {
      type: argon2.argon2id,
      memoryCost: 4096,
      timeCost: 1,
      parallelism: 1,
    });
    expect(needsRehash(legacyHash)).toBe(true);
  });

  it('sets Secure cookie flag only in production', () => {
    const devOpts = getSessionCookieOptions(false, 60_000);
    expect(devOpts).toMatchObject({
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: false,
      maxAge: 60_000,
    });

    const prodOpts = getSessionCookieOptions(true, 60_000);
    expect(prodOpts.secure).toBe(true);
  });

  it('performs constant-time string comparison for CSRF tokens', () => {
    expect(timingSafeEqualStrings('abc123', 'abc123')).toBe(true);
    expect(timingSafeEqualStrings('abc123', 'abc124')).toBe(false);
    expect(timingSafeEqualStrings('abc123', 'abc1234')).toBe(false);
  });

  it('validates orgId route parameters as UUIDs', () => {
    expect(isValidUuidParam('10000000-0000-4000-8000-000000000001')).toBe(true);
    expect(isValidUuidParam('not-a-uuid')).toBe(false);
    expect(isValidUuidParam(undefined)).toBe(false);
  });
});

