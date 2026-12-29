import { can, type TenantContext } from '@reconly/shared';
import type { Pool } from 'pg';
import { withTenant } from '../../db/tenant.js';
import { AppError } from '../../http/errors.js';
import { writeAuditEvent } from '../audit/audit.repo.js';
import { aiSessionRepo } from '../ai-sessions/ai-session.repo.js';
import { signAiToken } from './token.js';

function assertAiUse(ctx: TenantContext): void {
  if (!can(ctx.role, 'ai.use')) {
    throw new AppError({
      status: 403,
      code: 'forbidden',
      title: 'Forbidden',
      detail: 'You do not have permission to use the AI assistant',
    });
  }
}

export async function createAiSession(
  pool: Pool,
  ctx: TenantContext,
  exceptionId: string,
  options: { requestId?: string } = {},
): Promise<{
  id: string;
  orgId: string;
  exceptionId: string;
  userId: string;
  status: 'open' | 'closed';
  createdAt: string;
}> {
  assertAiUse(ctx);
  const requestId = options.requestId ?? 'internal';

  return withTenant(pool, ctx, async (client) => {
    const exists = await aiSessionRepo.exceptionExists(client, exceptionId);
    if (!exists) {
      throw new AppError({
        status: 404,
        code: 'not_found',
        title: 'Not Found',
        detail: 'Exception not found',
      });
    }

    const session = await aiSessionRepo.insertSession(client, {
      orgId: ctx.orgId,
      exceptionId,
      userId: ctx.userId,
    });

    await writeAuditEvent(client, ctx, {
      action: 'ai_session.started',
      entityType: 'ai_session',
      entityId: session.id,
      after: { exceptionId },
      requestId,
    });

    return {
      id: session.id,
      orgId: session.org_id,
      exceptionId: session.exception_id,
      userId: session.user_id,
      status: session.status,
      createdAt: session.created_at.toISOString(),
    };
  });
}

export async function startAssistantMessage(
  pool: Pool,
  ctx: TenantContext,
  sessionId: string,
  userMessageText: string,
  options: { requestId?: string } = {},
): Promise<{
  sessionId: string;
  exceptionId: string;
  userMessageId: string;
  assistantMessageId: string;
}> {
  assertAiUse(ctx);
  const trimmed = userMessageText.trim();
  if (trimmed.length === 0 || trimmed.length > 20_000) {
    throw new AppError({
      status: 422,
      code: 'validation_failed',
      title: 'Validation Failed',
      detail: 'Message text must be between 1 and 20,000 characters',
    });
  }

  const requestId = options.requestId ?? 'internal';

  return withTenant(pool, ctx, async (client) => {
    const session = await aiSessionRepo.findSessionForUser(client, {
      sessionId,
      orgId: ctx.orgId,
      userId: ctx.userId,
    });
    if (!session) {
      throw new AppError({
        status: 404,
        code: 'not_found',
        title: 'Not Found',
        detail: 'AI session not found',
      });
    }
    if (session.status !== 'open') {
      throw new AppError({
        status: 409,
        code: 'session_closed',
        title: 'Conflict',
        detail: 'AI session is closed',
      });
    }

    const { userMessage, assistantMessage } =
      await aiSessionRepo.insertUserAndPendingAssistantMessages(client, {
        orgId: ctx.orgId,
        sessionId,
        userMessageText: trimmed,
      });

    await writeAuditEvent(client, ctx, {
      action: 'ai_message.requested',
      entityType: 'ai_message',
      entityId: assistantMessage.id,
      after: {
        sessionId,
        exceptionId: session.exception_id,
        textLength: trimmed.length,
      },
      requestId,
    });

    return {
      sessionId: session.id,
      exceptionId: session.exception_id,
      userMessageId: userMessage.id,
      assistantMessageId: assistantMessage.id,
    };
  });
}

export function mintToolToken(
  params: {
    userId: string;
    orgId: string;
    sessionId: string;
    messageId: string;
    exceptionId: string;
  },
  secret: string,
  ttlSeconds = 300,
  now?: () => Date,
): string {
  return signAiToken(params, secret, { ttlSeconds, now });
}

export async function completeAssistantMessage(
  pool: Pool,
  ctx: TenantContext,
  params: {
    messageId: string;
    content: string;
    structured: Record<string, unknown>;
    model: string;
    promptVersion: string;
    inputTokens: number;
    outputTokens: number;
    latencyMs: number;
  },
): Promise<boolean> {
  return withTenant(pool, ctx, (client) =>
    aiSessionRepo.completeAssistantMessage(client, {
      orgId: ctx.orgId,
      ...params,
    }),
  );
}

export async function failAssistantMessage(
  pool: Pool,
  ctx: TenantContext,
  params: {
    messageId: string;
    failureCode: string;
    latencyMs?: number;
  },
): Promise<boolean> {
  return withTenant(pool, ctx, (client) =>
    aiSessionRepo.failAssistantMessage(client, {
      orgId: ctx.orgId,
      ...params,
    }),
  );
}
