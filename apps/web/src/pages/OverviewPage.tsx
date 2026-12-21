import { ACTIONS, can, healthResponseSchema, type HealthResponse } from '@reconly/shared';
import { useQuery } from '@tanstack/react-query';
import { Check, LayoutDashboard, RefreshCw } from 'lucide-react';
import { Badge, Button, EmptyState, PageHeader, Panel, Skeleton, StatusDot } from '../components/ui';
import { ACTION_DESCRIPTIONS, formatRoleLabel } from '../features/auth/permissions';
import { useOrg } from '../features/orgs/OrgContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { queryKeys } from '../lib/queryKeys';

async function fetchHealth(): Promise<HealthResponse> {
  const response = await fetch('/api/v1/health', {
    headers: { Accept: 'application/json' },
  });

  const json: unknown = await response.json().catch(() => null);
  if (!json) {
    throw new Error(`Health check returned HTTP ${response.status} with an empty body`);
  }

  return healthResponseSchema.parse(json);
}

export function OverviewPage() {
  const { orgName, role } = useOrg();
  useDocumentTitle('Overview', orgName);

  const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: queryKeys.health,
    queryFn: fetchHealth,
    retry: false,
  });

  const allowedCapabilities = ACTIONS.filter((action) => can(role, action));

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Overview"
        description="System status and operational readiness for your workspace."
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel
          title="System status"
          description="Live connectivity check for the Reconly API and PostgreSQL."
          actions={
            <Button
              variant="secondary"
              size="sm"
              loading={isFetching}
              onClick={() => void refetch()}
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
              Refresh
            </Button>
          }
        >
          {isLoading ? (
            <div className="grid gap-4 sm:grid-cols-2" aria-label="Loading system status">
              <div className="rounded-[var(--radius-md)] border border-border p-3">
                <Skeleton className="h-3.5 w-24" />
                <Skeleton className="mt-2 h-5 w-20" />
              </div>
              <div className="rounded-[var(--radius-md)] border border-border p-3">
                <Skeleton className="h-3.5 w-28" />
                <Skeleton className="mt-2 h-5 w-20" />
              </div>
            </div>
          ) : isError ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-danger/30 bg-danger-bg px-3.5 py-3"
            >
              <div className="flex items-center gap-2.5">
                <StatusDot variant="danger" />
                <div>
                  <p className="text-[13px] font-medium text-danger">API is unreachable</p>
                  <p className="text-[12px] text-text-secondary">
                    {error instanceof Error
                      ? error.message
                      : 'Unable to reach /api/v1/health. Verify the API server is running.'}
                  </p>
                </div>
              </div>
              <Button variant="secondary" size="sm" onClick={() => void refetch()}>
                Retry
              </Button>
            </div>
          ) : data ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex items-center justify-between rounded-[var(--radius-md)] border border-border px-3.5 py-3">
                <div>
                  <p className="text-[12px] font-medium text-text-secondary">API service</p>
                  <p className="mt-0.5 font-mono text-[12px] text-text-tertiary">v{data.version}</p>
                </div>
                <Badge variant={data.status === 'ok' ? 'success' : 'warning'}>
                  {data.status === 'ok' ? 'Operational' : 'Degraded'}
                </Badge>
              </div>

              <div className="flex items-center justify-between rounded-[var(--radius-md)] border border-border px-3.5 py-3">
                <div>
                  <p className="text-[12px] font-medium text-text-secondary">PostgreSQL database</p>
                  <p className="mt-0.5 text-[12px] text-text-tertiary">Primary store</p>
                </div>
                <Badge variant={data.checks.database === 'up' ? 'success' : 'danger'}>
                  {data.checks.database === 'up' ? 'Connected' : 'Down'}
                </Badge>
              </div>
            </div>
          ) : null}
        </Panel>

        <Panel
          title="Your access"
          description={`${orgName} · ${formatRoleLabel(role)}`}
        >
          <ul className="flex flex-col gap-1.5 text-[13px] text-text-secondary">
            {allowedCapabilities.map((action) => (
              <li key={action} className="flex items-start gap-2">
                <Check
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>{ACTION_DESCRIPTIONS[action]}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      <EmptyState
        icon={<LayoutDashboard className="h-4 w-4" strokeWidth={1.5} />}
        title="Financial operations dashboard arrives in Phase 5"
        description="Once CSV ingestion and deterministic reconciliation are connected, this view will surface import counts, matched totals, open exceptions, and settlement trends."
      />
    </div>
  );
}
