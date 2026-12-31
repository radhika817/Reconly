import {
  ACTIONS,
  can,
  healthResponseSchema,
  type HealthResponse,
  type ReconRunStatus,
} from '@reconly/shared';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Clock,
  Landmark,
  LayoutDashboard,
  RefreshCw,
} from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Badge,
  Button,
  EmptyState,
  Money,
  PageHeader,
  Panel,
  Select,
  Skeleton,
  StatusDot,
  type BadgeVariant,
} from '../components/ui';
import { ACTION_DESCRIPTIONS, Can, formatRoleLabel } from '../features/auth/permissions';
import { getDashboardSummary, getDashboardTrends } from '../features/dashboard/api';
import { MatchRateDonut, SegmentedDistributionBar } from '../features/dashboard/OutcomeCharts';
import { TrendChartPanel } from '../features/dashboard/TrendChartPanel';
import {
  EXCEPTION_STATUS_META,
  SEVERITY_META,
  formatSignedMinorText,
} from '../features/exceptions/labels';
import { formatTimestamp, statusBadgeVariant } from '../features/imports/formatters';
import { useOrg } from '../features/orgs/OrgContext';
import { listReconRuns } from '../features/recon/api';
import { integerPercent } from '../features/recon/evidence';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { ApiError } from '../lib/api';
import { getOutcomeMeta, type ReconciliationOutcome } from '../lib/outcomes';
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

function outcomeBarClass(variant: BadgeVariant): string {
  switch (variant) {
    case 'success':
      return 'bg-success';
    case 'danger':
      return 'bg-danger';
    case 'warning':
      return 'bg-warning';
    case 'info':
      return 'bg-info';
    default:
      return 'bg-border-strong';
  }
}

function outcomeColorVar(variant: BadgeVariant): string {
  switch (variant) {
    case 'success':
      return 'var(--color-success)';
    case 'danger':
      return 'var(--color-danger)';
    case 'warning':
      return 'var(--color-warning)';
    case 'info':
      return 'var(--color-info)';
    default:
      return 'var(--color-border-strong)';
  }
}

function reconStatusVariant(status: ReconRunStatus): BadgeVariant {
  switch (status) {
    case 'queued':
    case 'running':
      return 'info';
    case 'succeeded':
      return 'success';
    case 'failed':
      return 'danger';
  }
}

export function OverviewPage() {
  const { orgId, orgName, role } = useOrg();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  useDocumentTitle('Overview', orgName);

  const selectedRunId = searchParams.get('runId') || undefined;

  const summaryQuery = useQuery({
    queryKey: queryKeys.dashboardSummary(orgId, selectedRunId),
    queryFn: () => getDashboardSummary(orgId, selectedRunId),
  });

  const trendsQuery = useQuery({
    queryKey: queryKeys.dashboardTrends(orgId, { limit: 30 }),
    queryFn: () => getDashboardTrends(orgId, { limit: 30 }),
  });

  const succeededRunsQuery = useQuery({
    queryKey: queryKeys.reconRuns(orgId, { status: 'succeeded' }),
    queryFn: () => listReconRuns(orgId, { status: 'succeeded', limit: 50 }),
  });

  const healthQuery = useQuery({
    queryKey: queryKeys.health,
    queryFn: fetchHealth,
    retry: false,
  });

  const allowedCapabilities = ACTIONS.filter((action) => can(role, action));
  const summary = summaryQuery.data;
  const run = summary?.run ?? null;
  const totalGroups = summary?.reconciliation.groups ?? 0;

  const handleRunChange = (nextRunId: string) => {
    const next = new URLSearchParams(searchParams);
    if (nextRunId) {
      next.set('runId', nextRunId);
    } else {
      next.delete('runId');
    }
    setSearchParams(next, { replace: true });
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Overview"
        description={
          run ? (
            <span>
              Based on run{' '}
              <Link
                to={`/orgs/${orgId}/reconciliation/${run.id}`}
                className="font-medium text-text-primary underline-offset-2 hover:underline"
              >
                {run.asOf}
              </Link>{' '}
              · Rule set v{run.ruleSetVersion} · Finished {formatTimestamp(run.finishedAt, 'UTC')}
            </span>
          ) : (
            'Reconciliation summary, recent activity, and operational readiness.'
          )
        }
        actions={
          succeededRunsQuery.data && succeededRunsQuery.data.items.length > 0 ? (
            <div className="w-56">
              <Select
                label="Based on run"
                value={selectedRunId ?? run?.id ?? ''}
                onChange={(e) => handleRunChange(e.target.value)}
                options={succeededRunsQuery.data.items.map((r) => ({
                  value: r.id,
                  label: `${r.asOf} (v${r.ruleSet.version})`,
                }))}
              />
            </div>
          ) : undefined
        }
      />

      {/* Summary Error or Empty / Figures */}
      {summaryQuery.isLoading ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-[88px] w-full rounded-[var(--radius-lg)]" />
          ))}
        </div>
      ) : summaryQuery.isError ? (
        <Panel>
          <div role="alert" className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <StatusDot variant="danger" />
              <span className="text-[13px] font-medium text-text-primary">
                Could not load dashboard summary
              </span>
            </div>
            <p className="text-[12px] text-text-secondary">
              {summaryQuery.error instanceof ApiError
                ? `${summaryQuery.error.detail} (request_id: ${summaryQuery.error.requestId})`
                : summaryQuery.error instanceof Error
                  ? summaryQuery.error.message
                  : 'Unexpected error'}
            </p>
            <div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void summaryQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          </div>
        </Panel>
      ) : summary ? (
        <>
          {/* 5 KPI Cards */}
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-5">
            <Link
              to={`/orgs/${orgId}/transactions?sourceKind=gateway`}
              className="group rounded-[var(--radius-lg)] border border-border bg-surface p-4 shadow-[var(--shadow-card)] transition-all duration-150 hover:border-border-strong"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-text-secondary">
                  Gateway transactions
                </span>
                <span className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-md)] bg-accent-tint text-accent">
                  <ArrowUpRight className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                </span>
              </div>
              <div
                className={`mt-2 text-[24px] font-semibold leading-tight tabular-nums ${
                  summary.imports.gatewayTransactions === 0
                    ? 'text-text-tertiary'
                    : 'text-text-primary'
                }`}
              >
                {summary.imports.gatewayTransactions}
              </div>
              <div className="mt-1 text-[11px] text-text-tertiary group-hover:text-text-secondary">
                Committed gateway rows
              </div>
            </Link>

            <Link
              to={`/orgs/${orgId}/transactions?sourceKind=bank`}
              className="group rounded-[var(--radius-lg)] border border-border bg-surface p-4 shadow-[var(--shadow-card)] transition-all duration-150 hover:border-border-strong"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-text-secondary">
                  Bank transactions
                </span>
                <span className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-md)] bg-accent-tint text-accent">
                  <Landmark className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                </span>
              </div>
              <div
                className={`mt-2 text-[24px] font-semibold leading-tight tabular-nums ${
                  summary.imports.bankTransactions === 0
                    ? 'text-text-tertiary'
                    : 'text-text-primary'
                }`}
              >
                {summary.imports.bankTransactions}
              </div>
              <div className="mt-1 text-[11px] text-text-tertiary group-hover:text-text-secondary">
                Committed bank rows
              </div>
            </Link>

            <Link
              to={
                run
                  ? `/orgs/${orgId}/reconciliation/${run.id}?outcome=MATCHED`
                  : `/orgs/${orgId}/reconciliation`
              }
              className="group rounded-[var(--radius-lg)] border border-border bg-surface p-4 shadow-[var(--shadow-card)] transition-all duration-150 hover:border-border-strong"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-text-secondary">
                  Matched groups
                </span>
                <span className="flex h-7 w-7 items-center justify-center rounded-[var(--radius-md)] bg-success-bg text-success">
                  <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                </span>
              </div>
              <div
                className={`mt-2 text-[24px] font-semibold leading-tight tabular-nums ${
                  summary.reconciliation.matched.count === 0
                    ? 'text-text-tertiary'
                    : 'text-text-primary'
                }`}
              >
                {summary.reconciliation.matched.count}
              </div>
              {summary.reconciliation.matched.amountMinor.length > 0 && (
                <div className="mt-1 flex flex-col gap-0.5 text-[11px] text-text-secondary">
                  {summary.reconciliation.matched.amountMinor.map((amt) => (
                    <Money key={amt.currency} amountMinor={amt.minor} currency={amt.currency} />
                  ))}
                </div>
              )}
            </Link>

            <Link
              to={`/orgs/${orgId}/exceptions`}
              className="group rounded-[var(--radius-lg)] border border-border bg-surface p-4 shadow-[var(--shadow-card)] transition-all duration-150 hover:border-border-strong"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-text-secondary">
                  Open exceptions
                </span>
                <span
                  className={`flex h-7 w-7 items-center justify-center rounded-[var(--radius-md)] ${
                    summary.exceptions.openTotal > 0
                      ? 'bg-warning-bg text-warning'
                      : 'bg-surface-subtle text-text-tertiary'
                  }`}
                >
                  <AlertTriangle className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                </span>
              </div>
              <div
                className={`mt-2 text-[24px] font-semibold leading-tight tabular-nums ${
                  summary.exceptions.openTotal === 0
                    ? 'text-text-tertiary'
                    : 'text-text-primary'
                }`}
              >
                {summary.exceptions.openTotal}
              </div>
              <div className="mt-1 text-[11px] text-text-tertiary group-hover:text-text-secondary">
                Active investigation queue
              </div>
            </Link>

            <Link
              to={`/orgs/${orgId}/exceptions?pending=approval`}
              className="group rounded-[var(--radius-lg)] border border-border bg-surface p-4 shadow-[var(--shadow-card)] transition-all duration-150 hover:border-border-strong"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-text-secondary">
                  Awaiting approval
                </span>
                <span
                  className={`flex h-7 w-7 items-center justify-center rounded-[var(--radius-md)] ${
                    summary.exceptions.awaitingApproval > 0
                      ? 'bg-info-bg text-info'
                      : 'bg-surface-subtle text-text-tertiary'
                  }`}
                >
                  <Clock className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
                </span>
              </div>
              <div
                className={`mt-2 text-[24px] font-semibold leading-tight tabular-nums ${
                  summary.exceptions.awaitingApproval === 0
                    ? 'text-text-tertiary'
                    : 'text-text-primary'
                }`}
              >
                {summary.exceptions.awaitingApproval}
              </div>
              <div className="mt-1 text-[11px] text-text-tertiary group-hover:text-text-secondary">
                Four-eyes reviewer sign-off
              </div>
            </Link>
          </div>

          {!run ? (
            <EmptyState
              icon={<LayoutDashboard className="h-5 w-5" strokeWidth={1.5} />}
              title="No reconciliation run yet"
              description="Upload and commit gateway and bank files, then start a reconciliation run to see outcome breakdowns and trends."
              action={
                <Can action="recon.run">
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => navigate(`/orgs/${orgId}/reconciliation`)}
                  >
                    Go to Reconciliation
                  </Button>
                </Can>
              }
            />
          ) : (
            <>
              <div className="grid gap-6 lg:grid-cols-3">
                {/* Outcomes in this run */}
                <div className="lg:col-span-2">
                  <Panel title="Outcomes in this run" description={`${totalGroups} groups total`}>
                    <div className="flex flex-col gap-4">
                      <MatchRateDonut
                        matchedCount={summary.reconciliation.matched.count}
                        totalGroups={totalGroups}
                        totalTransactions={summary.reconciliation.transactions}
                      />

                      <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                          <span>Outcome distribution</span>
                          <span className="tabular-nums">{totalGroups} groups</span>
                        </div>
                        <SegmentedDistributionBar
                          total={totalGroups}
                          ariaLabel="Reconciliation outcome distribution"
                          segments={summary.reconciliation.byOutcome.map((row) => ({
                            key: row.outcome,
                            label: getOutcomeMeta(row.outcome as ReconciliationOutcome).label,
                            count: row.count,
                            color: outcomeColorVar(
                              getOutcomeMeta(row.outcome as ReconciliationOutcome).variant,
                            ),
                          }))}
                        />
                      </div>

                      <div className="flex flex-col gap-3">
                        {summary.reconciliation.byOutcome.map((row) => {
                        const meta = getOutcomeMeta(row.outcome as ReconciliationOutcome);
                        const pct = integerPercent(row.count, totalGroups);
                        const currencies = Array.from(
                          new Set([
                            ...row.expectedMinor.map((c) => c.currency),
                            ...row.observedMinor.map((c) => c.currency),
                            ...row.diffMinor.map((c) => c.currency),
                          ]),
                        ).sort();

                        return (
                          <Link
                            key={row.outcome}
                            to={`/orgs/${orgId}/reconciliation/${run.id}?outcome=${row.outcome}`}
                            className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-border p-3 transition-colors duration-150 hover:border-border-strong"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <Badge variant={meta.variant} dot>
                                {meta.label}
                              </Badge>
                              <div className="text-[13px] tabular-nums text-text-primary">
                                <span className="font-semibold">{row.count}</span>{' '}
                                <span className="text-text-secondary">({pct}%)</span>
                              </div>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-subtle">
                              <div
                                className={`h-full ${outcomeBarClass(meta.variant)}`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <div className="flex flex-col gap-1 text-[12px]">
                              {currencies.map((curr) => {
                                const exp =
                                  row.expectedMinor.find((c) => c.currency === curr)?.minor ?? '0';
                                const obs =
                                  row.observedMinor.find((c) => c.currency === curr)?.minor ?? '0';
                                const diff =
                                  row.diffMinor.find((c) => c.currency === curr)?.minor ?? '0';
                                return (
                                  <div
                                    key={curr}
                                    className="flex flex-wrap items-center justify-between gap-2 text-text-secondary"
                                  >
                                    <span className="font-mono text-[11px]">{curr}</span>
                                    <div className="flex flex-wrap items-center gap-3 tabular-nums">
                                      <span>
                                        Exp: <Money amountMinor={exp} currency={curr} />
                                      </span>
                                      <span>
                                        Obs: <Money amountMinor={obs} currency={curr} />
                                      </span>
                                      <span>
                                        Diff:{' '}
                                        <span
                                          className={
                                            diff.startsWith('-')
                                              ? 'text-danger'
                                              : 'text-text-primary'
                                          }
                                        >
                                          {formatSignedMinorText(diff, curr)}
                                        </span>
                                      </span>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </Link>
                        );
                      })}
                      </div>
                    </div>
                  </Panel>
                </div>

                {/* Open exceptions */}
                <Panel
                  title="Open exceptions"
                  description="Severity and workflow queue breakdown."
                  actions={
                    <Link
                      to={`/orgs/${orgId}/exceptions`}
                      className="inline-flex items-center rounded-[var(--radius-sm)] border border-border bg-bg-page px-2.5 py-1 text-[12px] font-medium text-accent transition-colors hover:border-border-strong"
                    >
                      View queue
                    </Link>
                  }
                >
                  <div className="flex flex-col gap-4">
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-text-secondary">
                        <span>By severity</span>
                        <span className="tabular-nums">{summary.exceptions.openTotal} open</span>
                      </div>
                      <SegmentedDistributionBar
                        total={
                          summary.exceptions.bySeverity.high +
                          summary.exceptions.bySeverity.medium +
                          summary.exceptions.bySeverity.low
                        }
                        ariaLabel="Exception severity distribution"
                        segments={[
                          {
                            key: 'high',
                            label: 'High',
                            count: summary.exceptions.bySeverity.high,
                            color: 'var(--color-danger)',
                          },
                          {
                            key: 'medium',
                            label: 'Medium',
                            count: summary.exceptions.bySeverity.medium,
                            color: 'var(--color-warning)',
                          },
                          {
                            key: 'low',
                            label: 'Low',
                            count: summary.exceptions.bySeverity.low,
                            color: 'var(--color-border-strong)',
                          },
                        ]}
                      />
                      <div className="mt-1 flex flex-col gap-1.5 text-[13px]">
                        {(['high', 'medium', 'low'] as const).map((sev) => (
                          <div key={sev} className="flex items-center justify-between">
                            <span className="inline-flex items-center gap-2 text-text-secondary">
                              <StatusDot
                                variant={
                                  sev === 'high' ? 'danger' : sev === 'medium' ? 'warning' : 'neutral'
                                }
                              />
                              {SEVERITY_META[sev].label}
                            </span>
                            <span className="font-semibold tabular-nums text-text-primary">
                              {summary.exceptions.bySeverity[sev]}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="border-t border-border pt-3">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-text-secondary">
                        By status
                      </div>
                      <div className="mt-2 flex flex-col gap-2 text-[13px]">
                        {Object.entries(summary.exceptions.byStatus).map(([st, cnt]) => {
                          const meta =
                            st in EXCEPTION_STATUS_META
                              ? EXCEPTION_STATUS_META[st as keyof typeof EXCEPTION_STATUS_META]
                              : null;
                          const label = meta ? meta.label : st;
                          return (
                            <div key={st} className="flex items-center justify-between">
                              <span className="text-text-secondary">{label}</span>
                              <span className="font-semibold tabular-nums text-text-primary">
                                {cnt}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex items-center justify-between rounded-[var(--radius-md)] border border-border bg-bg-page px-3 py-2 text-[12px] text-text-secondary">
                      <span>Resolved in last 7 days</span>
                      <span className="font-semibold tabular-nums text-text-primary">
                        {summary.exceptions.resolvedLast7Days}
                      </span>
                    </div>
                  </div>
                </Panel>
              </div>

              {/* Trend chart */}
              <TrendChartPanel
                points={trendsQuery.data?.points ?? []}
                isLoading={trendsQuery.isLoading}
                isError={trendsQuery.isError}
                errorMessage={
                  trendsQuery.error instanceof ApiError
                    ? `${trendsQuery.error.detail} (request_id: ${trendsQuery.error.requestId})`
                    : trendsQuery.error instanceof Error
                      ? trendsQuery.error.message
                      : undefined
                }
                onRetry={() => void trendsQuery.refetch()}
              />
            </>
          )}

          {/* Recent activity */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Panel title="Recent imports">
              {summary.recent.imports.length === 0 ? (
                <p className="text-[13px] text-text-tertiary">No imports yet.</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {summary.recent.imports.map((imp) => (
                    <li
                      key={imp.id}
                      className="flex items-center justify-between gap-3 border-b border-border pb-2 last:border-b-0 last:pb-0"
                    >
                      <div className="min-w-0">
                        <Link
                          to={`/orgs/${orgId}/imports/${imp.id}`}
                          className="block truncate text-[13px] font-medium text-text-primary hover:underline"
                        >
                          {imp.filename}
                        </Link>
                        <div className="text-[12px] text-text-secondary">
                          {imp.sourceName}
                          {imp.rowCount !== null ? ` · ${imp.rowCount} rows` : ''}
                        </div>
                      </div>
                      <Badge
                        variant={statusBadgeVariant(
                          imp.status as Parameters<typeof statusBadgeVariant>[0],
                        )}
                        dot
                      >
                        {imp.status}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>

            <Panel title="Recent runs">
              {summary.recent.runs.length === 0 ? (
                <p className="text-[13px] text-text-tertiary">No reconciliation runs yet.</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {summary.recent.runs.map((r) => (
                    <li
                      key={r.id}
                      className="flex items-center justify-between gap-3 border-b border-border pb-2 last:border-b-0 last:pb-0"
                    >
                      <div className="min-w-0">
                        <Link
                          to={`/orgs/${orgId}/reconciliation/${r.id}`}
                          className="block truncate text-[13px] font-medium tabular-nums text-text-primary hover:underline"
                        >
                          As of {r.asOf}
                        </Link>
                        <div className="text-[12px] tabular-nums text-text-secondary">
                          {r.transactionCount !== null ? `${r.transactionCount} transactions` : '—'}
                        </div>
                      </div>
                      <Badge variant={reconStatusVariant(r.status)} dot>
                        {r.status}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>
        </>
      ) : null}

      {/* Existing System status & Your access panels moved lower */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel
          title="System status"
          description="Live connectivity check for the Reconly API and PostgreSQL."
          actions={
            <Button
              variant="secondary"
              size="sm"
              loading={healthQuery.isFetching}
              onClick={() => void healthQuery.refetch()}
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
              Refresh
            </Button>
          }
        >
          {healthQuery.isLoading ? (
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
          ) : healthQuery.isError ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-danger/30 bg-danger-bg px-3.5 py-3"
            >
              <div className="flex items-center gap-2.5">
                <StatusDot variant="danger" />
                <div>
                  <p className="text-[13px] font-medium text-danger">API is unreachable</p>
                  <p className="text-[12px] text-text-secondary">
                    {healthQuery.error instanceof Error
                      ? healthQuery.error.message
                      : 'Unable to reach /api/v1/health. Verify the API server is running.'}
                  </p>
                </div>
              </div>
              <Button variant="secondary" size="sm" onClick={() => void healthQuery.refetch()}>
                Retry
              </Button>
            </div>
          ) : healthQuery.data ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex items-center justify-between rounded-[var(--radius-md)] border border-border px-3.5 py-3">
                <div>
                  <p className="text-[12px] font-medium text-text-secondary">API service</p>
                  <p className="mt-0.5 font-mono text-[12px] text-text-tertiary">
                    v{healthQuery.data.version}
                  </p>
                </div>
                <Badge variant={healthQuery.data.status === 'ok' ? 'success' : 'warning'}>
                  {healthQuery.data.status === 'ok' ? 'Operational' : 'Degraded'}
                </Badge>
              </div>
              <div className="flex items-center justify-between rounded-[var(--radius-md)] border border-border px-3.5 py-3">
                <div>
                  <p className="text-[12px] font-medium text-text-secondary">Database</p>
                  <p className="mt-0.5 text-[12px] text-text-tertiary">PostgreSQL 16</p>
                </div>
                <Badge
                  variant={healthQuery.data.checks.database === 'up' ? 'success' : 'danger'}
                >
                  {healthQuery.data.checks.database === 'up' ? 'Connected' : 'Down'}
                </Badge>
              </div>
            </div>
          ) : null}
        </Panel>

        <Panel title="Your access" description={`Role in ${orgName}: ${formatRoleLabel(role)}`}>
          <ul className="grid gap-2 sm:grid-cols-2">
            {allowedCapabilities.map((action) => (
              <li
                key={action}
                className="flex items-start gap-2 rounded-[var(--radius-md)] border border-border px-3 py-2 text-[12px]"
              >
                <Check
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success"
                  strokeWidth={2}
                  aria-hidden="true"
                />
                <span className="text-text-primary">{ACTION_DESCRIPTIONS[action]}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  );
}
