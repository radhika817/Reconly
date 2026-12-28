import {
  transactionDetailResponseSchema,
  transactionsListResponseSchema,
  type TransactionDetailResponse,
  type TransactionsListResponse,
} from '@reconly/shared';
import { apiFetch } from '../../lib/api';

export interface ListTransactionsParams {
  limit?: number;
  cursor?: string;
  sourceId?: string;
  sourceKind?: string;
  kind?: string;
  direction?: string;
  currency?: string;
  reference?: string;
  amountMinorFrom?: string;
  amountMinorTo?: string;
  valueDateFrom?: string;
  valueDateTo?: string;
  status?: string;
  batchId?: string;
}

export async function listTransactions(
  orgId: string,
  params: ListTransactionsParams = {},
): Promise<TransactionsListResponse> {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      search.set(k, String(v));
    }
  }
  const qs = search.toString();
  return apiFetch(`/orgs/${orgId}/transactions${qs ? `?${qs}` : ''}`, {
    schema: transactionsListResponseSchema,
  });
}

export async function getTransactionDetail(
  orgId: string,
  txId: string,
): Promise<TransactionDetailResponse> {
  return apiFetch(`/orgs/${orgId}/transactions/${txId}`, {
    schema: transactionDetailResponseSchema,
  });
}

