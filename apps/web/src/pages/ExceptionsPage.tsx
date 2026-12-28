import {
  EXCEPTION_SEVERITIES,
  EXCEPTION_STATUSES,
  can,
  orgCurrentResponseSchema,
  type ExceptionListItem,
} from '@reconly/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { AlertTriangle, Download } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Badge,
  Button,
  DataTable,
  PageHeader,
  Panel,
  Select,
  Skeleton,
  StatusDot,
  type DataTableColumn,
} from '../components/ui';
import { Can } from '../features/auth/permissions';
import { ExportDialog } from '../features/exports/ExportDialog';
import {
  getExceptionsSummary,
  listAssignees,
  listExceptions,
} from '../features/exceptions/api';
import {
  EXCEPTION_STATUS_META,
  SEVERITY_META,
  formatSignedMinorText,
} from '../features/exceptions/labels';
import { useOrg } from '../features/orgs/OrgContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { ApiError, apiFetch } from '../lib/api';
import {
  RECONCILIATION_OUTCOMES,
  getOutcomeMeta,
  type ReconciliationOutcome,
} from '../lib/outcomes';
import { queryKeys } from '../lib/queryKeys';

export function ExceptionsPage() {
  const { orgId, orgName, role } = useOrg();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [exportOpen, setExportOpen] = useState(false);
  useDocumentTitle('Exceptions', orgName);

  const orgDetailQuery = useQuery({
    queryKey: queryKeys.orgDetail(orgId),
    queryFn: () => apiFetch(`/orgs/${orgId}`, { schema: orgCurrentResponseSchema }),
    staleTime: 60_000,
  });
  const defaultCurrency = orgDetailQuery.data?.organization.defaultCurrency ?? 'INR';

  const statusFilter = searchParams.get('status') ?? '';
  const outcomeFilter = searchParams.get('outcome') ?? '';
  const severityFilter = searchParams.get('severity') ?? '';
  const assigneeFilter = searchParams.get('assigneeId') ?? '';
  const pendingFilter = searchParams.get('pending') === 'approval' ? 'approval' : '';

  const canDecide = can(role, 'exceptions.decide');

  const updateFilter = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value) {
      next.set(key, value);
    } else {
      next.delete(key);
    }
    setSearchParams(next, { replace: true });
  };

  const clearFilters = () => {
    setSearchParams(new URLSearchParams(), { replace: true });
  };

  const hasFilters = Boolean(
    statusFilter || outcomeFilter || severityFilter || assigneeFilter || pendingFilter,
  );

  const summaryQuery = useQuery({
    queryKey: queryKeys.exceptionsSummary(orgId),
    queryFn: () => getExceptionsSummary(orgId),
  });

  const assigneesQuery = useQuery({
    queryKey: queryKeys.assignees(orgId),
    queryFn: () => listAssignees(orgId),
  });

  const assigneeMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of assigneesQuery.data?.items ?? []) {
      map.set(m.id, m.displayName);
    }
    return map;
  }, [assigneesQuery.data]);

  const apiAssigneeFilter =
    assigneeFilter && assigneeFilter !== 'unassigned' ? assigneeFilter : undefined;

  const listQuery = useInfiniteQuery({
    queryKey: queryKeys.exceptions(orgId, {
      status: statusFilter || undefined,
      outcome: outcomeFilter || undefined,
      severity: severityFilter || undefined,
      assigneeId: apiAssigneeFilter,
      pending: pendingFilter || undefined,
    }),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      listExceptions(orgId, {
        limit: 50,
        cursor: pageParam,
        status: statusFilter || undefined,
        outcome: outcomeFilter || undefined,
        severity: severityFilter || undefined,
        assigneeId: apiAssigneeFilter,
        pending: pendingFilter || undefined,
      }),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  const allRows = useMemo(() => {
    const raw = listQuery.data?.pages.flatMap((p) => p.items) ?? [];
    if (assigneeFilter === 'unassigned') {
      return raw.filter((r) => r.assigneeId === null);
    }
    return raw;
  }, [listQuery.data, assigneeFilter]);

  const columns: DataTableColumn<ExceptionListItem>[] = [
    {
      key: 'severity',
      header: 'Severity',
      render: (row) => {
        const meta = SEVERITY_META[row.severity];
        return (
          <Link
            to={`/orgs/${orgId}/exceptions/${row.id}`}
            onClick={(e) => e.stopPropagation()}
            className="inline-flex items-center focus-visible:underline"
          >
            <Badge variant={meta.variant} dot>
              {meta.label}
            </Badge>
          </Link>
        );
      },
    },
    {
      key: 'outcome',
      header: 'Outcome',
      render: (row) => {
        const meta = getOutcomeMeta(row.outcome as ReconciliationOutcome);
        return (
          <Badge variant={meta.variant} dot>
            {meta.label}
          </Badge>
        );
      },
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => {
        const meta = EXCEPTION_STATUS_META[row.status];
        return (
          <Badge variant={meta.variant} dot>
            {meta.label}
          </Badge>
        );
      },
    },
    {
      key: 'diff',
      header: 'Difference',
      align: 'right',
      render: (row) => {
        const displayMinor =
          row.diffMinor !== '0' ? row.diffMinor : row.basisMinor;
        const isNeg = displayMinor.startsWith('-');
        return (
          <span
            className={
              isNeg ? 'tabular-nums text-danger' : 'tabular-nums text-text-primary'
            }
          >
            {row.diffMinor !== '0'
              ? formatSignedMinorText(row.diffMinor, defaultCurrency)
              : formatSignedMinorText(row.basisMinor, defaultCurrency)}
          </span>
        );
      },
    },
    {
      key: 'members',
      header: 'Members',
      align: 'right',
      render: (row) => <span className="tabular-nums">{row.memberCount}</span>,
    },
    {
      key: 'assignee',
      header: 'Assignee',
      render: (row) =>
        row.assigneeId ? (
          <span className="text-text-primary">
            {assigneeMap.get(row.assigneeId) ?? row.assigneeId.slice(0, 8)}
          </span>
        ) : (
          <span className="text-text-tertiary">Unassigned</span>
        ),
    },
    {
      key: 'age',
      header: 'Age',
      align: 'right',
      render: (row) => (
        <span className="tabular-nums text-text-secondary">
          {row.ageDays} {row.ageDays === 1 ? 'day' : 'days'}
        </span>
      ),
    },
    {
      key: 'lastRun',
      header: 'Last run',
      render: (row) => (
        <span className="tabular-nums text-text-secondary">{row.openedAsOf}</span>
      ),
    },
  ];

  const summary = summaryQuery.data;
  const awaitingApprovalCount = summary?.byStatus?.pending_approval ?? 0;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Exceptions"
        description="Investigate discrepancies, propose resolutions, and complete four-eyes approvals."
        actions={
          <Can action="exports.create">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setExportOpen(true)}
            >
              <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
              Export these results
            </Button>
          </Can>
        }
      />

      {/* Summary strip */}
      {summaryQuery.isLoading ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {Array.from({ length: 5 }).map((_, idx) => (
            <Skeleton key={idx} className="h-[68px] w-full rounded-[var(--radius-lg)]" />
          ))}
        </div>
      ) : summary ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <Panel className="py-3">
            <div className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
              Open total
            </div>
            <div className="mt-1 text-[20px] font-semibold tabular-nums text-text-primary">
              {summary.openTotal}
            </div>
          </Panel>
          <Panel className="py-3">
            <div className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
              High severity
            </div>
            <div className="mt-1 text-[20px] font-semibold tabular-nums text-danger">
              {summary.bySeverity.high}
            </div>
          </Panel>
          <Panel className="py-3">
            <div className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
              Medium severity
            </div>
            <div className="mt-1 text-[20px] font-semibold tabular-nums text-warning">
              {summary.bySeverity.medium}
            </div>
          </Panel>
          <Panel className="py-3">
            <div className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
              Low severity
            </div>
            <div className="mt-1 text-[20px] font-semibold tabular-nums text-text-primary">
              {summary.bySeverity.low}
            </div>
          </Panel>
          <Panel className="py-3">
            <div className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
              Awaiting approval
            </div>
            <div className="mt-1 text-[20px] font-semibold tabular-nums text-text-primary">
              {awaitingApprovalCount}
            </div>
          </Panel>
        </div>
      ) : null}

      {/* Filters */}
      <Panel>
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-full sm:w-44">
            <Select
              label="Status"
              value={statusFilter}
              onChange={(e) => updateFilter('status', e.target.value)}
              options={[
                { value: '', label: 'All statuses' },
                ...EXCEPTION_STATUSES.map((s) => ({
                  value: s,
                  label: EXCEPTION_STATUS_META[s].label,
                })),
              ]}
            />
          </div>

          <div className="w-full sm:w-48">
            <Select
              label="Outcome"
              value={outcomeFilter}
              onChange={(e) => updateFilter('outcome', e.target.value)}
              options={[
                { value: '', label: 'All outcomes' },
                ...RECONCILIATION_OUTCOMES.filter((o) => o !== 'MATCHED').map((o) => ({
                  value: o,
                  label: getOutcomeMeta(o).label,
                })),
              ]}
            />
          </div>

          <div className="w-full sm:w-36">
            <Select
              label="Severity"
              value={severityFilter}
              onChange={(e) => updateFilter('severity', e.target.value)}
              options={[
                { value: '', label: 'All severities' },
                ...EXCEPTION_SEVERITIES.map((sev) => ({
                  value: sev,
                  label: SEVERITY_META[sev].label,
                })),
              ]}
            />
          </div>

          <div className="w-full sm:w-48">
            <Select
              label="Assignee"
              value={assigneeFilter}
              onChange={(e) => updateFilter('assigneeId', e.target.value)}
              options={[
                { value: '', label: 'Anyone' },
                { value: 'me', label: 'Me' },
                { value: 'unassigned', label: 'Unassigned' },
                ...(assigneesQuery.data?.items ?? []).map((m) => ({
                  value: m.id,
                  label: m.displayName,
                })),
              ]}
            />
          </div>

          {canDecide && (
            <Button
              type="button"
              variant={pendingFilter === 'approval' ? 'primary' : 'secondary'}
              size="sm"
              onClick={() =>
                updateFilter('pending', pendingFilter === 'approval' ? '' : 'approval')
              }
            >
              Awaiting my approval
            </Button>
          )}

          {hasFilters && (
            <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
              Clear filters
            </Button>
          )}
        </div>
      </Panel>

      {/* Error state */}
      {listQuery.isError && (
        <Panel>
          <div role="alert" className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <StatusDot variant="danger" />
              <span className="text-[13px] font-medium text-text-primary">
                Could not load exceptions
              </span>
            </div>
            <p className="text-[12px] text-text-secondary">
              {listQuery.error instanceof ApiError
                ? `${listQuery.error.detail} (request_id: ${listQuery.error.requestId})`
                : listQuery.error instanceof Error
                  ? listQuery.error.message
                  : 'Unexpected error'}
            </p>
            <div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void listQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          </div>
        </Panel>
      )}

      {/* Table */}
      {!listQuery.isError && (
        <DataTable
          columns={columns}
          data={allRows}
          rowKey={(row) => row.id}
          loading={listQuery.isLoading}
          loadingRows={6}
          ariaLabel="Exceptions table"
          onRowClick={(row) => navigate(`/orgs/${orgId}/exceptions/${row.id}`)}
          emptyTitle={hasFilters ? 'No exceptions match these filters' : 'No exceptions yet'}
          emptyDescription={
            hasFilters
              ? 'Try clearing or widening one of the active filters above.'
              : 'Exceptions appear automatically when a reconciliation run finds unmatched or mismatched records.'
          }
        />
      )}

      {!listQuery.isLoading && !listQuery.isError && allRows.length === 0 && (
        <div className="hidden" aria-hidden="true">
          <AlertTriangle className="h-4 w-4" />
        </div>
      )}

      {listQuery.hasNextPage && (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={listQuery.isFetchingNextPage}
            onClick={() => void listQuery.fetchNextPage()}
          >
            Load more
          </Button>
        </div>
      )}

      <ExportDialog
        orgId={orgId}
        open={exportOpen}
        onOpenChange={setExportOpen}
        initialKind="exceptions"
        initialExceptionFilters={{
          status: statusFilter || undefined,
          outcome: outcomeFilter || undefined,
          severity: severityFilter || undefined,
          assigneeId:
            apiAssigneeFilter && apiAssigneeFilter !== 'me' ? apiAssigneeFilter : undefined,
        }}
        navigateOnCreate
      />
    </div>
  );
}
