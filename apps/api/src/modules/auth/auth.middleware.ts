import { timingSafeEqual } from 'node:crypto';
import { can, roleSchema, type Action, type TenantContext } from '@reconly/shared';
import type { NextFunction, Request, Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { withUser } from '../../db/tenant.js';
import { AppError } from '../../http/errors.js';
import { authRepo } from './auth.repo.js';
import { hashSessionToken, SESSION_COOKIE_NAME } from './session.service.js';

export interface AuthContext {
  userId: string;
  sessionId: string;
  csrfToken: string;
  email: string;
  displayName: string;
}

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthContext;
    tenant?: TenantContext;
  }
}

const uuidSchema = z.string().uuid();
const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const TOUCH_INTERVAL_MS = 60_000;

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

export function extractRequestOrigin(req: Request): string | null {
  const originHeader = req.header('origin');
  if (originHeader) {
    try {
      return new URL(originHeader).origin;
    } catch {
      return null;
    }
  }

  const refererHeader = req.header('referer');
  if (refererHeader) {
    try {
      return new URL(refererHeader).origin;
    } catch {
      return null;
    }
  }

  return null;
}

export function isValidUuidParam(value: unknown): value is string {
  return typeof value === 'string' && uuidSchema.safeParse(value).success;
}

export function requireOriginMatch(allowedOrigin: string) {
  const expectedOrigin = new URL(allowedOrigin).origin;
  return (req: Request, _res: Response, next: NextFunction): void => {
    const requestOrigin = extractRequestOrigin(req);
    if (!requestOrigin || !timingSafeEqualStrings(requestOrigin, expectedOrigin)) {
      next(
        new AppError({
          status: 403,
          code: 'csrf_failed',
          title: 'Forbidden',
          detail: 'Origin check failed',
        }),
      );
      return;
    }
    next();
  };
}

export function requireSession(deps: {
  pool: Pool;
  idleMinutes: number;
  now?: () => Date;
}) {
  const getNow = deps.now ?? (() => new Date());
  const idleMs = deps.idleMinutes * 60_000;

  return async function requireSessionMiddleware(
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const cookies = req.cookies as Record<string, unknown> | undefined;
      const rawToken = typeof cookies?.[SESSION_COOKIE_NAME] === 'string'
        ? cookies[SESSION_COOKIE_NAME]
        : null;

      if (!rawToken) {
        throw new AppError({
          status: 401,
          code: 'unauthenticated',
          title: 'Unauthorized',
          detail: 'Authentication required',
        });
      }

      const tokenHash = hashSessionToken(rawToken);
      const session = await authRepo.findSessionByTokenHash(deps.pool, tokenHash);
      const now = getNow();

      if (!session || session.revokedAt !== null || !session.userIsActive) {
        throw new AppError({
          status: 401,
          code: 'unauthenticated',
          title: 'Unauthorized',
          detail: 'Authentication required',
        });
      }

      const isAbsoluteExpired = now.getTime() >= session.expiresAt.getTime();
      const isIdleExpired = now.getTime() - session.lastSeenAt.getTime() > idleMs;

      if (isAbsoluteExpired || isIdleExpired) {
        await authRepo.revokeSession(deps.pool, session.id, now);
        await authRepo.insertAuthEvent(deps.pool, {
          eventType: 'session_expired',
          userId: session.userId,
          ip: req.ip ?? null,
          requestId: req.requestId,
          reason: isAbsoluteExpired ? 'absolute_expiry' : 'idle_expiry',
        });
        throw new AppError({
          status: 401,
          code: 'unauthenticated',
          title: 'Unauthorized',
          detail: 'Session expired',
        });
      }

      if (now.getTime() - session.lastSeenAt.getTime() >= TOUCH_INTERVAL_MS) {
        await authRepo.touchSession(deps.pool, session.id, now);
      }

      req.auth = {
        userId: session.userId,
        sessionId: session.id,
        csrfToken: session.csrfToken,
        email: session.userEmail,
        displayName: session.userDisplayName,
      };

      next();
    } catch (err) {
      next(err);
    }
  };
}

export function csrfProtection(allowedOrigin: string) {
  const expectedOrigin = new URL(allowedOrigin).origin;

  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!STATE_CHANGING_METHODS.has(req.method.toUpperCase())) {
      next();
      return;
    }

    const requestOrigin = extractRequestOrigin(req);
    if (!requestOrigin || !timingSafeEqualStrings(requestOrigin, expectedOrigin)) {
      next(
        new AppError({
          status: 403,
          code: 'csrf_failed',
          title: 'Forbidden',
          detail: 'Origin check failed',
        }),
      );
      return;
    }

    const headerToken = req.header('x-csrf-token');
    const sessionToken = req.auth?.csrfToken;
    if (!headerToken || !sessionToken || !timingSafeEqualStrings(headerToken, sessionToken)) {
      next(
        new AppError({
          status: 403,
          code: 'csrf_failed',
          title: 'Forbidden',
          detail: 'Invalid or missing CSRF token',
        }),
      );
      return;
    }

    next();
  };
}

export function requireOrgMembership(pool: Pool) {
  return async function requireOrgMembershipMiddleware(
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const auth = req.auth;
      if (!auth) {
        throw new AppError({
          status: 401,
          code: 'unauthenticated',
          title: 'Unauthorized',
          detail: 'Authentication required',
        });
      }

      const orgId = req.params.orgId;
      if (!isValidUuidParam(orgId)) {
        throw new AppError({
          status: 404,
          code: 'not_found',
          title: 'Not Found',
          detail: 'Organization not found',
        });
      }

      const membership = await withUser(pool, auth.userId, async (client) => {
        const res = await client.query<{ role: string }>(
          `SELECT role
           FROM memberships
           WHERE org_id = $1 AND user_id = $2`,
          [orgId, auth.userId],
        );
        return res.rows[0] ?? null;
      });

      if (!membership) {
        // Respond 404 (not 403) so organization existence is not revealed.
        throw new AppError({
          status: 404,
          code: 'not_found',
          title: 'Not Found',
          detail: 'Organization not found',
        });
      }

      const role = roleSchema.parse(membership.role);
      req.tenant = {
        userId: auth.userId,
        orgId,
        role,
      };

      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requirePermission(action: Action) {
  const middleware = function requirePermissionMiddleware(
    req: Request,
    _res: Response,
    next: NextFunction,
  ): void {
    const tenant = req.tenant;
    if (!tenant) {
      next(
        new AppError({
          status: 401,
          code: 'unauthenticated',
          title: 'Unauthorized',
          detail: 'Tenant context required',
        }),
      );
      return;
    }

    if (!can(tenant.role, action)) {
      next(
        new AppError({
          status: 403,
          code: 'forbidden',
          title: 'Forbidden',
          detail: `Missing required permission: ${action}`,
        }),
      );
      return;
    }

    next();
  };
  (middleware as { requiredPermission?: Action }).requiredPermission = action;
  return middleware;
}
