import { createHmac, timingSafeEqual } from 'node:crypto';
import { aiTokenClaimsSchema, type AiTokenClaims } from '@reconly/shared';

export type AiTokenErrorCode =
  | 'malformed'
  | 'bad_signature'
  | 'expired'
  | 'wrong_version'
  | 'wrong_scope';

export type VerifyAiTokenResult =
  | { ok: true; claims: AiTokenClaims }
  | { ok: false; error: AiTokenErrorCode };

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const MIN_SECRET_LENGTH = 32;

export function assertValidAiSecret(secret: string): void {
  if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`AI_TOKEN_SECRET must be at least ${MIN_SECRET_LENGTH} characters`);
  }
}

export interface SignAiTokenInput {
  userId: string;
  orgId: string;
  sessionId: string;
  messageId: string;
  exceptionId: string;
}

export function signAiToken(
  input: SignAiTokenInput,
  secret: string,
  options: { ttlSeconds?: number; now?: () => Date } = {},
): string {
  assertValidAiSecret(secret);
  const getNow = options.now ?? (() => new Date());
  const ttlSeconds = options.ttlSeconds ?? 300;
  const iat = Math.floor(getNow().getTime() / 1000);
  const exp = iat + ttlSeconds;

  const claims: AiTokenClaims = aiTokenClaimsSchema.parse({
    v: 1,
    userId: input.userId,
    orgId: input.orgId,
    sessionId: input.sessionId,
    messageId: input.messageId,
    exceptionId: input.exceptionId,
    scope: 'ai:read',
    iat,
    exp,
  });

  const payloadB64 = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const sigBuf = createHmac('sha256', secret).update(payloadB64, 'utf8').digest();
  const sigB64 = sigBuf.toString('base64url');
  return `${payloadB64}.${sigB64}`;
}

export function verifyAiToken(
  token: string,
  secret: string,
  options: { now?: () => Date } = {},
): VerifyAiTokenResult {
  assertValidAiSecret(secret);
  if (typeof token !== 'string' || token.length === 0) {
    return { ok: false, error: 'malformed' };
  }

  const parts = token.split('.');
  if (parts.length !== 2) {
    return { ok: false, error: 'malformed' };
  }

  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64 || !BASE64URL_RE.test(payloadB64) || !BASE64URL_RE.test(sigB64)) {
    return { ok: false, error: 'malformed' };
  }

  const expectedSig = createHmac('sha256', secret).update(payloadB64, 'utf8').digest();
  const providedSig = Buffer.from(sigB64, 'base64url');

  if (providedSig.length !== expectedSig.length || !timingSafeEqual(providedSig, expectedSig)) {
    return { ok: false, error: 'bad_signature' };
  }

  let rawJson: unknown;
  try {
    const decoded = Buffer.from(payloadB64, 'base64url').toString('utf8');
    rawJson = JSON.parse(decoded);
  } catch {
    return { ok: false, error: 'malformed' };
  }

  if (typeof rawJson !== 'object' || rawJson === null || Array.isArray(rawJson)) {
    return { ok: false, error: 'malformed' };
  }

  const record = rawJson as Record<string, unknown>;
  if (record.v !== 1) {
    return { ok: false, error: 'wrong_version' };
  }
  if (record.scope !== 'ai:read') {
    return { ok: false, error: 'wrong_scope' };
  }

  const parsed = aiTokenClaimsSchema.safeParse(rawJson);
  if (!parsed.success) {
    return { ok: false, error: 'malformed' };
  }

  const getNow = options.now ?? (() => new Date());
  const nowSec = Math.floor(getNow().getTime() / 1000);
  if (nowSec >= parsed.data.exp) {
    return { ok: false, error: 'expired' };
  }

  return { ok: true, claims: parsed.data };
}

