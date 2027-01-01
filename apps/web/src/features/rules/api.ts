import {
  createRuleSetResponseSchema,
  ruleSetResponseSchema,
  ruleSetsListResponseSchema,
  type ActivateRuleSetRequest,
  type CreateRuleSetRequest,
  type CreateRuleSetResponse,
  type RuleSetResponse,
  type RuleSetsListResponse,
} from '@reconly/shared';
import { apiFetch } from '../../lib/api';

export interface ListRuleSetsParams {
  limit?: number;
  cursor?: string;
}

export async function listRuleSets(
  orgId: string,
  params: ListRuleSetsParams = {},
): Promise<RuleSetsListResponse> {
  const search = new URLSearchParams();
  if (params.limit !== undefined) search.set('limit', String(params.limit));
  if (params.cursor) search.set('cursor', params.cursor);
  const qs = search.toString();
  return apiFetch(`/orgs/${orgId}/rule-sets${qs ? `?${qs}` : ''}`, {
    schema: ruleSetsListResponseSchema,
  });
}

export async function getActiveRuleSet(orgId: string): Promise<RuleSetResponse> {
  return apiFetch(`/orgs/${orgId}/rule-sets/active`, {
    schema: ruleSetResponseSchema,
  });
}

export async function createRuleSet(
  orgId: string,
  body: CreateRuleSetRequest,
  idempotencyKey: string,
): Promise<CreateRuleSetResponse> {
  return apiFetch(`/orgs/${orgId}/rule-sets`, {
    method: 'POST',
    body,
    headers: {
      'Idempotency-Key': idempotencyKey,
    },
    schema: createRuleSetResponseSchema,
  });
}

export async function activateRuleSet(
  orgId: string,
  ruleSetId: string,
  body: ActivateRuleSetRequest,
  idempotencyKey: string,
): Promise<RuleSetResponse> {
  return apiFetch(`/orgs/${orgId}/rule-sets/${ruleSetId}/activate`, {
    method: 'POST',
    body,
    headers: {
      'Idempotency-Key': idempotencyKey,
    },
    schema: ruleSetResponseSchema,
  });
}

