import {
  RECON_RUN_STATUSES,
  orgCurrentResponseSchema,
  type ReconRunResponse,
  type ReconRunStatus,
  type ReconRunSummary,
} from '@reconly/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { GitCompareArrows, Plus, RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  PageHeader,
  Select,
  StatusDot,
  Tooltip,
  type BadgeVariant,
  type DataTableColumn,
} from '../components/ui';
import { Can } from '../features/auth/permissions';
import { formatTimestamp } from '../features/imports/formatters';
import { useOrg } from '../features/orgs/OrgContext';
import { NewRunDialog } from '../features/recon/NewRunDialog';
import { listReconRuns } from '../features/recon/api';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { ApiError, NetworkError, apiFetch } from '../lib/api';
import { queryKeys } from '../lib/queryKeys';

const PAGE_SIZE = 50;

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

function runStatusLabel(status: ReconRunStatus): string {
  switch (status) {
    case 'queued':
      return 'Queued';
    case 'running':
      return 'Running';
    case 'succeeded':
      return 'Succeeded';
    case 'failed':
      return 'Failed';
  }
}

function countNonMatchedGroups(summary: ReconRunSummary | null): number | null {
  if (!summary) return null;
  return (
    summary.FEE_OR_TAX_DIFFERENCE +
    summary.AMOUNT_MISMATCH +
    summary.AMBIGUOUS +
    summary.REQUIRES_REVIEW +
    summary.MISSING_IN_BANK +
    summary.MISSING_IN_GATEWAY +
    summary.PENDING_OR_DELAYED +
    summary.DUPLICATE +
    (summary.IGNORED ?? 0)
  );
}

export function ReconciliationPage() {
  const { orgId, orgName } = useOrg();
  const navigate = useNavigate();
  useDocumentTitle('Reconciliation', orgName);

  const [statusFilter, setStatusFilter] = useState('');
  const [newRunOpen, setNewRunOpen] = useState(false);

  const orgDetailQuery = useQuery({
    queryKey: queryKeys.orgDetail(orgId),
    queryFn: () =>
      apiFetch(`/orgs/${orgId}`, {
        schema: orgCurrentResponseSchema,
      }),
    staleTime: 60_000,
  });

  const filters = useMemo(
    () => ({
      ...(statusFilter ? { status: statusFilter } : {}),
    }),
    [statusFilter],
  );

  const runsQuery = useInfiniteQuery({
    queryKey: queryKeys.reconRuns(orgId, filters),
    queryFn: ({ pageParam }) =>
      listReconRuns(orgId, {
        limit: PAGE_SIZE,
        ...(pageParam ? { cursor: pageParam } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  const items = useMemo(
    () => runsQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [runsQuery.data],
  );

  const timezone = orgDetailQuery.data?.organization.timezone ?? 'Asia/Kolkata';

  const columns: DataTableColumn<ReconRunResponse>[] = [
    {
      key: 'asOf',
      header: 'As of',
      render: (run) => <span className="tabular-nums font-medium text-text-primary">{run.asOf}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (run) => (
        <Badge variant={runStatusVariant(run.status)}>{runStatusLabel(run.status)}</Badge>
      ),
    },
    {
      key: 'ruleSet',
      header: 'Rule set',
      render: (run) => (
        <span className="font-mono text-[12px] text-text-secondary">v{run.ruleSet.version}</span>
      ),
    },
    {
      key: 'transactions',
      header: 'Transactions',
      align: 'right',
      render: (run) => (
        <span className="tabular-nums text-text-primary">
          {run.transactionCount !== null ? run.transactionCount.toLocaleString('en-IN') : '—'}
        </span>
      ),
    },
    {
      key: 'matched',
      header: 'Matched',
      align: 'right',
      render: (run) => (
        <span className="tabular-nums text-text-primary">
          {run.summary ? run.summary.MATCHED.toLocaleString('en-IN') : '—'}
        </span>
      ),
    },
    {
      key: 'exceptions',
      header: 'Exceptions',
      align: 'right',
      render: (run) => {
        const excCount = countNonMatchedGroups(run.summary);
        return (
          <span className="tabular-nums text-text-primary">
            {excCount !== null ? excCount.toLocaleString('en-IN') : '—'}
          </span>
        );
      },
    },
    {
      key: 'startedBy',
      header: 'Started by',
      render: (run) => (
        <span className="text-text-secondary">{run.createdBy.displayName}</span>
      ),
    },
    {
      key: 'createdAt',
      header: 'Created',
      render: (run) => (
        <Tooltip content={run.createdAt}>
          <span className="tabular-nums text-text-secondary">
            {formatTimestamp(run.createdAt, timezone)}
          </span>
        </Tooltip>
      ),
    },
  ];

  let errorMessage: string | null = null;
  let errorRequestId: string | undefined;
  if (runsQuery.isError) {
    if (runsQuery.error instanceof NetworkError) {
      errorMessage = 'Cannot reach the server.';
    } else if (runsQuery.error instanceof ApiError) {
      errorMessage = runsQuery.error.detail;
      errorRequestId = runsQuery.error.requestId;
    } else {
      errorMessage = 'Failed to load reconciliation runs.';
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Reconciliation"
        description="Execute deterministic matching runs and inspect match groups."
        actions={
          <Can action="recon.run">
            <Button size="sm" onClick={() => setNewRunOpen(true)}>
              <Plus className="h-4 w-4" strokeWidth={1.5} />
              New run
            </Button>
          </Can>
        }
      />

      <div className="flex flex-wrap items-center gap-3">
        <div className="w-44">
          <Select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            options={[
              { value: '', label: 'All statuses' },
              ...RECON_RUN_STATUSES.map((s) => ({
                value: s,
                label: runStatusLabel(s),
              })),
            ]}
          />
        </div>
      </div>

      {errorMessage ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-4 rounded-[var(--radius-lg)] border border-border bg-surface px-4 py-3"
        >
          <div className="flex items-center gap-2 text-[13px] text-danger">
            <StatusDot variant="danger" />
            <span>{errorMessage}</span>
            {errorRequestId && (
              <span className="font-mono text-[11px] text-text-secondary">
                ({errorRequestId})
              </span>
            )}
          </div>
          <Button variant="secondary" size="sm" onClick={() => void runsQuery.refetch()}>
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
            Retry
          </Button>
        </div>
      ) : !runsQuery.isLoading && items.length === 0 && !statusFilter ? (
        <EmptyState
          icon={<GitCompareArrows className="h-5 w-5" strokeWidth={1.5} />}
          title="No reconciliation runs yet"
          description="Start a reconciliation run to match committed gateway and bank transactions."
          action={
            <Can action="recon.run">
              <Button size="sm" onClick={() => setNewRunOpen(true)}>
                <Plus className="h-4 w-4" strokeWidth={1.5} />
                New run
              </Button>
            </Can>
          }
        />
      ) : (
        <>
          <DataTable
            columns={columns}
            data={items}
            rowKey={(r) => r.id}
            loading={runsQuery.isLoading}
            emptyTitle="No reconciliation runs match this filter"
            emptyDescription="Try clearing the status filter."
            onRowClick={(run) => navigate(`/orgs/${orgId}/reconciliation/${run.id}`)}
            ariaLabel="Reconciliation runs"
          />

          {runsQuery.hasNextPage && (
            <div className="flex justify-center">
              <Button
                variant="secondary"
                size="sm"
                loading={runsQuery.isFetchingNextPage}
                onClick={() => void runsQuery.fetchNextPage()}
              >
                Load more
              </Button>
            </div>
          )}
        </>
      )}

      <NewRunDialog
        open={newRunOpen}
        onOpenChange={setNewRunOpen}
        orgId={orgId}
        orgTimezone={timezone}
      />
    </div>
  );
}
