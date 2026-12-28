import {
  isoDateSchema,
  transactionDetailResponseSchema,
  transactionDirectionSchema,
  transactionKindSchema,
  transactionSourceKindSchema,
  transactionsListResponseSchema,
} from '@reconly/shared';
import { Router } from 'express';
import type { Pool } from 'pg';
import { withTenant } from '../../db/tenant.js';
import { AppError, type FieldError } from '../../http/errors.js';
import { requirePermission } from '../auth/auth.middleware.js';
import {
  decodeTransactionsCursor,
  getTransactionDetail,
  listTransactions,
  type TransactionFilterOptions,
} from './transactions.repo.js';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIGNED_INT_REGEX = /^-?(0|[1-9]\d{0,18})$/;
const CURRENCY_REGEX = /^[A-Z]{3}$/;

export function createTransactionsRouter(deps: { pool: Pool }): Router {
  const router = Router({ mergeParams: true });

  // GET /api/v1/orgs/:orgId/transactions
  router.get('/', requirePermission('data.view'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const errors: FieldError[] = [];

      const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 50;
      if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) {
        errors.push({ field: 'limit', code: 'invalid_range', message: 'Must be 1..200' });
      }

      let cursor: ReturnType<typeof decodeTransactionsCursor> = null;
      if (req.query.cursor !== undefined) {
        cursor = decodeTransactionsCursor(String(req.query.cursor));
        if (!cursor) {
          errors.push({ field: 'cursor', code: 'invalid_cursor', message: 'Invalid cursor' });
        }
      }

      const filters: TransactionFilterOptions = {};

      if (req.query.sourceId !== undefined && String(req.query.sourceId) !== '') {
        const val = String(req.query.sourceId);
        if (!UUID_REGEX.test(val)) {
          errors.push({ field: 'sourceId', code: 'invalid_uuid', message: 'Must be a valid UUID' });
        } else {
          filters.sourceId = val;
        }
      }

      if (req.query.sourceKind !== undefined && String(req.query.sourceKind) !== '') {
        const p = transactionSourceKindSchema.safeParse(req.query.sourceKind);
        if (!p.success) {
          errors.push({
            field: 'sourceKind',
            code: 'invalid_enum',
            message: 'Must be gateway or bank',
          });
        } else {
          filters.sourceKind = p.data;
        }
      }

      if (req.query.kind !== undefined && String(req.query.kind) !== '') {
        const p = transactionKindSchema.safeParse(req.query.kind);
        if (!p.success) {
          errors.push({ field: 'kind', code: 'invalid_enum', message: 'Invalid transaction kind' });
        } else {
          filters.kind = p.data;
        }
      }

      if (req.query.direction !== undefined && String(req.query.direction) !== '') {
        const p = transactionDirectionSchema.safeParse(req.query.direction);
        if (!p.success) {
          errors.push({
            field: 'direction',
            code: 'invalid_enum',
            message: 'Must be credit or debit',
          });
        } else {
          filters.direction = p.data;
        }
      }

      if (req.query.currency !== undefined && String(req.query.currency) !== '') {
        const val = String(req.query.currency).toUpperCase();
        if (!CURRENCY_REGEX.test(val)) {
          errors.push({
            field: 'currency',
            code: 'invalid_currency',
            message: 'Must be a 3-letter ISO currency code',
          });
        } else {
          filters.currency = val;
        }
      }

      if (req.query.reference !== undefined && String(req.query.reference).trim() !== '') {
        filters.reference = String(req.query.reference).trim();
      }

      if (req.query.amountMinorFrom !== undefined && String(req.query.amountMinorFrom) !== '') {
        const val = String(req.query.amountMinorFrom);
        if (!SIGNED_INT_REGEX.test(val)) {
          errors.push({
            field: 'amountMinorFrom',
            code: 'invalid_integer',
            message: 'Must be an integer string of minor units',
          });
        } else {
          filters.amountMinorFrom = val;
        }
      }

      if (req.query.amountMinorTo !== undefined && String(req.query.amountMinorTo) !== '') {
        const val = String(req.query.amountMinorTo);
        if (!SIGNED_INT_REGEX.test(val)) {
          errors.push({
            field: 'amountMinorTo',
            code: 'invalid_integer',
            message: 'Must be an integer string of minor units',
          });
        } else {
          filters.amountMinorTo = val;
        }
      }

      if (
        filters.amountMinorFrom !== undefined &&
        filters.amountMinorTo !== undefined &&
        BigInt(filters.amountMinorFrom) > BigInt(filters.amountMinorTo)
      ) {
        errors.push({
          field: 'amountMinorFrom',
          code: 'invalid_range',
          message: 'amountMinorFrom must not exceed amountMinorTo',
        });
      }

      if (req.query.valueDateFrom !== undefined && String(req.query.valueDateFrom) !== '') {
        const p = isoDateSchema.safeParse(String(req.query.valueDateFrom));
        if (!p.success) {
          errors.push({
            field: 'valueDateFrom',
            code: 'invalid_date',
            message: 'Expected YYYY-MM-DD',
          });
        } else {
          filters.valueDateFrom = p.data;
        }
      }

      if (req.query.valueDateTo !== undefined && String(req.query.valueDateTo) !== '') {
        const p = isoDateSchema.safeParse(String(req.query.valueDateTo));
        if (!p.success) {
          errors.push({
            field: 'valueDateTo',
            code: 'invalid_date',
            message: 'Expected YYYY-MM-DD',
          });
        } else {
          filters.valueDateTo = p.data;
        }
      }

      if (
        filters.valueDateFrom &&
        filters.valueDateTo &&
        filters.valueDateFrom > filters.valueDateTo
      ) {
        errors.push({
          field: 'valueDateFrom',
          code: 'invalid_range',
          message: 'valueDateFrom must not be after valueDateTo',
        });
      }

      if (req.query.status !== undefined && String(req.query.status).trim() !== '') {
        filters.status = String(req.query.status).trim();
      }

      if (req.query.batchId !== undefined && String(req.query.batchId) !== '') {
        const val = String(req.query.batchId);
        if (!UUID_REGEX.test(val)) {
          errors.push({ field: 'batchId', code: 'invalid_uuid', message: 'Must be a valid UUID' });
        } else {
          filters.batchId = val;
        }
      }

      if (errors.length > 0) {
        throw new AppError({
          status: 422,
          code: 'validation_failed',
          title: 'Validation Failed',
          detail: 'One or more query filters are invalid',
          errors,
        });
      }

      const result = await withTenant(deps.pool, tenant, (client) =>
        listTransactions(client, tenant.orgId, {
          ...filters,
          limit: rawLimit,
          cursor: cursor ?? undefined,
        }),
      );
      res.status(200).json(transactionsListResponseSchema.parse(result));
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/orgs/:orgId/transactions/:id
  router.get('/:id', requirePermission('data.view'), async (req, res, next) => {
    try {
      const tenant = req.tenant!;
      const txId = String(req.params.id ?? '');
      if (!UUID_REGEX.test(txId)) {
        throw new AppError({
          status: 404,
          code: 'transaction_not_found',
          title: 'Not Found',
          detail: 'Transaction not found',
        });
      }

      const detail = await withTenant(deps.pool, tenant, (client) =>
        getTransactionDetail(client, tenant.orgId, txId),
      );
      if (!detail) {
        throw new AppError({
          status: 404,
          code: 'transaction_not_found',
          title: 'Not Found',
          detail: 'Transaction not found',
        });
      }

      res.status(200).json(transactionDetailResponseSchema.parse(detail));
    } catch (err) {
      next(err);
    }
  });

  return router;
}

