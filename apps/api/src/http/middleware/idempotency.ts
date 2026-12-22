import { createHash } from 'node:crypto';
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

interface IdempotencyRow {
  request_hash: string;
  response_status: number;
  response_body: unknown;
}

class RollbackNonStoredError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown) {
    super('Rollback non-stored 5xx response');
    this.status = status;
    this.body = body;
  }
}

class ConcurrentConflictError extends Error {
  constructor() {
    super('Concurrent idempotency key insert conflict');
  }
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

    if (!KEY_REGEX.test(rawKey)) {
      next(
        new AppError({
          status: 422,
          code: 'validation_failed',
          title: 'Validation Failed',
          detail: 'Idempotency-Key must be 1 to 255 printable ASCII characters',
        }),
      );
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
        const existing = await client.query<IdempotencyRow>(
          `SELECT request_hash, response_status, response_body
           FROM idempotency_keys
           WHERE org_id = $1 AND user_id = $2 AND route = $3 AND key = $4`,
          [tenant.orgId, tenant.userId, routeTemplate, rawKey],
        );

        const row = existing.rows[0];
        if (row) {
          if (row.request_hash !== requestHash) {
            throw new AppError({
              status: 422,
              code: 'idempotency_key_reuse',
              title: 'Unprocessable Content',
              detail: 'Idempotency-Key was already used with a different request payload',
            });
          }
          return {
            replayed: true as const,
            status: row.response_status,
            body: row.response_body,
          };
        }

        // Run downstream handler inside this same tenant transaction and capture res.json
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

        const result = captured!;
        if (result.status >= 500) {
          // Do not persist 5xx responses; roll back any work in this transaction
          throw new RollbackNonStoredError(result.status, result.body);
        }

        const insertRes = await client.query<{ id: string }>(
          `INSERT INTO idempotency_keys (org_id, user_id, route, key, request_hash, response_status, response_body)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (org_id, user_id, route, key) DO NOTHING
           RETURNING id`,
          [
            tenant.orgId,
            tenant.userId,
            routeTemplate,
            rawKey,
            requestHash,
            result.status,
            JSON.stringify(result.body),
          ],
        );

        if (!insertRes.rows[0]) {
          // Another concurrent request committed first; roll back our duplicate work
          throw new ConcurrentConflictError();
        }

        return {
          replayed: false as const,
          status: result.status,
          body: result.body,
        };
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
      if (err instanceof ConcurrentConflictError) {
        try {
          const existing = await withTenant(pool, tenant, async (client) => {
            const r = await client.query<IdempotencyRow>(
              `SELECT request_hash, response_status, response_body
               FROM idempotency_keys
               WHERE org_id = $1 AND user_id = $2 AND route = $3 AND key = $4`,
              [tenant.orgId, tenant.userId, routeTemplate, rawKey],
            );
            return r.rows[0];
          });

          if (existing) {
            if (existing.request_hash !== requestHash) {
              next(
                new AppError({
                  status: 422,
                  code: 'idempotency_key_reuse',
                  title: 'Unprocessable Content',
                  detail: 'Idempotency-Key was already used with a different request payload',
                }),
              );
              return;
            }
            res.setHeader('Idempotent-Replayed', 'true');
            res.status(existing.response_status).json(existing.response_body);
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

