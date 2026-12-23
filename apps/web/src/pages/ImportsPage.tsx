import {
  IMPORT_BATCH_STATUSES,
  orgCurrentResponseSchema,
  type ImportBatch,
} from '@reconly/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { FileSpreadsheet, RefreshCw, Upload } from 'lucide-react';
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
  type DataTableColumn,
} from '../components/ui';
import { Can, usePermission } from '../features/auth/permissions';
import { listImports, listSources } from '../features/imports/api';
import {
  formatBytes,
  formatImportStatusLabel,
  formatTimestamp,
  statusBadgeVariant,
} from '../features/imports/formatters';
import { UploadImportDialog } from '../features/imports/UploadImportDialog';
import { useOrg } from '../features/orgs/OrgContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { ApiError, NetworkError, apiFetch } from '../lib/api';
import { queryKeys } from '../lib/queryKeys';

const PAGE_SIZE = 50;

export function ImportsPage() {
  const { orgId, orgName } = useOrg();
  const navigate = useNavigate();
  useDocumentTitle('Imports', orgName);

  const canUpload = usePermission('imports.upload_commit');
  const [statusFilter, setStatusFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [uploadOpen, setUploadOpen] = useState(false);

  const orgDetailQuery = useQuery({
    queryKey: queryKeys.orgDetail(orgId),
    queryFn: () =>
      apiFetch(`/orgs/${orgId}`, {
        schema: orgCurrentResponseSchema,
      }),
    staleTime: 60_000,
  });

  const sourcesQuery = useQuery({
    queryKey: queryKeys.sources(orgId),
    queryFn: () => listSources(orgId),
    staleTime: 60_000,
  });

  const filters = useMemo(
    () => ({
      ...(statusFilter ? { status: statusFilter } : {}),
      ...(sourceFilter ? { sourceId: sourceFilter } : {}),
    }),
    [statusFilter, sourceFilter],
  );

  const importsQuery = useInfiniteQuery({
    queryKey: queryKeys.imports(orgId, filters),
    queryFn: ({ pageParam }) =>
      listImports(orgId, {
        limit: PAGE_SIZE,
        cursor: pageParam,
        ...filters,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    retry: false,
  });

  const timeZone = orgDetailQuery.data?.organization.timezone ?? 'UTC';
  const rows = useMemo(
    () => importsQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [importsQuery.data],
  );

  const columns: DataTableColumn<ImportBatch>[] = useMemo(
    () => [
      {
        key: 'file',
        header: 'File',
        render: (row) => (
          <div className="flex flex-col">
            <span className="font-medium text-text-primary">{row.filename}</span>
            <span className="text-[11px] text-text-secondary tabular-nums">
              {formatBytes(row.sizeBytes)}
            </span>
          </div>
        ),
      },
      {
        key: 'source',
        header: 'Source',
        render: (row) => (
          <div className="flex items-center gap-1.5">
            <span className="text-text-primary">{row.sourceName}</span>
            <span className="text-[11px] uppercase tracking-[0.04em] text-text-secondary">
              {row.kind}
            </span>
          </div>
        ),
      },
      {
        key: 'status',
        header: 'Status',
        render: (row) => (
          <Badge variant={statusBadgeVariant(row.status)}>
            {formatImportStatusLabel(row.status)}
          </Badge>
        ),
      },
      {
        key: 'rows',
        header: 'Rows',
        align: 'right',
        render: (row) => {
          const count =
            row.status === 'committed'
              ? row.committedRowCount
              : row.status === 'validated'
                ? row.validRowCount
                : null;
          return (
            <span className="tabular-nums text-text-secondary">
              {count !== null ? count.toLocaleString() : '—'}
            </span>
          );
        },
      },
      {
        key: 'uploadedBy',
        header: 'Uploaded by',
        render: (row) => (
          <span className="text-text-secondary">{row.uploadedBy.displayName}</span>
        ),
      },
      {
        key: 'uploadedAt',
        header: 'Uploaded',
        render: (row) => (
          <Tooltip content={row.createdAt}>
            <span className="whitespace-nowrap tabular-nums text-text-secondary">
              {formatTimestamp(row.createdAt, timeZone)}
            </span>
          </Tooltip>
        ),
      },
    ],
    [timeZone],
  );

  const hasFilters = Boolean(statusFilter || sourceFilter);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Imports"
        description="Upload gateway and bank CSV files, inspect detected structure, and track batch status."
        actions={
          <Can action="imports.upload_commit">
            <Button
              variant="primary"
              size="sm"
              onClick={() => setUploadOpen(true)}
            >
              <Upload className="h-3.5 w-3.5" strokeWidth={1.5} />
              Upload file
            </Button>
          </Can>
        }
      />

      <div className="flex flex-wrap items-end gap-3">
        <div className="w-44">
          <Select
            label="Status"
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            options={[
              { value: '', label: 'All statuses' },
              ...IMPORT_BATCH_STATUSES.map((s) => ({
                value: s,
                label: formatImportStatusLabel(s),
              })),
            ]}
          />
        </div>
        <div className="w-56">
          <Select
            label="Source"
            aria-label="Filter by source"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            options={[
              { value: '', label: 'All sources' },
              ...(sourcesQuery.data?.items ?? []).map((s) => ({
                value: s.id,
                label: `${s.name} (${s.kind})`,
              })),
            ]}
          />
        </div>
      </div>

      {importsQuery.isError ? (
        <EmptyState
          icon={<StatusDot variant="danger" />}
          title={
            importsQuery.error instanceof NetworkError
              ? 'Cannot reach the server'
              : 'Failed to load imports'
          }
          description={
            importsQuery.error instanceof Error
              ? importsQuery.error.message
              : 'An unexpected error occurred while loading imports.'
          }
          action={
            <div className="flex flex-col items-center gap-3">
              {importsQuery.error instanceof ApiError && (
                <p className="font-mono text-[11px] text-text-tertiary">
                  Code: {importsQuery.error.code} · Request ID: {importsQuery.error.requestId}
                </p>
              )}
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void importsQuery.refetch()}
              >
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
                Retry
              </Button>
            </div>
          }
        />
      ) : !importsQuery.isLoading && rows.length === 0 ? (
        <EmptyState
          icon={<FileSpreadsheet className="h-4 w-4" strokeWidth={1.5} />}
          title={hasFilters ? 'No matching imports' : 'No imports yet'}
          description={
            hasFilters
              ? 'Try clearing or changing your status and source filters.'
              : 'Upload a gateway or bank CSV file to begin.'
          }
          action={
            !hasFilters && canUpload ? (
              <Button
                variant="primary"
                size="sm"
                onClick={() => setUploadOpen(true)}
              >
                <Upload className="h-3.5 w-3.5" strokeWidth={1.5} />
                Upload file
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <DataTable
            columns={columns}
            data={rows}
            rowKey={(row) => row.id}
            loading={importsQuery.isLoading}
            loadingRows={6}
            onRowClick={(row) => navigate(`/orgs/${orgId}/imports/${row.id}`)}
          />

          {importsQuery.hasNextPage && (
            <div className="flex items-center justify-center">
              <Button
                variant="secondary"
                size="sm"
                loading={importsQuery.isFetchingNextPage}
                onClick={() => void importsQuery.fetchNextPage()}
              >
                Load more
              </Button>
            </div>
          )}
        </>
      )}

      <UploadImportDialog
        orgId={orgId}
        open={uploadOpen}
        onOpenChange={setUploadOpen}
      />
    </div>
  );
}

