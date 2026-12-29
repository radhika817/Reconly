import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signAiToken, verifyAiToken } from './token.js';

const SECRET = 'test-ai-token-secret-at-least-32-chars-long';
const SAMPLE_INPUT = {
  userId: '10000000-0000-4000-8000-000000000001',
  orgId: '20000000-0000-4000-8000-000000000002',
  sessionId: '30000000-0000-4000-8000-000000000003',
  messageId: '40000000-0000-4000-8000-000000000004',
  exceptionId: '50000000-0000-4000-8000-000000000005',
};

describe('AI scoped token', () => {
  it('signs and verifies a valid token', () => {
    const now = new Date('2026-12-29T10:00:00.000Z');
    const token = signAiToken(SAMPLE_INPUT, SECRET, {
      ttlSeconds: 300,
      now: () => now,
    });

    const result = verifyAiToken(token, SECRET, {
      now: () => new Date('2026-12-29T10:04:59.000Z'),
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.claims).toEqual({
        v: 1,
        ...SAMPLE_INPUT,
        scope: 'ai:read',
        iat: Math.floor(now.getTime() / 1000),
        exp: Math.floor(now.getTime() / 1000) + 300,
      });
    }
  });

  it('rejects tampering with payload or signature', () => {
    const now = new Date('2026-12-29T10:00:00.000Z');
    const token = signAiToken(SAMPLE_INPUT, SECRET, { now: () => now });
    const [payload, sig] = token.split('.');

    // Tamper payload
    const flippedPayload =
      payload!.slice(0, -1) + (payload!.endsWith('A') ? 'B' : 'A');
    expect(verifyAiToken(`${flippedPayload}.${sig}`, SECRET, { now: () => now })).toEqual({
      ok: false,
      error: 'bad_signature',
    });

    // Tamper signature
    const flippedSig = sig!.slice(0, -1) + (sig!.endsWith('A') ? 'B' : 'A');
    expect(verifyAiToken(`${payload}.${flippedSig}`, SECRET, { now: () => now })).toEqual({
      ok: false,
      error: 'bad_signature',
    });

    // Wrong secret
    expect(
      verifyAiToken(token, 'different-ai-token-secret-at-least-32-chars', { now: () => now }),
    ).toEqual({
      ok: false,
      error: 'bad_signature',
    });
  });

  it('rejects algorithm-confusion / JWT-shaped and malformed tokens', () => {
    const now = new Date('2026-12-29T10:00:00.000Z');
    const algNoneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString(
      'base64url',
    );
    const payload = Buffer.from(
      JSON.stringify({
        v: 1,
        ...SAMPLE_INPUT,
        scope: 'ai:read',
        iat: 1798538400,
        exp: 1798538700,
      }),
    ).toString('base64url');

    expect(verifyAiToken(`${algNoneHeader}.${payload}.`, SECRET, { now: () => now })).toEqual({
      ok: false,
      error: 'malformed',
    });
    expect(verifyAiToken(`${algNoneHeader}.${payload}`, SECRET, { now: () => now })).toEqual({
      ok: false,
      error: 'bad_signature',
    });
    expect(verifyAiToken('', SECRET, { now: () => now })).toEqual({
      ok: false,
      error: 'malformed',
    });
    expect(verifyAiToken('not-two-parts', SECRET, { now: () => now })).toEqual({
      ok: false,
      error: 'malformed',
    });
  });

  it('rejects expired tokens at exact boundary with injected clock', () => {
    const issuedAt = new Date('2026-12-29T10:00:00.000Z');
    const token = signAiToken(SAMPLE_INPUT, SECRET, {
      ttlSeconds: 300,
      now: () => issuedAt,
    });

    // 1 second before expiry -> valid
    expect(
      verifyAiToken(token, SECRET, {
        now: () => new Date('2026-12-29T10:04:59.000Z'),
      }).ok,
    ).toBe(true);

    // Exact expiry second -> expired
    expect(
      verifyAiToken(token, SECRET, {
        now: () => new Date('2026-12-29T10:05:00.000Z'),
      }),
    ).toEqual({
      ok: false,
      error: 'expired',
    });
  });

  it('rejects wrong_version and wrong_scope even when validly signed', () => {
    const now = new Date('2026-12-29T10:00:00.000Z');
    const iat = Math.floor(now.getTime() / 1000);

    const signCustom = (obj: Record<string, unknown>) => {
      const p = Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
      const s = createHmac('sha256', SECRET).update(p, 'utf8').digest('base64url');
      return `${p}.${s}`;
    };

    const badVersion = signCustom({
      v: 2,
      ...SAMPLE_INPUT,
      scope: 'ai:read',
      iat,
      exp: iat + 300,
    });
    expect(verifyAiToken(badVersion, SECRET, { now: () => now })).toEqual({
      ok: false,
      error: 'wrong_version',
    });

    const badScope = signCustom({
      v: 1,
      ...SAMPLE_INPUT,
      scope: 'ai:write',
      iat,
      exp: iat + 300,
    });
    expect(verifyAiToken(badScope, SECRET, { now: () => now })).toEqual({
      ok: false,
      error: 'wrong_scope',
    });
  });
});

