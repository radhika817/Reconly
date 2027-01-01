import {
  MATCH_GROUP_OUTCOMES,
  orgCurrentResponseSchema,
  type MatchGroupResponse,
  type ReconRunStatus,
  type ReconRunSummary,
} from '@reconly/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ArrowLeft, Check, Copy, RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import {
  Badge,
  Button,
  DataTable,
  Money,
  PageHeader,
  Panel,
  Select,
  Skeleton,
  StatusDot,
  Tooltip,
  type BadgeVariant,
  type DataTableColumn,
} from '../components/ui';
import { formatTimestamp } from '../features/imports/formatters';
import { useJob } from '../features/imports/useJob';
import { useOrg } from '../features/orgs/OrgContext';
import { MatchGroupDialog } from '../features/recon/MatchGroupDialog';
import { getReconRun, listMatchGroups } from '../features/recon/api';
import { getRuleLabel, integerPercent } from '../features/recon/evidence';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { ApiError, NetworkError, apiFetch } from '../lib/api';
import { getOutcomeMeta, type ReconciliationOutcome } from '../lib/outcomes';
import { queryKeys } from '../lib/queryKeys';
import { NotFoundPage } from './NotFoundPage';

const GROUPS_PAGE_SIZE = 50;

const BAR_TINT_BY_VARIANT: Record<BadgeVariant, string> = {
  success: 'bg-success-bg',
  warning: 'bg-warning-bg',
  danger: 'bg-danger-bg',
  info: 'bg-info-bg',
  neutral: 'bg-neutral-bg',
};

function runStatusVariant(status: ReconRunStatus): BadgeVariant {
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

function getOutcomeMetaSafe(outcome: string) {
  if (outcome === 'IGNORED') {
    return getOutcomeMeta('IGNORED_OR_EXCLUDED');
  }
  return getOutcomeMeta(outcome as ReconciliationOutcome);
}

const BREAKDOWN_ORDER = [
  'MATCHED',
  'FEE_OR_TAX_DIFFERENCE',
  'AMOUNT_MISMATCH',
  'REQUIRES_REVIEW',
  'AMBIGUOUS',
  'DUPLICATE',
  'PENDING_OR_DELAYED',
  'MISSING_IN_BANK',
  'MISSING_IN_GATEWAY',
  'IGNORED',
] as const;

type BreakdownKey = (typeof BREAKDOWN_ORDER)[number];

function getSummaryCount(summary: ReconRunSummary, key: BreakdownKey): number {
  return summary[key] ?? 0;
}

export function ReconciliationRunDetailPage() {
  const { orgId, orgName } = useOrg();
  const { runId = '' } = useParams();
  const location = useLocation();
  const navState = location.state as { jobId?: string } | null;

  const [outcomeFilter, setOutcomeFilter] = useState('');
  const [stageFilter, setStageFilter] = useState('');
  const [selectedGroup, setSelectedGroup] = useState<MatchGroupResponse | null>(null);
  const [copiedId, setCopiedId] = useState(false);

  const orgDetailQuery = useQuery({
    queryKey: queryKeys.orgDetail(orgId),
    queryFn: () =>
      apiFetch(`/orgs/${orgId}`, {
        schema: orgCurrentResponseSchema,
      }),
    staleTime: 60_000,
  });

  const runQuery = useQuery({
    queryKey: queryKeys.reconRunDetail(orgId, runId),
    queryFn: () => getReconRun(orgId, runId),
    enabled: Boolean(runId),
    retry: false,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      if (status === 'queued' || status === 'running') {
        return 2000;
      }
      return false;
    },
  });

  const run = runQuery.data;
  useDocumentTitle(run ? `Run ${run.asOf}` : 'Reconciliation run', orgName);

  const isRunning = run?.status === 'queued' || run?.status === 'running';
  const jobQuery = useJob(orgId, isRunning && navState?.jobId ? navState.jobId : null);

  const groupFilters = useMemo(
    () => ({
      ...(outcomeFilter ? { outcome: outcomeFilter } : {}),
      ...(stageFilter ? { stage: stageFilter } : {}),
    }),
    [outcomeFilter, stageFilter],
  );

  const groupsQuery = useInfiniteQuery({
    queryKey: queryKeys.reconRunGroups(orgId, runId, groupFilters),
    queryFn: ({ pageParam }) =>
      listMatchGroups(orgId, runId, {
        limit: GROUPS_PAGE_SIZE,
        ...(pageParam ? { cursor: pageParam } : {}),
        ...(outcomeFilter ? { outcome: outcomeFilter } : {}),
        ...(stageFilter ? { stage: stageFilter } : {}),
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: run?.status === 'succeeded',
  });

  const groups = useMemo(
    () => groupsQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [groupsQuery.data],
  );

  if (
    runQuery.isError &&
    runQuery.error instanceof ApiError &&
    runQuery.error.status === 404
  ) {
    return <NotFoundPage />;
  }

  if (runQuery.isLoading) {
    return (
      <div className="flex flex-col gap-5">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (runQuery.isError || !run) {
    const msg =
      runQuery.error instanceof NetworkError
        ? 'Cannot reach the server.'
        : runQuery.error instanceof ApiError
          ? runQuery.error.detail
          : 'Failed to load reconciliation run.';
    return (
      <div role="alert" className="flex items-center justify-between rounded-[var(--radius-lg)] border border-border bg-surface p-4">
        <div className="flex items-center gap-2 text-[13px] text-danger">
          <StatusDot variant="danger" />
          <span>{msg}</span>
        </div>
        <Button variant="secondary" size="sm" onClick={() => void runQuery.refetch()}>
          <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
          Retry
        </Button>
      </div>
    );
  }

  const timezone = orgDetailQuery.data?.organization.timezone ?? 'Asia/Kolkata';

  const summary = run.summary;
  const totalGroups = summary
    ? BREAKDOWN_ORDER.reduce((acc, key) => acc + getSummaryCount(summary, key), 0)
    : 0;
  const matchedCount = summary ? summary.MATCHED : 0;
  const exceptionsCount = summary ? totalGroups - matchedCount : 0;
  const ambiguousCount = summary ? summary.AMBIGUOUS : 0;
  const duplicateCount = summary ? summary.DUPLICATE : 0;

  const breakdownRows = summary
    ? BREAKDOWN_ORDER.map((key) => ({
        key,
        count: getSummaryCount(summary, key),
      })).filter((r) => r.count > 0)
    : [];

  const groupColumns: DataTableColumn<MatchGroupResponse>[] = [
    {
      key: 'outcome',
      header: 'Outcome',
      render: (g) => {
        const meta = getOutcomeMetaSafe(g.outcome);
        return <Badge variant={meta.variant}>{meta.label}</Badge>;
      },
    },
    {
      key: 'stage',
      header: 'Stage',
      render: (g) => <span className="tabular-nums text-text-secondary">{g.stage}</span>,
    },
    {
      key: 'rule',
      header: 'Rule',
      render: (g) => (
        <Tooltip content={g.ruleId}>
          <span className="text-text-primary">{getRuleLabel(g.ruleId)}</span>
        </Tooltip>
      ),
    },
    {
      key: 'members',
      header: 'Members',
      align: 'right',
      render: (g) => <span className="tabular-nums text-text-primary">{g.members.length}</span>,
    },
    {
      key: 'expected',
      header: 'Expected',
      align: 'right',
      render: (g) => (
        <Money
          amountMinor={g.expectedMinor}
          currency={g.members[0]?.currency ?? 'INR'}
          highlightNegative={false}
        />
      ),
    },
    {
      key: 'observed',
      header: 'Observed',
      align: 'right',
      render: (g) => (
        <Money
          amountMinor={g.observedMinor}
          currency={g.members[0]?.currency ?? 'INR'}
          highlightNegative={false}
        />
      ),
    },
    {
      key: 'diff',
      header: 'Difference',
      align: 'right',
      render: (g) => (
        <Money amountMinor={g.diffMinor} currency={g.members[0]?.currency ?? 'INR'} />
      ),
    },
    {
      key: 'confidence',
      header: 'Confidence',
      render: (g) => <span className="text-text-secondary">{g.confidenceClass}</span>,
    },
  ];

  async function handleCopyId() {
    try {
      await navigator.clipboard.writeText(run!.id);
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 1500);
    } catch {
      // ignore clipboard error
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div>
        <Link
          to={`/orgs/${orgId}/reconciliation`}
          className="inline-flex items-center gap-1.5 text-[12px] font-medium text-text-secondary hover:text-text-primary"
        >
          <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
          Back to reconciliation
        </Link>
      </div>

      <PageHeader
        title={`Run as of ${run.asOf}`}
        description={`Rule set v${run.ruleSet.version} · Engine v${run.engineVersion} · Started by ${run.createdBy.displayName}`}
        actions={
          <div className="flex items-center gap-2">
            <Badge variant={runStatusVariant(run.status)}>
              {run.status === 'queued'
                ? 'Queued'
                : run.status === 'running'
                  ? 'Running'
                  : run.status === 'succeeded'
                    ? 'Succeeded'
                    : 'Failed'}
            </Badge>
            <Button variant="secondary" size="sm" onClick={() => void handleCopyId()}>
              {copiedId ? (
                <Check className="h-3.5 w-3.5 text-success" strokeWidth={1.5} />
              ) : (
                <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />
              )}
              <span className="font-mono text-[12px]">{run.id.slice(0, 8)}</span>
            </Button>
          </div>
        }
      />

      <div className="flex flex-wrap gap-x-6 gap-y-1 text-[12px] text-text-secondary">
        <span>
          Created:{' '}
          <span className="tabular-nums text-text-primary">
            {formatTimestamp(run.createdAt, timezone)}
          </span>
        </span>
        {run.startedAt && (
          <span>
            Started:{' '}
            <span className="tabular-nums text-text-primary">
              {formatTimestamp(run.startedAt, timezone)}
            </span>
          </span>
        )}
        {run.finishedAt && (
          <span>
            Finished:{' '}
            <span className="tabular-nums text-text-primary">
              {formatTimestamp(run.finishedAt, timezone)}
            </span>
          </span>
        )}
      </div>

      {isRunning && (
        <Panel title="Execution in progress">
          <div className="flex flex-col gap-2">
            <p className="text-[13px] text-text-secondary">
              {jobQuery.data?.progress.total
                ? `Step ${jobQuery.data.progress.done} of ${jobQuery.data.progress.total}`
                : 'Matching committed transactions…'}
            </p>
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={jobQuery.data?.progress.total ?? 100}
              aria-valuenow={
                jobQuery.data?.progress.total ? jobQuery.data.progress.done : undefined
              }
              className="h-2 w-full overflow-hidden rounded-[var(--radius-sm)] bg-surface-subtle"
            >
              <div
                className="h-full bg-accent transition-[width] duration-150 ease-out"
                style={{
                  width: jobQuery.data?.progress.total
                    ? `${integerPercent(jobQuery.data.progress.done, jobQuery.data.progress.total)}%`
                    : '45%',
                }}
              />
            </div>
          </div>
        </Panel>
      )}

      {run.status === 'failed' && (
        <Panel title="Run failed">
          <div role="alert" className="flex items-start gap-2 text-[13px] text-danger">
            <StatusDot variant="danger" className="mt-1.5" />
            <div>
              <p>{run.failure?.message ?? 'Reconciliation run failed.'}</p>
              {run.failure?.code && (
                <p className="mt-1 font-mono text-[11px] text-text-secondary">
                  Code: {run.failure.code}
                </p>
              )}
            </div>
          </div>
        </Panel>
      )}

      {run.status === 'succeeded' && summary && (
        <>
          <Panel>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
              {[
                { label: 'Transactions', value: run.transactionCount ?? 0 },
                { label: 'Groups', value: totalGroups },
                { label: 'Matched', value: matchedCount },
                { label: 'Exceptions', value: exceptionsCount },
                { label: 'Ambiguous', value: ambiguousCount },
                { label: 'Duplicates', value: duplicateCount },
              ].map((stat) => (
                <div key={stat.label}>
                  <div className="text-[12px] text-text-secondary">{stat.label}</div>
                  <div
                    className={`mt-1 text-[20px] font-semibold tabular-nums ${
                      stat.value === 0 ? 'text-text-tertiary' : 'text-text-primary'
                    }`}
                  >
                    {stat.value.toLocaleString('en-IN')}
                  </div>
                </div>
              ))}
            </div>
          </Panel>

          <Panel title="Outcome breakdown" description="Click a row to filter the groups table below.">
            {breakdownRows.length === 0 ? (
              <p className="text-[13px] text-text-secondary">No groups produced in this run.</p>
            ) : (
              <div className="flex flex-col divide-y divide-border">
                {breakdownRows.map((row) => {
                  const meta = getOutcomeMetaSafe(row.key);
                  const pct = integerPercent(row.count, totalGroups);
                  const barTint =
                    row.key === 'MATCHED' ? 'bg-success-bg' : BAR_TINT_BY_VARIANT[meta.variant];
                  const active = outcomeFilter === row.key;
                  return (
                    <button
                      key={row.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setOutcomeFilter(active ? '' : row.key)}
                      className={`flex w-full items-center gap-4 px-2 py-2.5 text-left transition-colors duration-150 hover:bg-surface-subtle ${
                        active ? 'bg-surface-subtle' : ''
                      }`}
                    >
                      <div className="w-44 shrink-0">
                        <Badge variant={meta.variant}>{meta.label}</Badge>
                      </div>
                      <div className="flex-1">
                        <div
                          aria-hidden="true"
                          className="h-2 w-full overflow-hidden rounded-[var(--radius-sm)] bg-surface-subtle"
                        >
                          <div
                            className={`h-full ${barTint}`}
                            style={{ width: `${Math.max(pct, 2)}%` }}
                          />
                        </div>
                      </div>
                      <div className="w-20 text-right text-[13px] font-medium tabular-nums text-text-primary">
                        {row.count.toLocaleString('en-IN')}
                      </div>
                      <div className="w-12 text-right text-[12px] tabular-nums text-text-secondary">
                        {pct}%
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </Panel>

          <Panel title="Match groups">
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center gap-3">
                <div className="w-52">
                  <Select
                    aria-label="Filter by outcome"
                    value={outcomeFilter}
                    onChange={(e) => setOutcomeFilter(e.target.value)}
                    options={[
                      { value: '', label: 'All outcomes' },
                      ...MATCH_GROUP_OUTCOMES.map((o) => ({
                        value: o,
                        label: getOutcomeMetaSafe(o).label,
                      })),
                    ]}
                  />
                </div>
                <div className="w-40">
                  <Select
                    aria-label="Filter by stage"
                    value={stageFilter}
                    onChange={(e) => setStageFilter(e.target.value)}
                    options={[
                      { value: '', label: 'All stages' },
                      { value: '1', label: 'Stage 1' },
                      { value: '2', label: 'Stage 2' },
                      { value: '3', label: 'Stage 3' },
                      { value: '4', label: 'Stage 4' },
                      { value: '5', label: 'Stage 5' },
                    ]}
                  />
                </div>
              </div>

              <DataTable
                columns={groupColumns}
                data={groups}
                rowKey={(g) => g.id}
                loading={groupsQuery.isLoading}
                emptyTitle="No match groups found"
                emptyDescription="Try clearing the outcome or stage filters."
                onRowClick={setSelectedGroup}
                ariaLabel="Match groups"
              />

              {groupsQuery.hasNextPage && (
                <div className="flex justify-center">
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={groupsQuery.isFetchingNextPage}
                    onClick={() => void groupsQuery.fetchNextPage()}
                  >
                    Load more
                  </Button>
                </div>
              )}
            </div>
          </Panel>
        </>
      )}

      <MatchGroupDialog
        group={selectedGroup}
        onOpenChange={(open) => {
          if (!open) setSelectedGroup(null);
        }}
      />
    </div>
  );
}
