import {
  orgCurrentResponseSchema,
  type ExportKind,
  type ExportResponse,
  type ExportStatus,
} from '@reconly/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Download, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  Badge,
  Button,
  DataTable,
  PageHeader,
  Panel,
  StatusDot,
  Tooltip,
  type BadgeVariant,
  type DataTableColumn,
} from '../components/ui';
import { Can } from '../features/auth/permissions';
import { ExportDialog } from '../features/exports/ExportDialog';
import { formatRelativeExpiry, listExports } from '../features/exports/api';
import { formatBytes, formatTimestamp } from '../features/imports/formatters';
import { useOrg } from '../features/orgs/OrgContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { ApiError, apiFetch } from '../lib/api';
import { queryKeys } from '../lib/queryKeys';

const EXPORT_KIND_LABELS: Record<ExportKind, string> = {
  exceptions: 'Exceptions',
  transactions: 'Transactions',
  run_results: 'Run results',
};

const EXPORT_STATUS_META: Record<ExportStatus, { label: string; variant: BadgeVariant }> = {
  queued: { label: 'Queued', variant: 'info' },
  running: { label: 'Running', variant: 'info' },
  succeeded: { label: 'Succeeded', variant: 'success' },
  failed: { label: 'Failed', variant: 'danger' },
  expired: { label: 'Expired', variant: 'neutral' },
};

export function ReportsPage() {
  const { orgId, orgName, role } = useOrg();
  useDocumentTitle('Reports', orgName);
  const [dialogOpen, setDialogOpen] = useState(false);

  const orgDetailQuery = useQuery({
    queryKey: queryKeys.orgDetail(orgId),
    queryFn: () => apiFetch(`/orgs/${orgId}`, { schema: orgCurrentResponseSchema }),
    staleTime: 60_000,
  });
  const timezone = orgDetailQuery.data?.organization.timezone ?? 'Asia/Kolkata';

  const exportsQuery = useInfiniteQuery({
    queryKey: queryKeys.exports(orgId),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => listExports(orgId, { limit: 50, cursor: pageParam }),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    refetchInterval: (query) => {
      const items = query.state.data?.pages.flatMap((p) => p.items) ?? [];
      const hasActive = items.some((e) => e.status === 'queued' || e.status === 'running');
      return hasActive ? 2000 : false;
    },
  });

  const rows = useMemo(
    () => exportsQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [exportsQuery.data],
  );

  const columns: DataTableColumn<ExportResponse>[] = [
    {
      key: 'filename',
      header: 'File',
      render: (r) => (
        <span className="font-mono text-[12px] text-text-primary">{r.filename}</span>
      ),
    },
    {
      key: 'kind',
      header: 'Kind',
      render: (r) => <span className="text-text-secondary">{EXPORT_KIND_LABELS[r.kind]}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => {
        const meta = EXPORT_STATUS_META[r.status];
        return (
          <div className="flex flex-col gap-0.5">
            <Badge variant={meta.variant} dot>
              {meta.label}
            </Badge>
            {r.status === 'failed' && r.failure && (
              <span className="text-[11px] text-danger">{r.failure.message}</span>
            )}
          </div>
        );
      },
    },
    {
      key: 'rows',
      header: 'Rows',
      align: 'right',
      render: (r) => (
        <span className="tabular-nums text-text-secondary">
          {r.rowCount !== null ? r.rowCount : '—'}
        </span>
      ),
    },
    {
      key: 'size',
      header: 'Size',
      align: 'right',
      render: (r) => (
        <span className="tabular-nums text-text-secondary">
          {r.sizeBytes !== null ? formatBytes(r.sizeBytes) : '—'}
        </span>
      ),
    },
    {
      key: 'created',
      header: 'Created',
      render: (r) => (
        <Tooltip content={r.createdAt}>
          <span className="tabular-nums text-text-secondary">
            {formatTimestamp(r.createdAt, timezone)}
          </span>
        </Tooltip>
      ),
    },
    {
      key: 'expires',
      header: 'Expires',
      render: (r) => {
        if (r.status === 'expired') {
          return <span className="text-text-tertiary">Expired</span>;
        }
        if (!r.expiresAt) {
          return <span className="text-text-tertiary">—</span>;
        }
        return (
          <Tooltip content={formatTimestamp(r.expiresAt, timezone)}>
            <span className="tabular-nums text-text-secondary">
              {formatRelativeExpiry(r.expiresAt)}
            </span>
          </Tooltip>
        );
      },
    },
    {
      key: 'createdBy',
      header: 'Created by',
      render: (r) => <span className="text-text-secondary">{r.createdBy.displayName}</span>,
    },
    {
      key: 'download',
      header: 'Download',
      align: 'right',
      render: (r) =>
        r.status === 'succeeded' && r.downloadUrl ? (
          <a
            href={r.downloadUrl}
            download={r.filename}
            className="inline-flex h-7 items-center gap-1.5 rounded-[var(--radius-md)] border border-border bg-surface px-2.5 text-[12px] font-medium text-text-primary transition-colors hover:border-border-strong hover:bg-surface-subtle"
          >
            <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
            Download
          </a>
        ) : (
          <span className="text-text-tertiary">—</span>
        ),
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Reports"
        description="Generate and download CSV exports of exceptions, transactions, and reconciliation runs."
        actions={
          <Can action="exports.create">
            <Button type="button" variant="primary" size="sm" onClick={() => setDialogOpen(true)}>
              <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
              New export
            </Button>
          </Can>
        }
      />

      <p className="text-[12px] text-text-secondary">
        {role === 'admin'
          ? 'As an admin, you can view and download all exports in this organization.'
          : 'You see exports you created. Exports expire automatically after 24 hours.'}
      </p>

      {exportsQuery.isError && (
        <Panel>
          <div role="alert" className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <StatusDot variant="danger" />
              <span className="text-[13px] font-medium text-text-primary">
                Could not load exports
              </span>
            </div>
            <p className="text-[12px] text-text-secondary">
              {exportsQuery.error instanceof ApiError
                ? `${exportsQuery.error.detail} (request_id: ${exportsQuery.error.requestId})`
                : exportsQuery.error instanceof Error
                  ? exportsQuery.error.message
                  : 'Unexpected error'}
            </p>
            <div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void exportsQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          </div>
        </Panel>
      )}

      {!exportsQuery.isError && (
        <DataTable
          columns={columns}
          data={rows}
          rowKey={(r) => r.id}
          loading={exportsQuery.isLoading}
          loadingRows={5}
          ariaLabel="Exports table"
          emptyTitle="No exports yet"
          emptyDescription="Create a CSV export to download exceptions, transactions, or reconciliation run results."
        />
      )}

      {exportsQuery.hasNextPage && (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={exportsQuery.isFetchingNextPage}
            onClick={() => void exportsQuery.fetchNextPage()}
          >
            Load more
          </Button>
        </div>
      )}

      <ExportDialog orgId={orgId} open={dialogOpen} onOpenChange={setDialogOpen} />
    </div>
  );
}

