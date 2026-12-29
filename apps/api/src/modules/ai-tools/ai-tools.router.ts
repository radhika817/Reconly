import {
  AI_UNTRUSTED_DATA_NOTICE,
  aiToolEnvelopeSchema,
  getExceptionDetailsArgsSchema,
  getMatchingRuleExplanationArgsSchema,
  getReconciliationRunSummaryArgsSchema,
  getRelatedTransactionsArgsSchema,
  getSourceImportSummaryArgsSchema,
  searchTransactionsArgsSchema,
  type AiToolName,
} from '@reconly/shared';
import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import type { z } from 'zod';
import { withTenant } from '../../db/tenant.js';
import { AppError } from '../../http/errors.js';
import {
  createAiTokenRateLimiter,
  requireAiToken,
} from './ai-tools.middleware.js';
import {
  queryExceptionDetails,
  queryMatchingRuleExplanation,
  queryReconciliationRunSummary,
  queryRelatedTransactions,
  querySearchTransactions,
  querySourceImportSummary,
  recordAiToolCall,
} from './ai-tools.repo.js';
import { sanitizeToolData } from './sanitize.js';

export function createAiToolsRouter(deps: {
  pool: Pool;
  aiTokenSecret: string;
  maxToolCallsPerMessage: number;
  disableRateLimit?: boolean;
  now?: () => Date;
}): Router {
  const router = Router({ mergeParams: true });
  const tokenRateLimiter = createAiTokenRateLimiter(deps.disableRateLimit);
  const authMiddleware = requireAiToken({
    pool: deps.pool,
    aiTokenSecret: deps.aiTokenSecret,
    now: deps.now,
  });

  router.use(tokenRateLimiter);
  router.use(authMiddleware);

  async function runTool<TArgs extends Record<string, unknown>, TData>(
    req: Request,
    res: Response,
    options: {
      tool: AiToolName;
      argsSchema: z.ZodType<TArgs>;
      rawArgs: unknown;
      requireMatchingExceptionId?: boolean;
      execute: (
        args: TArgs,
      ) => Promise<{ data: TData | null; rowCount: number }>;
    },
  ): Promise<void> {
    const ai = req.ai!;
    const safeArgsForLog =
      typeof options.rawArgs === 'object' && options.rawArgs !== null
        ? (options.rawArgs as Record<string, unknown>)
        : {};

    if (ai.toolCallCount >= deps.maxToolCallsPerMessage) {
      await recordAiToolCall(deps.pool, ai.tenant, {
        messageId: ai.claims.messageId,
        tool: options.tool,
        args: safeArgsForLog,
        resultSummary: { denied: true },
        status: 'denied',
        errorCode: 'tool_budget_exceeded',
        latencyMs: Date.now() - ai.startedAtMs,
      });
      throw new AppError({
        status: 429,
        code: 'tool_budget_exceeded',
        title: 'Too Many Requests',
        detail: `Tool call budget of ${deps.maxToolCallsPerMessage} per message exceeded`,
      });
    }

    const parsedArgs = options.argsSchema.safeParse(options.rawArgs);
    if (!parsedArgs.success) {
      await recordAiToolCall(deps.pool, ai.tenant, {
        messageId: ai.claims.messageId,
        tool: options.tool,
        args: safeArgsForLog,
        resultSummary: { validationErrors: parsedArgs.error.issues.length },
        status: 'error',
        errorCode: 'validation_failed',
        latencyMs: Date.now() - ai.startedAtMs,
      });
      throw new AppError({
        status: 422,
        code: 'validation_failed',
        title: 'Validation Failed',
        detail: 'Tool arguments failed validation',
        errors: parsedArgs.error.issues.map((issue) => ({
          field: issue.path.join('.') || 'query',
          code: issue.code,
          message: issue.message,
        })),
      });
    }

    if (options.requireMatchingExceptionId) {
      const requestedId = (parsedArgs.data as { exception_id?: string }).exception_id;
      if (requestedId !== ai.claims.exceptionId) {
        await recordAiToolCall(deps.pool, ai.tenant, {
          messageId: ai.claims.messageId,
          tool: options.tool,
          args: parsedArgs.data,
          resultSummary: { denied: true, reason: 'exception_scope_mismatch' },
          status: 'denied',
          errorCode: 'not_found',
          latencyMs: Date.now() - ai.startedAtMs,
        });
        throw new AppError({
          status: 404,
          code: 'not_found',
          title: 'Not Found',
          detail: 'Exception not found',
        });
      }
    }

    const result = await options.execute(parsedArgs.data);
    if (result.data === null) {
      await recordAiToolCall(deps.pool, ai.tenant, {
        messageId: ai.claims.messageId,
        tool: options.tool,
        args: parsedArgs.data,
        resultSummary: { rowCount: 0 },
        status: 'error',
        errorCode: 'not_found',
        latencyMs: Date.now() - ai.startedAtMs,
      });
      throw new AppError({
        status: 404,
        code: 'not_found',
        title: 'Not Found',
        detail: 'Resource not found',
      });
    }

    const sanitized = sanitizeToolData(result.data);
    const toolCallId = await recordAiToolCall(deps.pool, ai.tenant, {
      messageId: ai.claims.messageId,
      tool: options.tool,
      args: parsedArgs.data,
      resultSummary: {
        rowCount: result.rowCount,
        truncated: sanitized.truncated,
      },
      status: 'ok',
      errorCode: null,
      latencyMs: Date.now() - ai.startedAtMs,
    });

    res.status(200).json(
      aiToolEnvelopeSchema(
        options.argsSchema.transform(() => sanitized.data) as unknown as z.ZodType<TData>,
      )
        ? {
            toolCallId,
            tool: options.tool,
            data: sanitized.data,
            truncated: sanitized.truncated,
            notice: AI_UNTRUSTED_DATA_NOTICE,
          }
        : neverThrow(),
    );
  }

  router.get('/exceptions/:exceptionId', async (req, res, next) => {
    try {
      await runTool(req, res, {
        tool: 'get_exception_details',
        argsSchema: getExceptionDetailsArgsSchema,
        rawArgs: { exception_id: req.params.exceptionId },
        requireMatchingExceptionId: true,
        execute: async (args) => {
          const data = await withTenant(deps.pool, req.ai!.tenant, (client) =>
            queryExceptionDetails(client, args.exception_id),
          );
          return { data, rowCount: data ? 1 : 0 };
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/exceptions/:exceptionId/transactions', async (req, res, next) => {
    try {
      await runTool(req, res, {
        tool: 'get_related_transactions',
        argsSchema: getRelatedTransactionsArgsSchema,
        rawArgs: { exception_id: req.params.exceptionId },
        requireMatchingExceptionId: true,
        execute: async (args) => {
          const data = await withTenant(deps.pool, req.ai!.tenant, (client) =>
            queryRelatedTransactions(client, args.exception_id),
          );
          return { data, rowCount: data ? data.transactions.length : 0 };
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/exceptions/:exceptionId/rule-explanation', async (req, res, next) => {
    try {
      await runTool(req, res, {
        tool: 'get_matching_rule_explanation',
        argsSchema: getMatchingRuleExplanationArgsSchema,
        rawArgs: { exception_id: req.params.exceptionId },
        requireMatchingExceptionId: true,
        execute: async (args) => {
          const data = await withTenant(deps.pool, req.ai!.tenant, (client) =>
            queryMatchingRuleExplanation(client, args.exception_id),
          );
          return { data, rowCount: data ? 1 : 0 };
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/runs/:runId/summary', async (req, res, next) => {
    try {
      await runTool(req, res, {
        tool: 'get_reconciliation_run_summary',
        argsSchema: getReconciliationRunSummaryArgsSchema,
        rawArgs: { run_id: req.params.runId },
        execute: async (args) => {
          const data = await withTenant(deps.pool, req.ai!.tenant, (client) =>
            queryReconciliationRunSummary(client, args.run_id),
          );
          return { data, rowCount: data ? 1 : 0 };
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/transactions/search', async (req, res, next) => {
    try {
      await runTool(req, res, {
        tool: 'search_transactions',
        argsSchema: searchTransactionsArgsSchema,
        rawArgs: req.query,
        execute: async (args) => {
          const data = await withTenant(deps.pool, req.ai!.tenant, (client) =>
            querySearchTransactions(client, args),
          );
          return { data, rowCount: data.transactions.length };
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/imports/:batchId/summary', async (req, res, next) => {
    try {
      await runTool(req, res, {
        tool: 'get_source_import_summary',
        argsSchema: getSourceImportSummaryArgsSchema,
        rawArgs: { batch_id: req.params.batchId },
        execute: async (args) => {
          const data = await withTenant(deps.pool, req.ai!.tenant, (client) =>
            querySourceImportSummary(client, args.batch_id),
          );
          return { data, rowCount: data ? 1 : 0 };
        },
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

function neverThrow(): never {
  throw new Error('Unreachable');
}

