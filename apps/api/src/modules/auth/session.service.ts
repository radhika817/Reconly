import { createHash, randomBytes } from 'node:crypto';
import type { CookieOptions } from 'express';

export const SESSION_COOKIE_NAME = 'reconly_sid';
export const MAX_USER_AGENT_LENGTH = 256;

export function generateSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function hashEmail(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

export function generateCsrfToken(): string {
  return randomBytes(32).toString('base64url');
}

export function truncateUserAgent(userAgent: string | undefined): string | null {
  if (!userAgent) {
    return null;
  }
  return userAgent.slice(0, MAX_USER_AGENT_LENGTH);
}

export function getSessionCookieOptions(isProduction: boolean, maxAgeMs?: number): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: isProduction,
    ...(maxAgeMs !== undefined ? { maxAge: maxAgeMs } : {}),
  };
}

