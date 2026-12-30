import { createHash } from 'node:crypto';
import {
  aiInvestigateResponseSchema,
  aiMessageItemSchema,
  aiMessagesListResponseSchema,
  askAiMessageRequestSchema,
  askAiMessageResponseSchema,
  type AiInvestigateResponse,
  type AiMessageItem,
} from '@reconly/shared';
import { Router, type RequestHandler, type Response } from 'express';
import type { Pool } from 'pg';
import { withTenant } from '../../db/tenant.js';
import { decodeTimestampCursor, encodeTimestampCursor } from '../../http/cursor.js';
import { AppError } from '../../http/errors.js';
import {
  canonicalJson,
  validateIdempotencyKey,
} from '../../http/middleware/idempotency.js';
import { mintToolToken } from '../ai-tools/ai-session.service.js';
import { writeAuditEvent } from '../audit/audit.repo.js';
import { isValidUuidParam, requirePermission } from '../auth/auth.middleware.js';
import { aiSessionRepo, type AiMessageRow } from './ai-session.repo.js';

export interface AiChatRouterDeps {
  pool: Pool;
  csrfMiddleware: RequestHandler;
  aiTokenSecret: string;
  aiTokenTtlSeconds: number;
  aiServiceUrl?: string;
  aiServiceTimeoutSeconds: number;
  aiRateLimitPerUserPerMinute: number;
  aiDailyTokenBudgetPerOrg: number;
  aiMaxPendingPerUser: number;
  now?: () => Date;
}

function mapMessageRow(row: AiMessageRow): AiMessageItem {
  const parsedStructured = row.structured
    ? aiInvestigateResponseSchema.safeParse(row.structured)
    : null;
  return aiMessageItemSchema.parse({
    id: row.id,
    sessionId: row.session_id,
    role: row.role,
    status: row.status,
    content: row.content,
    structured: parsedStructured?.success ? parsedStructured.data : null,
    model: row.model,
    promptVersion: row.prompt_version,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    latencyMs: row.latency_ms,
    failureCode: row.failure_code,
    createdAt: row.created_at.toISOString(),
    completedAt: row.completed_at ? row.completed_at.toISOString() : null,
  });
}

function writeSseEvent(res: Response, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function buildInvalidResponseFallback(
  rawLatencyMs: number,
  model = 'unknown',
  promptVersion = 'v1',
): AiInvestigateResponse {
  return {
    status: 'insufficient_evidence',
    answer: {
      summary: 'The assistant could not support an answer with the evidence available.',
      findings: [],
      possible_causes: [],
      next_steps: [
        'Inspect the exception records and rule explanation directly in the workspace.',
      ],
      draft_note: '',
      limitations: ['Response failed server-side citation verification (ai_response_invalid).'],
    },
    resolved_citations: [],
    tool_calls: [],
    usage: { input_tokens: 0, output_tokens: 0 },
    model,
    prompt_version: promptVersion,
    latency_ms: Math.max(0, rawLatencyMs),
    repair_used: false,
  };
}

export function createAiChatRouter(deps: AiChatRouterDeps): Router {
  const router = Router({ mergeParams: true });
  const routeTemplate = 'POST /api/v1/orgs/:orgId/exceptions/:exceptionId/ai/messages';

  // GET /api/v1/orgs/:orgId/exceptions/:exceptionId/ai/messages
  router.get('/messages', requirePermission('ai.use'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const exceptionId = req.params.exceptionId;
      if (!isValidUuidParam(exceptionId)) {
        throw new AppError({
          status: 404,
          code: 'not_found',
          title: 'Not Found',
          detail: 'Exception not found',
        });
      }

      const rawLimit = req.query.limit ? Number(req.query.limit) : 50;
      const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 200) : 50;
      const cursor = decodeTimestampCursor(req.query.cursor);

      const result = await withTenant(deps.pool, tenant, async (client) => {
        const exists = await aiSessionRepo.exceptionExists(client, exceptionId);
        if (!exists) {
          throw new AppError({
            status: 404,
            code: 'not_found',
            title: 'Not Found',
            detail: 'Exception not found',
          });
        }
        return aiSessionRepo.listUserExceptionMessages(client, {
          orgId: tenant.orgId,
          exceptionId,
          userId: tenant.userId,
          limit,
          cursor,
        });
      });

      const hasMore = result.rows.length > limit;
      const pageRows = hasMore ? result.rows.slice(0, limit) : result.rows;
      const lastRow = pageRows[pageRows.length - 1];
      const nextCursor =
        hasMore && lastRow ? encodeTimestampCursor(lastRow.cursor_created_at, lastRow.id) : null;

      res.status(200).json(
        aiMessagesListResponseSchema.parse({
          sessionId: result.sessionId,
          items: pageRows.map(mapMessageRow),
          nextCursor,
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/orgs/:orgId/exceptions/:exceptionId/ai/messages
  router.post(
    '/messages',
    requirePermission('ai.use'),
    deps.csrfMiddleware,
    async (req, res, next) => {
      const wantsSse = (req.header('accept') ?? '').includes('text/event-stream');
      try {
        const tenant = req.tenant!;
        const exceptionId = req.params.exceptionId;
        if (!isValidUuidParam(exceptionId)) {
          throw new AppError({
            status: 404,
            code: 'not_found',
            title: 'Not Found',
            detail: 'Exception not found',
          });
        }

        const rawIdempotencyKey = req.header('idempotency-key')?.trim();
        if (rawIdempotencyKey !== undefined) {
          validateIdempotencyKey(rawIdempotencyKey);
        }

        const parsedBody = askAiMessageRequestSchema.safeParse(req.body);
        if (!parsedBody.success) {
          throw new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'AI message request failed validation',
            errors: parsedBody.error.issues.map((i) => ({
              field: i.path.join('.') || 'body',
              code: i.code,
              message: i.message,
            })),
          });
        }

        const { question, sessionId: requestedSessionId } = parsedBody.data;
        const requestHash = createHash('sha256')
          .update(canonicalJson({ exceptionId, question, sessionId: requestedSessionId ?? null }), 'utf8')
          .digest('hex');

        const prep = await withTenant(deps.pool, tenant, async (client) => {
          // 1. Check idempotency replay first (never triggers a second model call)
          if (rawIdempotencyKey !== undefined) {
            const existing = await client.query<{
              request_hash: string;
              response_status: number;
              response_body: unknown;
            }>(
              `SELECT request_hash, response_status, response_body
               FROM idempotency_keys
               WHERE org_id = $1 AND user_id = $2 AND route = $3 AND key = $4
                 AND created_at > now() - interval '24 hours'
               LIMIT 1`,
              [tenant.orgId, tenant.userId, routeTemplate, rawIdempotencyKey],
            );
            const row = existing.rows[0];
            if (row) {
              if (row.request_hash !== requestHash) {
                throw new AppError({
                  status: 422,
                  code: 'idempotency_key_reuse',
                  title: 'Unprocessable Entity',
                  detail: 'Idempotency-Key was already used with a different request payload',
                });
              }
              return {
                replayed: true as const,
                status: row.response_status,
                body: askAiMessageResponseSchema.parse(row.response_body),
              };
            }
          }

          // 2. Verify exception exists in org
          const excExists = await aiSessionRepo.exceptionExists(client, exceptionId);
          if (!excExists) {
            throw new AppError({
              status: 404,
              code: 'not_found',
              title: 'Not Found',
              detail: 'Exception not found',
            });
          }

          // 3. Recover stale pending messages (> timeout + 30s)
          await aiSessionRepo.recoverStalePendingMessages(client, {
            orgId: tenant.orgId,
            userId: tenant.userId,
            staleAfterSeconds: deps.aiServiceTimeoutSeconds + 30,
          });

          // 4. Enforce pending, rate, and daily org token budgets
          const counts = await aiSessionRepo.getBudgetAndRateCounts(client, {
            orgId: tenant.orgId,
            userId: tenant.userId,
          });
          if (counts.pendingCount >= deps.aiMaxPendingPerUser) {
            throw new AppError({
              status: 429,
              code: 'ai_rate_limited',
              title: 'Too Many Requests',
              detail: 'An investigation is already in progress. Please wait for it to finish.',
            });
          }
          if (counts.lastMinuteCount >= deps.aiRateLimitPerUserPerMinute) {
            throw new AppError({
              status: 429,
              code: 'ai_rate_limited',
              title: 'Too Many Requests',
              detail: 'AI rate limit reached. Please wait a minute before asking again.',
            });
          }
          if (counts.dailyOrgTokens >= deps.aiDailyTokenBudgetPerOrg) {
            throw new AppError({
              status: 429,
              code: 'ai_budget_exceeded',
              title: 'Too Many Requests',
              detail: 'Daily organization AI token budget has been reached.',
            });
          }

          // 5. Find or create open session
          let session = requestedSessionId
            ? await aiSessionRepo.findSessionForUser(client, {
                sessionId: requestedSessionId,
                orgId: tenant.orgId,
                userId: tenant.userId,
              })
            : await aiSessionRepo.findOpenSessionForUserException(client, {
                orgId: tenant.orgId,
                exceptionId,
                userId: tenant.userId,
              });

          if (requestedSessionId && (!session || session.exception_id !== exceptionId)) {
            throw new AppError({
              status: 404,
              code: 'not_found',
              title: 'Not Found',
              detail: 'AI session not found',
            });
          }
          if (session && session.status !== 'open') {
            throw new AppError({
              status: 409,
              code: 'session_closed',
              title: 'Conflict',
              detail: 'AI session is closed',
            });
          }

          if (!session) {
            session = await aiSessionRepo.insertSession(client, {
              orgId: tenant.orgId,
              exceptionId,
              userId: tenant.userId,
            });
            await writeAuditEvent(client, tenant, {
              action: 'ai_session.started',
              entityType: 'ai_session',
              entityId: session.id,
              after: { exceptionId },
              requestId: req.requestId,
            });
          }

          // 6. Insert user + pending assistant message + audit event (length only)
          const { userMessage, assistantMessage } =
            await aiSessionRepo.insertUserAndPendingAssistantMessages(client, {
              orgId: tenant.orgId,
              sessionId: session.id,
              userMessageText: question,
            });

          await writeAuditEvent(client, tenant, {
            action: 'ai_message.requested',
            entityType: 'ai_message',
            entityId: assistantMessage.id,
            after: {
              sessionId: session.id,
              exceptionId,
              textLength: question.length,
            },
            requestId: req.requestId,
          });

          return {
            replayed: false as const,
            sessionId: session.id,
            userMessage: mapMessageRow(userMessage),
            assistantMessageId: assistantMessage.id,
          };
        });

        if (prep.replayed) {
          if (wantsSse) {
            res.status(200);
            res.setHeader('Content-Type', 'text/event-stream');
            res.setHeader('Cache-Control', 'no-store');
            res.setHeader('X-Accel-Buffering', 'no');
            res.setHeader('Idempotent-Replayed', 'true');
            res.flushHeaders();
            writeSseEvent(res, 'started', { messageId: prep.body.assistantMessage.id });
            writeSseEvent(res, 'answer', { assistantMessage: prep.body.assistantMessage });
            res.end();
            return;
          }
          res.setHeader('Idempotent-Replayed', 'true');
          res.status(prep.status).json(prep.body);
          return;
        }

        const token = mintToolToken(
          {
            userId: tenant.userId,
            orgId: tenant.orgId,
            sessionId: prep.sessionId,
            messageId: prep.assistantMessageId,
            exceptionId,
          },
          deps.aiTokenSecret,
          deps.aiTokenTtlSeconds,
          deps.now,
        );

        let clientDisconnected = false;
        let workingTimer: NodeJS.Timeout | null = null;
        const startedAtMs = Date.now();

        if (wantsSse) {
          res.status(200);
          res.setHeader('Content-Type', 'text/event-stream');
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('X-Accel-Buffering', 'no');
          res.setHeader('Connection', 'keep-alive');
          res.flushHeaders();

          writeSseEvent(res, 'started', { messageId: prep.assistantMessageId });

          req.on('close', () => {
            clientDisconnected = true;
            if (workingTimer) {
              clearInterval(workingTimer);
              workingTimer = null;
            }
          });

          workingTimer = setInterval(() => {
            if (clientDisconnected) return;
            const elapsedSeconds = Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000));
            writeSseEvent(res, 'working', { elapsedSeconds });
          }, 2000);
        }

        const stopWorkingTimer = () => {
          if (workingTimer) {
            clearInterval(workingTimer);
            workingTimer = null;
          }
        };

        if (!deps.aiServiceUrl) {
          stopWorkingTimer();
          await withTenant(deps.pool, tenant, (client) =>
            aiSessionRepo.failAssistantMessage(client, {
              orgId: tenant.orgId,
              messageId: prep.assistantMessageId,
              failureCode: 'ai_unavailable',
              latencyMs: Date.now() - startedAtMs,
            }),
          );

          if (wantsSse) {
            if (!clientDisconnected) {
              writeSseEvent(res, 'error', {
                code: 'ai_unavailable',
                message: 'AI investigation service is not configured',
                requestId: req.requestId,
              });
              res.end();
            }
            return;
          }

          throw new AppError({
            status: 503,
            code: 'ai_unavailable',
            title: 'Service Unavailable',
            detail: 'AI investigation service is unavailable',
          });
        }

        let serviceJson: unknown = null;
        let serviceOk = false;
        let timedOut = false;

        try {
          const resp = await fetch(`${deps.aiServiceUrl}/v1/investigate`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Request-Id': req.requestId,
            },
            body: JSON.stringify({
              exception_id: exceptionId,
              org_id: tenant.orgId,
              message_id: prep.assistantMessageId,
              token,
              question,
            }),
            signal: AbortSignal.timeout(deps.aiServiceTimeoutSeconds * 1000),
          });
          if (resp.ok) {
            serviceJson = await resp.json();
            serviceOk = true;
          }
        } catch (err) {
          if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
            timedOut = true;
          }
        } finally {
          stopWorkingTimer();
        }

        if (!serviceOk) {
          const failureCode = timedOut ? 'ai_service_timeout' : 'ai_unavailable';
          await withTenant(deps.pool, tenant, (client) =>
            aiSessionRepo.failAssistantMessage(client, {
              orgId: tenant.orgId,
              messageId: prep.assistantMessageId,
              failureCode,
              latencyMs: Date.now() - startedAtMs,
            }),
          );

          if (wantsSse) {
            if (!clientDisconnected) {
              writeSseEvent(res, 'error', {
                code: 'ai_unavailable',
                message: 'The assistant is unavailable right now. Everything else keeps working.',
                requestId: req.requestId,
              });
              res.end();
            }
            return;
          }

          throw new AppError({
            status: 503,
            code: 'ai_unavailable',
            title: 'Service Unavailable',
            detail: 'The assistant is unavailable right now. Everything else keeps working.',
          });
        }

        // Defense-in-depth validation: schema + ai_tool_calls verification
        const parsedService = aiInvestigateResponseSchema.safeParse(serviceJson);
        const finalAssistant = await withTenant(deps.pool, tenant, async (client) => {
          let citationsValid = false;
          if (parsedService.success) {
            const validIds = await aiSessionRepo.getValidToolCallIdsForMessage(client, {
              orgId: tenant.orgId,
              messageId: prep.assistantMessageId,
            });
            citationsValid = true;
            for (const f of parsedService.data.answer.findings) {
              for (const ev of f.evidence) {
                if (!validIds.has(ev.tool_call_id)) {
                  citationsValid = false;
                  break;
                }
              }
              if (!citationsValid) break;
            }
            if (citationsValid) {
              for (const rc of parsedService.data.resolved_citations) {
                if (!validIds.has(rc.tool_call_id)) {
                  citationsValid = false;
                  break;
                }
              }
            }
          }

          if (!parsedService.success || !citationsValid) {
            const fallback = buildInvalidResponseFallback(
              Date.now() - startedAtMs,
              parsedService.success ? parsedService.data.model : 'unknown',
              parsedService.success ? parsedService.data.prompt_version : 'v1',
            );
            await aiSessionRepo.failAssistantMessage(client, {
              orgId: tenant.orgId,
              messageId: prep.assistantMessageId,
              failureCode: 'ai_response_invalid',
              structured: fallback as unknown as Record<string, unknown>,
              latencyMs: Date.now() - startedAtMs,
            });
          } else {
            const d = parsedService.data;
            await aiSessionRepo.completeAssistantMessage(client, {
              orgId: tenant.orgId,
              messageId: prep.assistantMessageId,
              content: d.answer.summary,
              structured: d as unknown as Record<string, unknown>,
              model: d.model,
              promptVersion: d.prompt_version,
              inputTokens: d.usage.input_tokens,
              outputTokens: d.usage.output_tokens,
              latencyMs: d.latency_ms,
            });
          }

          const updated = await aiSessionRepo.findMessageById(client, {
            orgId: tenant.orgId,
            messageId: prep.assistantMessageId,
          });
          const responsePayload = askAiMessageResponseSchema.parse({
            userMessage: prep.userMessage,
            assistantMessage: mapMessageRow(updated!),
          });

          if (rawIdempotencyKey !== undefined) {
            await client.query(
              `INSERT INTO idempotency_keys (org_id, user_id, route, key, request_hash, response_status, response_body)
               VALUES ($1, $2, $3, $4, $5, 200, $6::jsonb)
               ON CONFLICT (org_id, user_id, route, key) DO NOTHING`,
              [
                tenant.orgId,
                tenant.userId,
                routeTemplate,
                rawIdempotencyKey,
                requestHash,
                JSON.stringify(responsePayload),
              ],
            );
          }

          return responsePayload;
        });

        if (wantsSse) {
          if (!clientDisconnected) {
            writeSseEvent(res, 'answer', { assistantMessage: finalAssistant.assistantMessage });
            res.end();
          }
          return;
        }

        res.status(200).json(finalAssistant);
      } catch (err) {
        if (res.headersSent) {
          if (!res.writableEnded) {
            res.end();
          }
          return;
        }
        next(err);
      }
    },
  );

  return router;
}
