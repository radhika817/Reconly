import {
  assigneesListResponseSchema,
  exceptionDetailResponseSchema,
  exceptionsListResponseSchema,
  exceptionsSummaryResponseSchema,
  type AddExceptionNoteRequest,
  type ApproveDecisionRequest,
  type AssignExceptionRequest,
  type AssigneesListResponse,
  type ExceptionDetailResponse,
  type ExceptionsListResponse,
  type ExceptionsSummaryResponse,
  type ProposeDecisionRequest,
  type RejectDecisionRequest,
  type ReopenExceptionRequest,
} from '@reconly/shared';
import { apiFetch } from '../../lib/api';

export interface ListExceptionsParams {
  limit?: number;
  cursor?: string;
  status?: string;
  outcome?: string;
  severity?: string;
  assigneeId?: string;
  pending?: 'approval';
  runId?: string;
}

export async function listExceptions(
  orgId: string,
  params: ListExceptionsParams = {},
): Promise<ExceptionsListResponse> {
  const search = new URLSearchParams();
  if (params.limit !== undefined) search.set('limit', String(params.limit));
  if (params.cursor) search.set('cursor', params.cursor);
  if (params.status) search.set('status', params.status);
  if (params.outcome) search.set('outcome', params.outcome);
  if (params.severity) search.set('severity', params.severity);
  if (params.assigneeId) search.set('assigneeId', params.assigneeId);
  if (params.pending) search.set('pending', params.pending);
  if (params.runId) search.set('runId', params.runId);
  const qs = search.toString();
  return apiFetch(`/orgs/${orgId}/exceptions${qs ? `?${qs}` : ''}`, {
    schema: exceptionsListResponseSchema,
  });
}

export async function getExceptionsSummary(orgId: string): Promise<ExceptionsSummaryResponse> {
  return apiFetch(`/orgs/${orgId}/exceptions/summary`, {
    schema: exceptionsSummaryResponseSchema,
  });
}

export async function getExceptionDetail(
  orgId: string,
  exceptionId: string,
): Promise<ExceptionDetailResponse> {
  return apiFetch(`/orgs/${orgId}/exceptions/${exceptionId}`, {
    schema: exceptionDetailResponseSchema,
  });
}

export async function listAssignees(orgId: string): Promise<AssigneesListResponse> {
  return apiFetch(`/orgs/${orgId}/assignees`, {
    schema: assigneesListResponseSchema,
  });
}

export async function assignException(
  orgId: string,
  exceptionId: string,
  version: number,
  body: AssignExceptionRequest,
  idempotencyKey: string,
): Promise<ExceptionDetailResponse> {
  return apiFetch(`/orgs/${orgId}/exceptions/${exceptionId}/assign`, {
    method: 'POST',
    headers: {
      'If-Match': String(version),
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(body),
    schema: exceptionDetailResponseSchema,
  });
}

export async function startException(
  orgId: string,
  exceptionId: string,
  version: number,
  idempotencyKey: string,
): Promise<ExceptionDetailResponse> {
  return apiFetch(`/orgs/${orgId}/exceptions/${exceptionId}/start`, {
    method: 'POST',
    headers: {
      'If-Match': String(version),
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({}),
    schema: exceptionDetailResponseSchema,
  });
}

export async function addExceptionNote(
  orgId: string,
  exceptionId: string,
  version: number,
  body: AddExceptionNoteRequest,
  idempotencyKey: string,
): Promise<ExceptionDetailResponse> {
  return apiFetch(`/orgs/${orgId}/exceptions/${exceptionId}/notes`, {
    method: 'POST',
    headers: {
      'If-Match': String(version),
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(body),
    schema: exceptionDetailResponseSchema,
  });
}

export async function proposeExceptionDecision(
  orgId: string,
  exceptionId: string,
  version: number,
  body: ProposeDecisionRequest,
  idempotencyKey: string,
): Promise<ExceptionDetailResponse> {
  return apiFetch(`/orgs/${orgId}/exceptions/${exceptionId}/propose`, {
    method: 'POST',
    headers: {
      'If-Match': String(version),
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(body),
    schema: exceptionDetailResponseSchema,
  });
}

export async function approveExceptionDecision(
  orgId: string,
  exceptionId: string,
  version: number,
  body: ApproveDecisionRequest,
  idempotencyKey: string,
): Promise<ExceptionDetailResponse> {
  return apiFetch(`/orgs/${orgId}/exceptions/${exceptionId}/approve`, {
    method: 'POST',
    headers: {
      'If-Match': String(version),
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(body),
    schema: exceptionDetailResponseSchema,
  });
}

export async function rejectExceptionDecision(
  orgId: string,
  exceptionId: string,
  version: number,
  body: RejectDecisionRequest,
  idempotencyKey: string,
): Promise<ExceptionDetailResponse> {
  return apiFetch(`/orgs/${orgId}/exceptions/${exceptionId}/reject`, {
    method: 'POST',
    headers: {
      'If-Match': String(version),
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(body),
    schema: exceptionDetailResponseSchema,
  });
}

export async function reopenException(
  orgId: string,
  exceptionId: string,
  version: number,
  body: ReopenExceptionRequest,
  idempotencyKey: string,
): Promise<ExceptionDetailResponse> {
  return apiFetch(`/orgs/${orgId}/exceptions/${exceptionId}/reopen`, {
    method: 'POST',
    headers: {
      'If-Match': String(version),
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify(body),
    schema: exceptionDetailResponseSchema,
  });
}

