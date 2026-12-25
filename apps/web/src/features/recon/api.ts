import {
  createReconRunResponseSchema,
  matchGroupsListResponseSchema,
  reconRunResponseSchema,
  reconRunsListResponseSchema,
  ruleSetResponseSchema,
  type CreateReconRunRequest,
  type CreateReconRunResponse,
  type MatchGroupsListResponse,
  type ReconRunResponse,
  type ReconRunsListResponse,
  type RuleSetResponse,
} from '@reconly/shared';
import { apiFetch } from '../../lib/api';

export interface ListReconRunsParams {
  limit?: number;
  cursor?: string;
  status?: string;
}

export async function listReconRuns(
  orgId: string,
  params: ListReconRunsParams = {},
): Promise<ReconRunsListResponse> {
  const search = new URLSearchParams();
  if (params.limit !== undefined) search.set('limit', String(params.limit));
  if (params.cursor) search.set('cursor', params.cursor);
  if (params.status) search.set('status', params.status);
  const qs = search.toString();
  return apiFetch(`/orgs/${orgId}/recon-runs${qs ? `?${qs}` : ''}`, {
    schema: reconRunsListResponseSchema,
  });
}

export async function getReconRun(orgId: string, runId: string): Promise<ReconRunResponse> {
  return apiFetch(`/orgs/${orgId}/recon-runs/${runId}`, {
    schema: reconRunResponseSchema,
  });
}

export async function createReconRun(
  orgId: string,
  body: CreateReconRunRequest,
  idempotencyKey: string,
): Promise<CreateReconRunResponse> {
  return apiFetch(`/orgs/${orgId}/recon-runs`, {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(body),
    schema: createReconRunResponseSchema,
  });
}

export interface ListMatchGroupsParams {
  limit?: number;
  cursor?: string;
  outcome?: string;
  stage?: string;
}

export async function listMatchGroups(
  orgId: string,
  runId: string,
  params: ListMatchGroupsParams = {},
): Promise<MatchGroupsListResponse> {
  const search = new URLSearchParams();
  if (params.limit !== undefined) search.set('limit', String(params.limit));
  if (params.cursor) search.set('cursor', params.cursor);
  if (params.outcome) search.set('outcome', params.outcome);
  if (params.stage) search.set('stage', params.stage);
  const qs = search.toString();
  return apiFetch(`/orgs/${orgId}/recon-runs/${runId}/groups${qs ? `?${qs}` : ''}`, {
    schema: matchGroupsListResponseSchema,
  });
}

export async function getActiveRuleSet(orgId: string): Promise<RuleSetResponse> {
  return apiFetch(`/orgs/${orgId}/rule-sets/active`, {
    schema: ruleSetResponseSchema,
  });
}

