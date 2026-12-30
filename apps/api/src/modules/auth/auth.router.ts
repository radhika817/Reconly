import { loginRequestSchema, loginResponseSchema, meResponseSchema } from '@reconly/shared';
import { Router, type RequestHandler } from 'express';
import type { Pool } from 'pg';
import { AppError } from '../../http/errors.js';
import { organizationsRepo } from '../organizations/organizations.repo.js';
import {
  csrfProtection,
  requireOriginMatch,
  requireSession,
} from './auth.middleware.js';
import { authRepo } from './auth.repo.js';
import {
  getDummyPasswordHash,
  hashPassword,
  needsRehash,
  verifyPassword,
} from './password.service.js';
import {
  generateCsrfToken,
  generateSessionToken,
  getSessionCookieOptions,
  hashEmail,
  hashSessionToken,
  SESSION_COOKIE_NAME,
  truncateUserAgent,
} from './session.service.js';

export const ACCOUNT_LOCKOUT_THRESHOLD = 5;
export const ACCOUNT_LOCKOUT_WINDOW_MINUTES = 15;

export function createAuthRouter(deps: {
  pool: Pool;
  isProduction: boolean;
  webOrigin: string;
  idleMinutes: number;
  absoluteHours: number;
  loginRateLimiter: RequestHandler;
  now?: () => Date;
}): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const getNow = deps.now ?? (() => new Date());
  const sessionMiddleware = requireSession({
    pool: deps.pool,
    idleMinutes: deps.idleMinutes,
    now: getNow,
  });
  const csrfMiddleware = csrfProtection(deps.webOrigin);

  router.post(
    '/auth/login',
    deps.loginRateLimiter,
    requireOriginMatch(deps.webOrigin),
    async (req, res, next) => {
      try {
        const parsed = loginRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Request validation failed',
            errors: parsed.error.issues.map((issue) => ({
              field: issue.path.join('.') || 'body',
              message: issue.message,
            })),
          });
        }

        const email = parsed.data.email.trim().toLowerCase();
        const emailHash = hashEmail(email);
        const now = getNow();
        const windowStart = new Date(
          now.getTime() - ACCOUNT_LOCKOUT_WINDOW_MINUTES * 60_000,
        );

        const recentFailures = await authRepo.countRecentLoginFailures(
          deps.pool,
          emailHash,
          windowStart,
        );

        if (recentFailures >= ACCOUNT_LOCKOUT_THRESHOLD) {
          await authRepo.insertAuthEvent(deps.pool, {
            eventType: 'lockout',
            emailHash,
            ip: req.ip ?? null,
            requestId: req.requestId,
            reason: 'too_many_failed_attempts',
          });
          res.setHeader('Retry-After', String(ACCOUNT_LOCKOUT_WINDOW_MINUTES * 60));
          throw new AppError({
            status: 429,
            code: 'too_many_attempts',
            title: 'Too Many Requests',
            detail: 'Too many failed login attempts. Please try again later.',
          });
        }

        const user = await authRepo.findUserByEmail(deps.pool, email);
        const hashToVerify =
          user?.passwordHash ?? (await getDummyPasswordHash());
        const passwordValid = await verifyPassword(hashToVerify, parsed.data.password);

        if (!user || !user.isActive || !user.passwordHash || !passwordValid) {
          await authRepo.insertAuthEvent(deps.pool, {
            eventType: 'login_failure',
            userId: user?.id ?? null,
            emailHash,
            ip: req.ip ?? null,
            requestId: req.requestId,
            reason: !user
              ? 'unknown_user'
              : !user.isActive
                ? 'inactive_user'
                : 'invalid_password',
          });
          throw new AppError({
            status: 401,
            code: 'invalid_credentials',
            title: 'Unauthorized',
            detail: 'Invalid email or password',
          });
        }

        if (needsRehash(user.passwordHash)) {
          const upgraded = await hashPassword(parsed.data.password);
          await authRepo.updateUserPasswordHash(deps.pool, user.id, upgraded);
        }

        // Prevent session fixation by revoking any existing session presented with the request.
        const cookies = req.cookies as Record<string, unknown> | undefined;
        const existingRawToken =
          typeof cookies?.[SESSION_COOKIE_NAME] === 'string'
            ? cookies[SESSION_COOKIE_NAME]
            : null;
        if (existingRawToken) {
          await authRepo.revokeSessionByTokenHash(
            deps.pool,
            hashSessionToken(existingRawToken),
            now,
          );
        }

        const rawToken = generateSessionToken();
        const tokenHash = hashSessionToken(rawToken);
        const csrfToken = generateCsrfToken();
        const absoluteMaxAgeMs = deps.absoluteHours * 3_600_000;
        const expiresAt = new Date(now.getTime() + absoluteMaxAgeMs);

        await authRepo.createSession(deps.pool, {
          userId: user.id,
          tokenHash,
          csrfToken,
          now,
          expiresAt,
          ip: req.ip ?? null,
          userAgent: truncateUserAgent(req.header('user-agent')),
        });

        await authRepo.insertAuthEvent(deps.pool, {
          eventType: 'login_success',
          userId: user.id,
          emailHash,
          ip: req.ip ?? null,
          requestId: req.requestId,
        });

        const orgs = await organizationsRepo.listForUser(deps.pool, user.id);

        const payload = loginResponseSchema.parse({
          user: {
            id: user.id,
            email: user.email,
            displayName: user.displayName,
          },
          memberships: orgs.map((org) => ({
            orgId: org.id,
            orgName: org.name,
            role: org.role,
          })),
          csrfToken,
        });

        res.cookie(
          SESSION_COOKIE_NAME,
          rawToken,
          getSessionCookieOptions(deps.isProduction, absoluteMaxAgeMs),
        );
        res.status(200).json(payload);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/auth/logout',
    sessionMiddleware,
    csrfMiddleware,
    async (req, res, next) => {
      try {
        const auth = req.auth!;
        const now = getNow();
        await authRepo.revokeSession(deps.pool, auth.sessionId, now);
        await authRepo.insertAuthEvent(deps.pool, {
          eventType: 'logout',
          userId: auth.userId,
          ip: req.ip ?? null,
          requestId: req.requestId,
        });

        res.clearCookie(SESSION_COOKIE_NAME, getSessionCookieOptions(deps.isProduction));
        res.status(204).send();
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/me', sessionMiddleware, async (req, res, next) => {
    try {
      const auth = req.auth!;
      const orgs = await organizationsRepo.listForUser(deps.pool, auth.userId);

      const payload = meResponseSchema.parse({
        user: {
          id: auth.userId,
          email: auth.email,
          displayName: auth.displayName,
        },
        memberships: orgs.map((org) => ({
          orgId: org.id,
          orgName: org.name,
          role: org.role,
        })),
        csrfToken: auth.csrfToken,
      });

      res.status(200).json(payload);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

