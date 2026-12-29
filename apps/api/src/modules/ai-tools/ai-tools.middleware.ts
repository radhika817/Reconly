import { createHash } from 'node:crypto';
import { can, roleSchema, type AiTokenClaims, type TenantContext } from '@reconly/shared';
import type { NextFunction, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Pool } from 'pg';
import { withTenant } from '../../db/tenant.js';
import { AppError } from '../../http/errors.js';
import { isValidUuidParam } from '../auth/auth.middleware.js';
import { validateAiCallState } from './ai-tools.repo.js';
import { verifyAiToken } from './token.js';

export interface AiRequestContext {
  claims: AiTokenClaims;
  tenant: TenantContext;
  toolCallCount: number;
  startedAtMs: number;
}

declare module 'express-serve-static-core' {
  interface Request {
    ai?: AiRequestContext;
  }
}

const AI_TOOLS_ROUTE_RE = /^\/api\/v1\/orgs\/[^/]+\/ai-tools(\/|$)/;

/**
 * Global guard: rejects Authorization: Bearer <token> on every non-/ai-tools route
 * with 401 unauthenticated, even if a valid session cookie is also present.
 */
export function rejectBearerTokenOnNonAiRoutes(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  const authHeader = req.header('authorization');
  if (authHeader && /^Bearer\s+/i.test(authHeader.trim()) && !AI_TOOLS_ROUTE_RE.test(req.path)) {
    next(
      new AppError({
        status: 401,
        code: 'unauthenticated',
        title: 'Unauthorized',
        detail: 'Bearer tokens are only accepted on AI tool endpoints',
      }),
    );
    return;
  }
  next();
}

export function createAiTokenRateLimiter(disableRateLimit?: boolean) {
  return rateLimit({
    windowMs: 60_000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => disableRateLimit === true,
    keyGenerator: (req) => {
      const auth = req.header('authorization') ?? '';
      return createHash('sha256').update(auth).digest('hex');
    },
    handler: (_req, _res, next) => {
      next(
        new AppError({
          status: 429,
          code: 'rate_limited',
          title: 'Too Many Requests',
          detail: 'AI tool rate limit exceeded (max 30 requests per minute)',
        }),
      );
    },
  });
}

export function requireAiToken(deps: {
  pool: Pool;
  aiTokenSecret: string;
  now?: () => Date;
}) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const startedAtMs = Date.now();
    try {
      const authHeader = req.header('authorization');
      if (!authHeader) {
        throw new AppError({
          status: 401,
          code: 'unauthenticated',
          title: 'Unauthorized',
          detail: 'Bearer token required',
        });
      }

      const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
      if (!match?.[1]) {
        throw new AppError({
          status: 401,
          code: 'unauthenticated',
          title: 'Unauthorized',
          detail: 'Malformed Authorization header',
        });
      }

      const verified = verifyAiToken(match[1], deps.aiTokenSecret, { now: deps.now });
      if (!verified.ok) {
        throw new AppError({
          status: 401,
          code: 'unauthenticated',
          title: 'Unauthorized',
          detail: `Invalid AI token (${verified.error})`,
        });
      }

      const { claims } = verified;
      const pathOrgId = req.params.orgId;
      if (!isValidUuidParam(pathOrgId) || pathOrgId !== claims.orgId) {
        throw new AppError({
          status: 404,
          code: 'not_found',
          title: 'Not Found',
          detail: 'Organization not found',
        });
      }

      const bootstrapCtx: TenantContext = {
        orgId: claims.orgId,
        userId: claims.userId,
        role: 'auditor',
      };

      const state = await withTenant(deps.pool, bootstrapCtx, (client) =>
        validateAiCallState(client, {
          orgId: claims.orgId,
          userId: claims.userId,
          sessionId: claims.sessionId,
          messageId: claims.messageId,
          exceptionId: claims.exceptionId,
        }),
      );

      if (!state.role) {
        throw new AppError({
          status: 404,
          code: 'not_found',
          title: 'Not Found',
          detail: 'Organization not found',
        });
      }

      const parsedRole = roleSchema.safeParse(state.role);
      if (!parsedRole.success || !can(parsedRole.data, 'ai.use')) {
        throw new AppError({
          status: 403,
          code: 'forbidden',
          title: 'Forbidden',
          detail: 'Insufficient permissions to use AI tools',
        });
      }

      if (!state.sessionValid || state.messageStatus === null || !state.exceptionExists) {
        throw new AppError({
          status: 404,
          code: 'not_found',
          title: 'Not Found',
          detail: 'AI session or exception not found',
        });
      }

      if (state.messageStatus !== 'pending') {
        throw new AppError({
          status: 409,
          code: 'message_not_pending',
          title: 'Conflict',
          detail: 'Assistant message is no longer pending',
        });
      }

      req.ai = {
        claims,
        tenant: {
          orgId: claims.orgId,
          userId: claims.userId,
          role: parsedRole.data,
        },
        toolCallCount: state.toolCallCount,
        startedAtMs,
      };

      next();
    } catch (err) {
      next(err);
    }
  };
}

