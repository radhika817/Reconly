import {
  getImportPreviewResponseSchema,
  importBatchSchema,
  importBatchesListResponseSchema,
  jobResponseSchema,
  sourcesListResponseSchema,
  triggerImportPreviewResponseSchema,
  uploadImportResponseSchema,
  type GetImportPreviewResponse,
  type ImportBatch,
  type ImportBatchesListResponse,
  type JobResponse,
  type SourcesListResponse,
  type TriggerImportPreviewResponse,
  type UploadImportResponse,
} from '@reconly/shared';
import { apiFetch } from '../../lib/api';

export interface ListImportsParams {
  cursor?: string;
  limit?: number;
  status?: string;
  sourceId?: string;
}

export async function listImports(
  orgId: string,
  params: ListImportsParams = {},
): Promise<ImportBatchesListResponse> {
  const search = new URLSearchParams();
  if (params.limit !== undefined) search.set('limit', String(params.limit));
  if (params.cursor) search.set('cursor', params.cursor);
  if (params.status) search.set('status', params.status);
  if (params.sourceId) search.set('sourceId', params.sourceId);
  const qs = search.toString();
  return apiFetch(`/orgs/${orgId}/imports${qs ? `?${qs}` : ''}`, {
    schema: importBatchesListResponseSchema,
  });
}

export async function getImport(orgId: string, importId: string): Promise<ImportBatch> {
  return apiFetch(`/orgs/${orgId}/imports/${importId}`, {
    schema: importBatchSchema,
  });
}

export async function listSources(orgId: string): Promise<SourcesListResponse> {
  return apiFetch(`/orgs/${orgId}/sources`, {
    schema: sourcesListResponseSchema,
  });
}

export async function uploadImport(
  orgId: string,
  params: { sourceId: string; file: File; signal?: AbortSignal },
): Promise<UploadImportResponse> {
  const formData = new FormData();
  // sourceId MUST precede the file part per the upload contract
  formData.append('sourceId', params.sourceId);
  formData.append('file', params.file);

  return apiFetch(`/orgs/${orgId}/imports`, {
    method: 'POST',
    body: formData,
    schema: uploadImportResponseSchema,
    signal: params.signal,
  });
}

export async function getImportPreview(
  orgId: string,
  importId: string,
): Promise<GetImportPreviewResponse> {
  return apiFetch(`/orgs/${orgId}/imports/${importId}/preview`, {
    schema: getImportPreviewResponseSchema,
  });
}

export async function triggerImportPreview(
  orgId: string,
  importId: string,
  idempotencyKey?: string,
): Promise<TriggerImportPreviewResponse> {
  return apiFetch(`/orgs/${orgId}/imports/${importId}/preview`, {
    method: 'POST',
    headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    schema: triggerImportPreviewResponseSchema,
  });
}

export async function getJob(orgId: string, jobId: string): Promise<JobResponse> {
  return apiFetch(`/orgs/${orgId}/jobs/${jobId}`, {
    schema: jobResponseSchema,
  });
}

