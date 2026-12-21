import {
  auditEventsResponseSchema,
  orgCurrentResponseSchema,
  type AuditEvent,
} from '@reconly/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Copy, RefreshCw, ScrollText } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  Button,
  DataTable,
  Dialog,
  EmptyState,
  PageHeader,
  StatusDot,
  Tooltip,
  useToast,
  type DataTableColumn,
} from '../components/ui';
import { NoAccessState, usePermission } from '../features/auth/permissions';
import { useOrg } from '../features/orgs/OrgContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { ApiError, NetworkError, apiFetch } from '../lib/api';
import { queryKeys } from '../lib/queryKeys';

const PAGE_SIZE = 50;

function formatTimestamp(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function formatJsonBlock(value: Record<string, unknown> | null): string {
  if (!value) {
    return 'null';
  }
  return JSON.stringify(value, null, 2);
}

export function AuditLogPage() {
  const { orgId, orgName } = useOrg();
  useDocumentTitle('Audit log', orgName);

  const canViewAudit = usePermission('audit.view');
  const { toast } = useToast();
  const [selectedEvent, setSelectedEvent] = useState<AuditEvent | null>(null);

  const orgDetailQuery = useQuery({
    queryKey: queryKeys.orgDetail(orgId),
    queryFn: () =>
      apiFetch(`/orgs/${orgId}`, {
        schema: orgCurrentResponseSchema,
      }),
    enabled: canViewAudit,
    staleTime: 60_000,
  });

  const auditQuery = useInfiniteQuery({
    queryKey: queryKeys.auditEvents(orgId),
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (pageParam) {
        params.set('cursor', pageParam);
      }
      return apiFetch(`/orgs/${orgId}/audit-events?${params.toString()}`, {
        schema: auditEventsResponseSchema,
      });
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    enabled: canViewAudit,
    retry: false,
  });

  const timeZone = orgDetailQuery.data?.organization.timezone ?? 'UTC';
  const rows = useMemo(
    () => auditQuery.data?.pages.flatMap((page) => page.items) ?? [],
    [auditQuery.data],
  );

  if (!canViewAudit) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader
          title="Audit log"
          description="Inspect append-only activity across organization events and decisions."
        />
        <NoAccessState action="audit.view" />
      </div>
    );
  }

  if (auditQuery.error instanceof ApiError && auditQuery.error.status === 403) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader
          title="Audit log"
          description="Inspect append-only activity across organization events and decisions."
        />
        <NoAccessState
          action="audit.view"
          code={auditQuery.error.code}
          requestId={auditQuery.error.requestId}
        />
      </div>
    );
  }

  async function handleCopyRequestId(requestId: string) {
    try {
      await navigator.clipboard.writeText(requestId);
      toast({
        title: 'Request ID copied',
        description: requestId,
        variant: 'info',
      });
    } catch {
      toast({
        title: 'Copy unavailable',
        description: requestId,
        variant: 'neutral',
      });
    }
  }

  const columns: DataTableColumn<AuditEvent>[] = [
    {
      key: 'createdAt',
      header: 'Time',
      render: (row) => (
        <Tooltip content={row.createdAt}>
          <span className="tabular-nums whitespace-nowrap text-text-secondary">
            {formatTimestamp(row.createdAt, timeZone)}
          </span>
        </Tooltip>
      ),
    },
    {
      key: 'actor',
      header: 'Actor',
      render: (row) => (
        <span className="text-text-primary">{row.actorEmail ?? 'System'}</span>
      ),
    },
    {
      key: 'action',
      header: 'Action',
      render: (row) => (
        <span className="font-mono text-[12px] text-text-primary">{row.action}</span>
      ),
    },
    {
      key: 'entity',
      header: 'Entity',
      render: (row) => (
        <span className="font-mono text-[12px] text-text-secondary whitespace-nowrap">
          {row.entityType} · {row.entityId.slice(0, 8)}
        </span>
      ),
    },
    {
      key: 'requestId',
      header: 'Request ID',
      render: (row) => (
        <Tooltip content={row.requestId}>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void handleCopyRequestId(row.requestId);
            }}
            aria-label={`Copy request ID ${row.requestId}`}
            className="inline-flex max-w-[140px] items-center gap-1.5 rounded-[var(--radius-sm)] px-1.5 py-0.5 font-mono text-[12px] text-text-secondary transition-colors duration-150 hover:bg-surface-subtle hover:text-text-primary"
          >
            <span className="truncate">{row.requestId}</span>
            <Copy className="h-3 w-3 shrink-0 text-text-tertiary" strokeWidth={1.5} />
          </button>
        </Tooltip>
      ),
    },
  ];

  const isError = auditQuery.isError;
  const err = auditQuery.error;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Audit log"
        description={`Append-only activity history for ${orgName} (${timeZone}).`}
        actions={
          <Button
            variant="secondary"
            size="sm"
            loading={auditQuery.isFetching && !auditQuery.isFetchingNextPage}
            onClick={() => void auditQuery.refetch()}
          >
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
            Refresh
          </Button>
        }
      />

      {isError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-lg)] border border-danger/30 bg-danger-bg px-4 py-3.5"
        >
          <div className="flex items-start gap-2.5">
            <StatusDot variant="danger" className="mt-1.5" />
            <div>
              <p className="text-[13px] font-medium text-danger">
                {err instanceof NetworkError
                  ? 'Cannot reach the server'
                  : 'Unable to load audit events'}
              </p>
              <p className="mt-0.5 text-[12px] text-text-secondary">
                {err instanceof ApiError
                  ? `${err.detail} (${err.code})`
                  : err instanceof Error
                    ? err.message
                    : 'An unexpected error occurred.'}
              </p>
              {err instanceof ApiError && (
                <p className="mt-1 font-mono text-[11px] text-text-tertiary">
                  Request ID: {err.requestId}
                </p>
              )}
            </div>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void auditQuery.refetch()}>
            Retry
          </Button>
        </div>
      ) : !auditQuery.isPending && rows.length === 0 ? (
        <EmptyState
          icon={<ScrollText className="h-4 w-4" strokeWidth={1.5} />}
          title="No audit events yet"
          description="Actions taken within this organization will appear here in chronological order."
        />
      ) : (
        <>
          <DataTable
            columns={columns}
            data={rows}
            rowKey={(row) => row.id}
            loading={auditQuery.isPending}
            loadingRows={6}
            onRowClick={(row) => setSelectedEvent(row)}
          />

          {auditQuery.hasNextPage && (
            <div className="flex justify-center">
              <Button
                variant="secondary"
                size="md"
                loading={auditQuery.isFetchingNextPage}
                onClick={() => void auditQuery.fetchNextPage()}
              >
                Load more
              </Button>
            </div>
          )}
        </>
      )}

      <Dialog
        open={selectedEvent !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedEvent(null);
          }
        }}
        title={selectedEvent ? selectedEvent.action : 'Audit event'}
        description={
          selectedEvent
            ? `${formatTimestamp(selectedEvent.createdAt, timeZone)} · ${selectedEvent.actorEmail ?? 'System'}`
            : undefined
        }
        footer={
          <Button variant="secondary" size="sm" onClick={() => setSelectedEvent(null)}>
            Close
          </Button>
        }
      >
        {selectedEvent && (
          <div className="flex flex-col gap-3 text-[12px]">
            <div className="grid grid-cols-2 gap-2 rounded-[var(--radius-md)] border border-border bg-surface-subtle p-2.5">
              <div>
                <p className="text-[11px] text-text-tertiary">Entity</p>
                <p className="mt-0.5 font-mono text-text-primary break-all">
                  {selectedEvent.entityType} · {selectedEvent.entityId}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-text-tertiary">Request ID</p>
                <p className="mt-0.5 font-mono text-text-primary break-all">
                  {selectedEvent.requestId}
                </p>
              </div>
            </div>

            <div>
              <p className="mb-1 text-[11px] font-medium text-text-secondary">Before</p>
              <pre className="max-h-40 overflow-auto rounded-[var(--radius-md)] border border-border bg-surface-subtle p-2.5 font-mono text-[12px] text-text-primary">
                {formatJsonBlock(selectedEvent.before)}
              </pre>
            </div>

            <div>
              <p className="mb-1 text-[11px] font-medium text-text-secondary">After</p>
              <pre className="max-h-40 overflow-auto rounded-[var(--radius-md)] border border-border bg-surface-subtle p-2.5 font-mono text-[12px] text-text-primary">
                {formatJsonBlock(selectedEvent.after)}
              </pre>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}

