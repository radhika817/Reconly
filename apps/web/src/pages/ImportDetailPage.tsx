import {
  orgCurrentResponseSchema,
  type ImportBatchStatus,
} from '@reconly/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Copy,
  RefreshCw,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  PageHeader,
  Panel,
  Skeleton,
  Spinner,
  StatusDot,
  Tooltip,
  useToast,
} from '../components/ui';
import { Can, usePermission } from '../features/auth/permissions';
import {
  getImport,
  getImportMapping,
  getImportPreview,
  triggerImportPreview,
} from '../features/imports/api';
import { CommitSection } from '../features/imports/CommitSection';
import { ValidationSection } from '../features/imports/ValidationSection';
import { MappingForm } from '../features/imports/mapping/MappingForm';
import { ReadOnlyMappingSummary } from '../features/imports/mapping/ReadOnlyMappingSummary';
import {
  formatBytes,
  formatImportStatusLabel,
  formatTimestamp,
  mapFailureMessage,
  mapWarningMessage,
  statusBadgeVariant,
} from '../features/imports/formatters';
import { useJob } from '../features/imports/useJob';
import { useOrg } from '../features/orgs/OrgContext';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { ApiError, NetworkError, apiFetch } from '../lib/api';
import { queryKeys } from '../lib/queryKeys';
import { NotFoundPage } from './NotFoundPage';

const LIFECYCLE_STEPS: Array<{ key: ImportBatchStatus; label: string }> = [
  { key: 'uploaded', label: 'Uploaded' },
  { key: 'previewed', label: 'Previewed' },
  { key: 'mapped', label: 'Mapped' },
  { key: 'validated', label: 'Validated' },
  { key: 'committed', label: 'Committed' },
];

const STEP_INDEX: Record<ImportBatchStatus, number> = {
  uploaded: 0,
  previewed: 1,
  mapped: 2,
  validated: 3,
  committed: 4,
  failed: 0,
  cancelled: 0,
};

export function ImportDetailPage() {
  const { importId = '' } = useParams<{ importId: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const { orgId, orgName } = useOrg();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canEditMappings = usePermission('mappings.edit');

  const initialJobId =
    (location.state as { jobId?: string } | null)?.jobId ?? null;
  const [activeJobId, setActiveJobId] = useState<string | null>(initialJobId);
  const [hasUnsavedMappingChanges, setHasUnsavedMappingChanges] = useState(false);
  const [confirmLeaveOpen, setConfirmLeaveOpen] = useState(false);
  const mappingSectionRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!hasUnsavedMappingChanges) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [hasUnsavedMappingChanges]);

  const orgDetailQuery = useQuery({
    queryKey: queryKeys.orgDetail(orgId),
    queryFn: () =>
      apiFetch(`/orgs/${orgId}`, {
        schema: orgCurrentResponseSchema,
      }),
    staleTime: 60_000,
  });

  const batchQuery = useQuery({
    queryKey: queryKeys.importDetail(orgId, importId),
    queryFn: () => getImport(orgId, importId),
    enabled: Boolean(importId),
    refetchInterval: (query) => {
      const st = query.state.data?.status;
      return st === 'uploaded' ? 2000 : false;
    },
    retry: false,
  });

  const batch = batchQuery.data;
  useDocumentTitle(batch ? batch.filename : 'Import detail', orgName);

  const previewEnabled = Boolean(
    batch &&
      (batch.status === 'previewed' ||
        batch.status === 'mapped' ||
        batch.status === 'validated' ||
        batch.status === 'committed'),
  );

  const previewQuery = useQuery({
    queryKey: queryKeys.importPreview(orgId, importId),
    queryFn: () => getImportPreview(orgId, importId),
    enabled: previewEnabled,
    retry: false,
  });

  const mappingQuery = useQuery({
    queryKey: queryKeys.importMapping(orgId, importId),
    queryFn: () => getImportMapping(orgId, importId),
    enabled: previewEnabled,
    retry: false,
  });

  const jobQuery = useJob(orgId, activeJobId);

  useEffect(() => {
    const jStatus = jobQuery.data?.status;
    if (jStatus === 'succeeded' || jStatus === 'failed') {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.importDetail(orgId, importId),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.importPreview(orgId, importId),
      });
    }
  }, [jobQuery.data?.status, orgId, importId, queryClient]);

  const retryPreviewMutation = useMutation({
    mutationFn: () => {
      const key =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      return triggerImportPreview(orgId, importId, key);
    },
    onSuccess: (res) => {
      setActiveJobId(res.jobId);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.importDetail(orgId, importId),
      });
    },
  });

  if (batchQuery.error instanceof ApiError && batchQuery.error.status === 404) {
    return <NotFoundPage />;
  }

  if (batchQuery.isLoading) {
    return (
      <div className="flex flex-col gap-6">
        <Skeleton className="h-6 w-48" />
        <Panel>
          <div className="flex flex-col gap-3">
            <Skeleton className="h-4 w-64" />
            <Skeleton className="h-4 w-40" />
          </div>
        </Panel>
      </div>
    );
  }

  if (batchQuery.isError || !batch) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Import detail" />
        <EmptyState
          icon={<StatusDot variant="danger" />}
          title={
            batchQuery.error instanceof NetworkError
              ? 'Cannot reach the server'
              : 'Failed to load import batch'
          }
          description={
            batchQuery.error instanceof Error
              ? batchQuery.error.message
              : 'An unexpected error occurred.'
          }
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void batchQuery.refetch()}
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
              Retry
            </Button>
          }
        />
      </div>
    );
  }

  const timeZone = orgDetailQuery.data?.organization.timezone ?? 'UTC';
  const currentStepIdx = STEP_INDEX[batch.status];
  const preview = previewQuery.data?.preview ?? null;

  const copySha256 = async () => {
    try {
      await navigator.clipboard.writeText(batch.sha256);
      toast({ title: 'SHA-256 copied' });
    } catch {
      toast({ title: 'Copy failed', variant: 'danger' });
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <div>
          <Link
            to={`/orgs/${orgId}/imports`}
            onClick={(e) => {
              if (hasUnsavedMappingChanges) {
                e.preventDefault();
                setConfirmLeaveOpen(true);
              }
            }}
            className="inline-flex items-center gap-1.5 text-[12px] font-medium text-text-secondary hover:text-text-primary"
          >
            <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
            Back to Imports
          </Link>
        </div>

        <PageHeader
          title={batch.filename}
          description={`${batch.sourceName} · ${batch.kind}`}
          actions={
            <Badge variant={statusBadgeVariant(batch.status)}>
              {formatImportStatusLabel(batch.status)}
            </Badge>
          }
        />

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[12px] text-text-secondary tabular-nums">
          <span>Size: {formatBytes(batch.sizeBytes)}</span>
          <span>Uploaded by: {batch.uploadedBy.displayName}</span>
          <Tooltip content={batch.createdAt}>
            <span>Uploaded: {formatTimestamp(batch.createdAt, timeZone)}</span>
          </Tooltip>
          <span className="inline-flex items-center gap-1">
            <span>SHA-256:</span>
            <Tooltip content={batch.sha256}>
              <span className="font-mono text-text-primary">
                {batch.sha256.slice(0, 12)}…
              </span>
            </Tooltip>
            <button
              type="button"
              onClick={() => void copySha256()}
              aria-label="Copy SHA-256"
              className="inline-flex h-5 w-5 items-center justify-center rounded-[var(--radius-sm)] text-text-tertiary hover:bg-surface-subtle hover:text-text-primary"
            >
              <Copy className="h-3 w-3" strokeWidth={1.5} />
            </button>
          </span>
        </div>
      </div>

      {/* Lifecycle step indicator */}
      <Panel>
        <nav aria-label="Import lifecycle">
          <ol className="flex flex-wrap items-center gap-2 sm:gap-4">
            {LIFECYCLE_STEPS.map((step, idx) => {
              const isFailed = batch.status === 'failed';
              const isCompleted = !isFailed && idx < currentStepIdx;
              const isCurrent = !isFailed && idx === currentStepIdx;

              return (
                <li key={step.key} className="flex items-center gap-2">
                  <span
                    className={clsx(
                      'inline-flex h-5 w-5 items-center justify-center rounded-full border text-[11px] font-medium tabular-nums',
                      isCompleted &&
                        'border-success bg-success-bg text-success',
                      isCurrent &&
                        'border-accent bg-accent-soft text-accent',
                      !isCompleted &&
                        !isCurrent &&
                        'border-border bg-surface-subtle text-text-tertiary',
                    )}
                  >
                    {isCompleted ? (
                      <Check className="h-3 w-3" strokeWidth={2} />
                    ) : (
                      idx + 1
                    )}
                  </span>
                  <span
                    className={clsx(
                      'text-[13px]',
                      isCurrent && 'font-semibold text-text-primary',
                      isCompleted && 'font-medium text-text-primary',
                      !isCompleted && !isCurrent && 'text-text-tertiary',
                    )}
                  >
                    {step.label}
                  </span>
                  {idx < LIFECYCLE_STEPS.length - 1 && (
                    <span
                      aria-hidden="true"
                      className="hidden h-px w-6 bg-border sm:inline-block"
                    />
                  )}
                </li>
              );
            })}
          </ol>
        </nav>

        {batch.status === 'failed' && batch.failure && (
          <div
            role="alert"
            className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-danger/30 bg-danger-bg px-3 py-2.5"
          >
            <div className="flex items-start gap-2 text-[13px] text-danger">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.5} />
              <div>
                <p className="font-medium">{mapFailureMessage(batch.failure)}</p>
                <p className="mt-0.5 font-mono text-[11px] text-text-tertiary">
                  Code: {batch.failure.code}
                </p>
              </div>
            </div>
            <Can action="imports.upload_commit">
              <Button
                variant="secondary"
                size="sm"
                loading={retryPreviewMutation.isPending}
                onClick={() => retryPreviewMutation.mutate()}
              >
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
                Retry preview
              </Button>
            </Can>
          </div>
        )}
      </Panel>

      {/* Progress state while uploaded */}
      {batch.status === 'uploaded' && (
        <Panel>
          <div className="flex items-center gap-3 text-[13px] text-text-secondary">
            <Spinner className="h-4 w-4" />
            <div>
              <p className="font-medium text-text-primary">
                Parsing and previewing file
              </p>
              <p className="text-[12px] text-text-tertiary">
                Detecting character encoding, delimiter, headers, and sample column types...
              </p>
            </div>
          </div>
        </Panel>
      )}

      {/* Validation & Commit */}
      {(batch.status === 'mapped' ||
        batch.status === 'validated' ||
        batch.status === 'committed' ||
        batch.validationReport !== null) && (
        <ValidationSection
          orgId={orgId}
          batch={batch}
          timeZone={timeZone}
          onBatchUpdated={() => {
            void queryClient.invalidateQueries({
              queryKey: queryKeys.importDetail(orgId, importId),
            });
            void queryClient.invalidateQueries({
              queryKey: ['org', orgId, 'imports'],
            });
          }}
          onJumpToMapping={() => {
            mappingSectionRef.current?.scrollIntoView({ behavior: 'smooth' });
          }}
        />
      )}

      <CommitSection
        orgId={orgId}
        batch={batch}
        timeZone={timeZone}
        onBatchUpdated={() => {
          void queryClient.invalidateQueries({
            queryKey: queryKeys.importDetail(orgId, importId),
          });
          void queryClient.invalidateQueries({
            queryKey: ['org', orgId, 'imports'],
          });
        }}
        onReload={() => {
          void batchQuery.refetch();
          void mappingQuery.refetch();
        }}
      />

      {/* Column mapping */}
      {(batch.status === 'previewed' ||
        batch.status === 'mapped' ||
        batch.status === 'validated') && (
        <div ref={mappingSectionRef}>
          {(mappingQuery.isLoading || previewQuery.isLoading) && (
            <Panel title="Column mapping">
              <div className="flex flex-col gap-3">
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-full" />
                <Skeleton className="h-8 w-2/3" />
              </div>
            </Panel>
          )}
          {mappingQuery.error && (
            <Panel title="Column mapping">
              <div className="flex items-center justify-between gap-3">
                <p className="text-[13px] text-danger">
                  Failed to load mapping configuration.
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => void mappingQuery.refetch()}
                >
                  Retry
                </Button>
              </div>
            </Panel>
          )}
          {mappingQuery.data && preview && (
            canEditMappings ? (
              <MappingForm
                orgId={orgId}
                batch={batch}
                preview={preview}
                initialMapping={mappingQuery.data}
                onSaved={() => {
                  setHasUnsavedMappingChanges(false);
                  void queryClient.invalidateQueries({
                    queryKey: queryKeys.importDetail(orgId, importId),
                  });
                  void queryClient.invalidateQueries({
                    queryKey: queryKeys.importMapping(orgId, importId),
                  });
                }}
                onReload={() => {
                  setHasUnsavedMappingChanges(false);
                  void batchQuery.refetch();
                  void mappingQuery.refetch();
                }}
                onDirtyChange={setHasUnsavedMappingChanges}
              />
            ) : (
              <ReadOnlyMappingSummary mapping={mappingQuery.data} />
            )
          )}
        </div>
      )}

      {/* Read-only mapping snapshot for committed batches */}
      {batch.status === 'committed' && mappingQuery.data && (
        <ReadOnlyMappingSummary mapping={mappingQuery.data} />
      )}

      <Dialog
        open={confirmLeaveOpen}
        onOpenChange={setConfirmLeaveOpen}
        title="Discard unsaved mapping changes?"
        description="You have unsaved changes to this column mapping. Leaving now will discard them."
        footer={
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setConfirmLeaveOpen(false)}
            >
              Keep editing
            </Button>
            <Button
              type="button"
              onClick={() => {
                setHasUnsavedMappingChanges(false);
                setConfirmLeaveOpen(false);
                navigate(`/orgs/${orgId}/imports`);
              }}
            >
              Discard changes
            </Button>
          </div>
        }
      >
        <p className="text-[13px] text-text-secondary">
          Save your mapping first if you want to keep these edits.
        </p>
      </Dialog>

      {/* Preview panel */}
      {previewEnabled && (
        <Panel
          title="File preview"
          description="Detected file structure and sample rows from the beginning of the upload."
        >
          {previewQuery.isLoading ? (
            <div className="flex flex-col gap-3">
              <Skeleton className="h-4 w-72" />
              <Skeleton className="h-40 w-full" />
            </div>
          ) : previewQuery.isError ? (
            <div className="flex items-center justify-between gap-3 text-[13px] text-danger">
              <span>Failed to load preview data.</span>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void previewQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          ) : preview ? (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap gap-x-6 gap-y-2 border-b border-border pb-3 text-[12px] text-text-secondary">
                <span>
                  Encoding:{' '}
                  <strong className="font-medium text-text-primary">
                    {preview.encoding.name}
                  </strong>
                  {preview.encoding.hasBom ? ' (BOM)' : ''}
                  {preview.encoding.assumed ? ' (assumed)' : ''}
                </span>
                <span>
                  Delimiter:{' '}
                  <strong className="font-medium text-text-primary">
                    {preview.delimiter.name}
                  </strong>{' '}
                  ({preview.delimiter.confidence} confidence)
                </span>
                <span>
                  Line ending:{' '}
                  <strong className="font-medium uppercase text-text-primary">
                    {preview.lineEnding}
                  </strong>
                </span>
                <span>
                  Columns:{' '}
                  <strong className="font-medium text-text-primary tabular-nums">
                    {preview.columns.length}
                  </strong>
                </span>
              </div>

              {preview.warnings.length > 0 && (
                <ul className="flex flex-col gap-1 rounded-[var(--radius-md)] border border-border bg-warning-bg px-3 py-2 text-[12px] text-warning">
                  {preview.warnings.map((w, idx) => (
                    <li key={`${w.code}-${idx}`}>{mapWarningMessage(w)}</li>
                  ))}
                </ul>
              )}

              <div
                tabIndex={0}
                role="region"
                aria-label="File preview rows"
                className="max-h-[420px] w-full overflow-auto rounded-[var(--radius-md)] border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <table className="w-full border-collapse text-left text-[12px] leading-5">
                  <thead className="sticky top-0 z-10 border-b border-border bg-surface-subtle">
                    <tr>
                      {preview.columns.map((col) => (
                        <th
                          key={col.index}
                          scope="col"
                          className="px-3 py-2 align-top whitespace-nowrap"
                        >
                          <div className="font-medium text-text-primary">
                            {col.name || '(empty)'}
                          </div>
                          <div className="text-[11px] font-normal text-text-secondary">
                            {col.detectedType}
                            {col.numberFormat && col.numberFormat !== 'plain'
                              ? ` · ${col.numberFormat.replace('_', ' ')}`
                              : ''}
                            {col.dateFormatCandidates && col.dateFormatCandidates.length > 0
                              ? ` · ${col.dateFormatCandidates.join(' / ')}`
                              : ''}
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {preview.rows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={Math.max(1, preview.columns.length)}
                          className="px-3 py-6 text-center text-text-tertiary"
                        >
                          No data rows in preview.
                        </td>
                      </tr>
                    ) : (
                      preview.rows.map((row, rowIdx) => (
                        <tr key={rowIdx} className="hover:bg-surface-subtle">
                          {preview.columns.map((col) => {
                            const val = row[col.index] ?? '';
                            return (
                              <td
                                key={col.index}
                                title={val}
                                className="max-w-[220px] truncate px-3 py-1.5 font-mono text-text-primary tabular-nums"
                              >
                                {val}
                              </td>
                            );
                          })}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {preview.moreRowsAvailable && (
                <p className="text-[12px] text-text-secondary">
                  Showing the first 50 rows
                </p>
              )}
            </div>
          ) : null}
        </Panel>
      )}
    </div>
  );
}

