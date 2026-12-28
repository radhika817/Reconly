import {
  dashboardSummaryResponseSchema,
  dashboardTrendsResponseSchema,
  type DashboardSummaryResponse,
  type DashboardTrendsResponse,
} from '@reconly/shared';
import { apiFetch } from '../../lib/api';

export async function getDashboardSummary(
  orgId: string,
  runId?: string,
): Promise<DashboardSummaryResponse> {
  const qs = runId ? `?runId=${encodeURIComponent(runId)}` : '';
  return apiFetch(`/orgs/${orgId}/dashboard/summary${qs}`, {
    schema: dashboardSummaryResponseSchema,
  });
}

export async function getDashboardTrends(
  orgId: string,
  params: { from?: string; to?: string; limit?: number } = {},
): Promise<DashboardTrendsResponse> {
  const search = new URLSearchParams();
  if (params.from) search.set('from', params.from);
  if (params.to) search.set('to', params.to);
  if (params.limit !== undefined) search.set('limit', String(params.limit));
  const qs = search.toString();
  return apiFetch(`/orgs/${orgId}/dashboard/trends${qs ? `?${qs}` : ''}`, {
    schema: dashboardTrendsResponseSchema,
  });
}

