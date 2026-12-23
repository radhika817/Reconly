import { useEffect, useState } from 'react';
import type { ImportBatch } from '@reconly/shared';
import { useMutation } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, RefreshCw } from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  Button,
  Dialog,
  Panel,
  Spinner,
  Tooltip,
} from '../../components/ui';
import { ApiError, NetworkError } from '../../lib/api';
import { usePermission } from '../auth/permissions';
import { triggerImportCommit } from './api';
import { formatTimestamp } from './formatters';
import { useJob } from './useJob';

export interface CommitSectionProps {
  orgId: string;
  batch: ImportBatch;
  timeZone: string;
  onBatchUpdated: () => void;
  onReload: () => void;
}

export function CommitSection({
  orgId,
  batch,
  timeZone,
  onBatchUpdated,
  onReload,
}: CommitSectionProps) {
  const canUploadCommit = usePermission('imports.upload_commit');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [commitJobId, setCommitJobId] = useState<string | null>(null);
  const [handledJobId, setHandledJobId] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<{
    message: string;
    requestId?: string;
    isConflict?: boolean;
  } | null>(null);

  const jobQuery = useJob(orgId, commitJobId);
  const job = jobQuery.data;
  const isJobRunning =
    Boolean(commitJobId) &&
    (!job || job.status === 'queued' || job.status === 'running');

  useEffect(() => {
    if (
      job &&
      job.status === 'succeeded' &&
      commitJobId &&
      handledJobId !== commitJobId
    ) {
      setHandledJobId(commitJobId);
      setCommitJobId(null);
      onBatchUpdated();
    }
  }, [job, commitJobId, handledJobId, onBatchUpdated]);

  const commitMutation = useMutation({
    mutationFn: () => {
      const key =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random()}`;
      return triggerImportCommit(orgId, batch.id, {
        version: batch.version,
        idempotencyKey: key,
      });
    },
    onSuccess: (res) => {
      setSubmitError(null);
      setConfirmOpen(false);
      setCommitJobId(res.jobId);
    },
    onError: (err) => {
      setConfirmOpen(false);
      if (err instanceof ApiError) {
        if (err.status === 409 && err.code === 'version_conflict') {
          setSubmitError({
            message: 'This import changed while you were reviewing it. Reload before committing.',
            requestId: err.requestId,
            isConflict: true,
          });
        } else {
          setSubmitError({
            message: err.detail || err.title,
            requestId: err.requestId,
          });
        }
      } else if (err instanceof NetworkError) {
        setSubmitError({ message: 'Cannot reach the server' });
      } else {
        setSubmitError({ message: 'Failed to start commit.' });
      }
    },
  });

  if (batch.status !== 'validated' && batch.status !== 'committed') {
    return null;
  }

  const validCount =
    batch.validationReport?.validRecords ?? batch.validRowCount ?? 0;
  const rejectedCount =
    batch.validationReport?.rejectedRecords ?? batch.errorCount ?? 0;
  const duplicateCount =
    batch.validationReport?.duplicateRecords ?? batch.duplicateRowCount ?? 0;
  const allRejected = Boolean(batch.validationReport?.allRecordsRejected);

  if (batch.status === 'committed') {
    return (
      <Panel
        title="Committed summary"
        description="Immutable source records created from this import."
        actions={
          <Link
            to={`/orgs/${orgId}/imports`}
            className="inline-flex items-center gap-1.5 text-[12px] font-medium text-accent hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
            Back to Imports
          </Link>
        }
      >
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-2 text-[13px] text-text-primary">
            <CheckCircle2
              className="h-4 w-4 text-success"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span>
              Import committed
              {batch.committedAt ? (
                <>
                  {' '}
                  on{' '}
                  <Tooltip content={batch.committedAt}>
                    <span className="font-medium tabular-nums">
                      {formatTimestamp(batch.committedAt, timeZone)}
                    </span>
                  </Tooltip>
                </>
              ) : null}
              .
            </span>
          </div>

          <dl className="grid grid-cols-2 gap-4 rounded-[var(--radius-md)] border border-border bg-surface-subtle p-3.5 sm:grid-cols-4">
            <div>
              <dt className="text-[11px] font-medium uppercase tracking-[0.04em] text-text-secondary">
                Committed
              </dt>
              <dd className="mt-0.5 text-[18px] font-semibold text-text-primary tabular-nums">
                {(batch.committedRowCount ?? 0).toLocaleString()}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] font-medium uppercase tracking-[0.04em] text-text-secondary">
                Skipped (existing)
              </dt>
              <dd className="mt-0.5 text-[18px] font-semibold text-text-secondary tabular-nums">
                {(batch.skippedExistingCount ?? 0).toLocaleString()}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] font-medium uppercase tracking-[0.04em] text-text-secondary">
                Skipped (rejected)
              </dt>
              <dd className="mt-0.5 text-[18px] font-semibold text-text-secondary tabular-nums">
                {(batch.skippedRejectedCount ?? 0).toLocaleString()}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] font-medium uppercase tracking-[0.04em] text-text-secondary">
                Skipped (in-file duplicates)
              </dt>
              <dd className="mt-0.5 text-[18px] font-semibold text-text-secondary tabular-nums">
                {(batch.duplicateRowCount ?? 0).toLocaleString()}
              </dd>
            </div>
          </dl>
        </div>
      </Panel>
    );
  }

  const progressDone = job?.progress.done ?? 0;
  const progressTotal = job?.progress.total ?? null;
  const progressPercent =
    progressTotal && progressTotal > 0
      ? Math.min(100, Math.round((progressDone / progressTotal) * 100))
      : null;

  return (
    <>
      <Panel
        title="Commit import"
        description="Write validated records into the immutable transaction ledger."
        actions={
          canUploadCommit ? (
            <Button
              type="button"
              variant="primary"
              disabled={allRejected || commitMutation.isPending || isJobRunning}
              loading={commitMutation.isPending || isJobRunning}
              onClick={() => setConfirmOpen(true)}
            >
              Commit import
            </Button>
          ) : undefined
        }
      >
        <div className="flex flex-col gap-3">
          <p className="text-[13px] text-text-primary tabular-nums">
            <strong>{validCount.toLocaleString()}</strong> records will be imported.{' '}
            <strong>{rejectedCount.toLocaleString()}</strong> rejected records will be skipped.
            {duplicateCount > 0 && (
              <>
                {' '}
                <strong>{duplicateCount.toLocaleString()}</strong> in-file duplicate records will be skipped.
              </>
            )}
          </p>

          {submitError && (
            <div
              role="alert"
              className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-danger/30 bg-danger-bg px-3 py-2.5 text-[12px] text-danger sm:flex-row sm:items-center sm:justify-between"
            >
              <div>
                <p className="font-medium">{submitError.message}</p>
                {submitError.requestId && (
                  <p className="mt-0.5 font-mono text-[11px] text-text-tertiary">
                    Request ID: {submitError.requestId}
                  </p>
                )}
              </div>
              {submitError.isConflict && (
                <Button type="button" variant="secondary" size="sm" onClick={onReload}>
                  Reload
                </Button>
              )}
            </div>
          )}

          {isJobRunning && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between text-[12px] text-text-secondary tabular-nums">
                <span className="inline-flex items-center gap-2">
                  <Spinner size="sm" />
                  Committing records…
                </span>
                <span>
                  {progressTotal !== null
                    ? `${progressDone.toLocaleString()} / ${progressTotal.toLocaleString()} (${progressPercent}%)`
                    : `${progressDone.toLocaleString()} processed`}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="Commit progress"
                aria-valuemin={0}
                aria-valuemax={progressTotal ?? undefined}
                aria-valuenow={progressTotal !== null ? progressDone : undefined}
                className="h-1.5 w-full overflow-hidden rounded-full bg-surface-subtle"
              >
                {progressPercent !== null ? (
                  <div
                    className="h-full bg-accent transition-[width] duration-150 ease-out"
                    style={{ width: `${progressPercent}%` }}
                  />
                ) : (
                  <div className="h-full w-1/3 animate-pulse bg-accent" />
                )}
              </div>
            </div>
          )}

          {job && job.status === 'failed' && (
            <div
              role="alert"
              className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-danger/30 bg-danger-bg px-3 py-2.5 text-[12px] text-danger sm:flex-row sm:items-center sm:justify-between"
            >
              <div>
                <p className="font-medium">
                  {job.error?.summary ?? 'Commit job failed.'}
                </p>
                {job.error?.code && (
                  <p className="mt-0.5 font-mono text-[11px] text-text-tertiary">
                    Code: {job.error.code}
                  </p>
                )}
              </div>
              {canUploadCommit && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setConfirmOpen(true)}
                >
                  <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
                  Retry
                </Button>
              )}
            </div>
          )}
        </div>
      </Panel>

      <Dialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Commit import batch?"
        description="Committed records become part of the immutable source data and cannot be edited or deleted."
        footer={
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setConfirmOpen(false)}
              disabled={commitMutation.isPending}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              loading={commitMutation.isPending}
              onClick={() => commitMutation.mutate()}
            >
              Confirm commit
            </Button>
          </div>
        }
      >
        <dl className="grid grid-cols-1 gap-2 rounded-[var(--radius-md)] border border-border bg-surface-subtle p-3 text-[13px] tabular-nums">
          <div className="flex items-center justify-between">
            <dt className="text-text-secondary">Records to import</dt>
            <dd className="font-semibold text-text-primary">
              {validCount.toLocaleString()}
            </dd>
          </div>
          <div className="flex items-center justify-between">
            <dt className="text-text-secondary">Rejected records to skip</dt>
            <dd className="font-medium text-text-primary">
              {rejectedCount.toLocaleString()}
            </dd>
          </div>
          <div className="flex items-center justify-between">
            <dt className="text-text-secondary">In-file duplicates to skip</dt>
            <dd className="font-medium text-text-primary">
              {duplicateCount.toLocaleString()}
            </dd>
          </div>
        </dl>
      </Dialog>
    </>
  );
}

