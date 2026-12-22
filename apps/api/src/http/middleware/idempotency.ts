import { createHash } from 'node:crypto';
import type { TenantContext } from '@reconly/shared';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Pool, PoolClient } from 'pg';
import { withTenant } from '../../db/tenant.js';
import { AppError } from '../errors.js';

declare module 'express-serve-static-core' {
  interface Request {
    txClient?: PoolClient;
  }
}

const KEY_REGEX = /^[!-~ ]{1,255}$/;

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  const entries = keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
  return `{${entries.join(',')}}`;
}

export function hashRequestBody(body: unknown): string {
  return createHash('sha256')
    .update(canonicalJson(body ?? {}), 'utf8')
    .digest('hex');
}

export function validateIdempotencyKey(rawKey: string): void {
  if (!KEY_REGEX.test(rawKey)) {
    throw new AppError({
      status: 422,
      code: 'validation_failed',
      title: 'Validation Failed',
      detail: 'Idempotency-Key must be 1 to 255 printable ASCII characters',
    });
  }
}

interface IdempotencyRow {
  request_hash: string;
  response_status: number;
  response_body: unknown;
}

export class RollbackNonStoredError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown) {
    super('Rollback non-stored 5xx response');
    this.status = status;
    this.body = body;
  }
}

export class ConcurrentIdempotencyConflictError extends Error {
  readonly key: string;
  readonly route: string;
  readonly requestHash: string;

  constructor(key: string, route: string, requestHash: string) {
    super('Concurrent idempotency key insert conflict');
    this.key = key;
    this.route = route;
    this.requestHash = requestHash;
  }
}

export interface IdempotencyOutcome<T = unknown> {
  replayed: boolean;
  status: number;
  body: T;
}

/**
 * Reusable transactional idempotency helper. Must be called inside an active
 * withTenant transaction client.
 */
export async function withIdempotency<T>(
  client: PoolClient,
  ctx: TenantContext,
  params: {
    route: string;
    key: string;
    requestHash: string;
  },
  run: () => Promise<{ status: number; body: T }>,
): Promise<IdempotencyOutcome<T>> {
  const existing = await client.query<IdempotencyRow>(
    `SELECT request_hash, response_status, response_body
     FROM idempotency_keys
     WHERE org_id = $1 AND user_id = $2 AND route = $3 AND key = $4`,
    [ctx.orgId, ctx.userId, params.route, params.key],
  );

  const row = existing.rows[0];
  if (row) {
    if (row.request_hash !== params.requestHash) {
      throw new AppError({
        status: 422,
        code: 'idempotency_key_reuse',
        title: 'Unprocessable Content',
        detail: 'Idempotency-Key was already used with a different request payload',
      });
    }
    return {
      replayed: true,
      status: row.response_status,
      body: row.response_body as T,
    };
  }

  const result = await run();
  if (result.status >= 500) {
    throw new RollbackNonStoredError(result.status, result.body);
  }

  const insertRes = await client.query<{ id: string }>(
    `INSERT INTO idempotency_keys (org_id, user_id, route, key, request_hash, response_status, response_body)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (org_id, user_id, route, key) DO NOTHING
     RETURNING id`,
    [
      ctx.orgId,
      ctx.userId,
      params.route,
      params.key,
      params.requestHash,
      result.status,
      JSON.stringify(result.body),
    ],
  );

  if (!insertRes.rows[0]) {
    throw new ConcurrentIdempotencyConflictError(
      params.key,
      params.route,
      params.requestHash,
    );
  }

  return {
    replayed: false,
    status: result.status,
    body: result.body,
  };
}

export async function resolveConcurrentIdempotencyReplay(
  pool: Pool,
  ctx: TenantContext,
  err: ConcurrentIdempotencyConflictError,
): Promise<IdempotencyOutcome | null> {
  const row = await withTenant(pool, ctx, async (client) => {
    const r = await client.query<IdempotencyRow>(
      `SELECT request_hash, response_status, response_body
       FROM idempotency_keys
       WHERE org_id = $1 AND user_id = $2 AND route = $3 AND key = $4`,
      [ctx.orgId, ctx.userId, err.route, err.key],
    );
    return r.rows[0] ?? null;
  });

  if (!row) {
    return null;
  }
  if (row.request_hash !== err.requestHash) {
    throw new AppError({
      status: 422,
      code: 'idempotency_key_reuse',
      title: 'Unprocessable Content',
      detail: 'Idempotency-Key was already used with a different request payload',
    });
  }
  return {
    replayed: true,
    status: row.response_status,
    body: row.response_body,
  };
}

export function idempotent(
  pool: Pool,
  routeTemplate: string,
  options?: { required?: boolean },
): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const rawKey = req.header('idempotency-key');
    if (rawKey === undefined) {
      if (options?.required) {
        next(
          new AppError({
            status: 422,
            code: 'validation_failed',
            title: 'Validation Failed',
            detail: 'Idempotency-Key header is required',
          }),
        );
        return;
      }
      next();
      return;
    }

    try {
      validateIdempotencyKey(rawKey);
    } catch (err) {
      next(err);
      return;
    }

    const tenant = req.tenant;
    if (!tenant) {
      next(new Error('idempotent middleware requires tenant context'));
      return;
    }

    const requestHash = hashRequestBody(req.body);

    try {
      const outcome = await withTenant(pool, tenant, async (client) => {
        return withIdempotency(
          client,
          tenant,
          { route: routeTemplate, key: rawKey, requestHash },
          async () => {
            req.txClient = client;
            const originalJson = res.json.bind(res);
            let captured: { status: number; body: unknown } | null = null;
            let resolveCapture!: () => void;
            const capturePromise = new Promise<void>((resolve) => {
              resolveCapture = resolve;
            });

            res.json = ((body: unknown) => {
              captured = { status: res.statusCode, body };
              resolveCapture();
              return res;
            }) as typeof res.json;

            try {
              next();
              await capturePromise;
            } finally {
              res.json = originalJson;
              req.txClient = undefined;
            }

            return captured!;
          },
        );
      });

      if (outcome.replayed) {
        res.setHeader('Idempotent-Replayed', 'true');
      }
      res.status(outcome.status).json(outcome.body);
    } catch (err) {
      if (err instanceof RollbackNonStoredError) {
        res.status(err.status).json(err.body);
        return;
      }
      if (err instanceof ConcurrentIdempotencyConflictError) {
        try {
          const replay = await resolveConcurrentIdempotencyReplay(pool, tenant, err);
          if (replay) {
            res.setHeader('Idempotent-Replayed', 'true');
            res.status(replay.status).json(replay.body);
            return;
          }
        } catch (lookupErr) {
          next(lookupErr);
          return;
        }
      }
      next(err);
    }
  };
}
