import {
  createExportResponseSchema,
  exportResponseSchema,
  exportsListResponseSchema,
  type CreateExportRequest,
  type CreateExportResponse,
  type ExportResponse,
  type ExportsListResponse,
} from '@reconly/shared';
import { apiFetch } from '../../lib/api';

export async function listExports(
  orgId: string,
  params: { limit?: number; cursor?: string } = {},
): Promise<ExportsListResponse> {
  const search = new URLSearchParams();
  if (params.limit !== undefined) search.set('limit', String(params.limit));
  if (params.cursor) search.set('cursor', params.cursor);
  const qs = search.toString();
  return apiFetch(`/orgs/${orgId}/exports${qs ? `?${qs}` : ''}`, {
    schema: exportsListResponseSchema,
  });
}

export async function getExport(orgId: string, exportId: string): Promise<ExportResponse> {
  return apiFetch(`/orgs/${orgId}/exports/${exportId}`, {
    schema: exportResponseSchema,
  });
}

export async function createExport(
  orgId: string,
  body: CreateExportRequest,
  idempotencyKey: string,
): Promise<CreateExportResponse> {
  return apiFetch(`/orgs/${orgId}/exports`, {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body,
    schema: createExportResponseSchema,
  });
}

export function formatRelativeExpiry(expiresAtIso: string, nowMs: number = Date.now()): string {
  const targetMs = Date.parse(expiresAtIso);
  if (Number.isNaN(targetMs)) return expiresAtIso;
  const diffSeconds = Math.floor((targetMs - nowMs) / 1000);
  if (diffSeconds <= 0) return 'Expired';
  if (diffSeconds < 60) return 'in less than 1 minute';
  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) {
    return `in ${diffMinutes} ${diffMinutes === 1 ? 'minute' : 'minutes'}`;
  }
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 48) {
    return `in ${diffHours} ${diffHours === 1 ? 'hour' : 'hours'}`;
  }
  const diffDays = Math.floor(diffHours / 24);
  return `in ${diffDays} ${diffDays === 1 ? 'day' : 'days'}`;
}

