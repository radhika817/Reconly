import { useEffect, useMemo, useState } from 'react';
import type { ImportBatch } from '@reconly/shared';
import { useMutation } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react';
import {
  Badge,
  Button,
  Panel,
  Select,
  Spinner,
  Tooltip,
} from '../../components/ui';
import { ApiError, NetworkError } from '../../lib/api';
import { usePermission } from '../auth/permissions';
import { triggerImportValidation } from './api';
import { formatTimestamp } from './formatters';
import { VALIDATION_ISSUE_LABELS } from './mapping/mapping-helpers';
import { useJob } from './useJob';

export interface ValidationSectionProps {
  orgId: string;
  batch: ImportBatch;
  timeZone: string;
  onBatchUpdated: () => void;
  onJumpToMapping?: () => void;
}

export function ValidationSection({
  orgId,
  batch,
  timeZone,
  onBatchUpdated,
  onJumpToMapping,
}: ValidationSectionProps) {
  const canUploadCommit = usePermission('imports.upload_commit');
  const [validateJobId, setValidateJobId] = useState<string | null>(null);
  const [selectedIssueCode, setSelectedIssueCode] = useState<string>('all');
  const [handledJobId, setHandledJobId] = useState<string | null>(null);

  const jobQuery = useJob(orgId, validateJobId);
  const job = jobQuery.data;
  const isJobRunning =
    Boolean(validateJobId) &&
    (!job || job.status === 'queued' || job.status === 'running');

  useEffect(() => {
    if (
      job &&
      job.status === 'succeeded' &&
      validateJobId &&
      handledJobId !== validateJobId
    ) {
      setHandledJobId(validateJobId);
      setValidateJobId(null);
      onBatchUpdated();
    }
  }, [job, validateJobId, handledJobId, onBatchUpdated]);

  const validateMutation = useMutation({
    mutationFn: () => {
      const key =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random()}`;
      return triggerImportValidation(orgId, batch.id, key);
    },
    onSuccess: (res) => {
      setValidateJobId(res.jobId);
    },
  });

  const report = batch.validationReport;

  const sortedIssues = useMemo(() => {
    if (!report) return [];
    return [...report.issueCounts].sort((a, b) => {
      if (a.severity !== b.severity) {
        return a.severity === 'error' ? -1 : 1;
      }
      return b.count - a.count;
    });
  }, [report]);

  const sampleIssueOptions = useMemo(() => {
    if (!report) return [{ value: 'all', label: 'All issue codes' }];
    const codes = Array.from(
      new Set(report.samples.flatMap((s) => s.issues.map((i) => i.code))),
    );
    return [
      { value: 'all', label: 'All issue codes' },
      ...codes.map((code) => ({
        value: code,
        label: VALIDATION_ISSUE_LABELS[code] ?? code,
      })),
    ];
  }, [report]);

  const filteredSamples = useMemo(() => {
    if (!report) return [];
    const matching =
      selectedIssueCode === 'all'
        ? report.samples
        : report.samples.filter((s) =>
            s.issues.some((i) => i.code === selectedIssueCode),
          );
    return matching.slice(0, 10);
  }, [report, selectedIssueCode]);

  const formatMutationError = (err: unknown) => {
    if (err instanceof ApiError) {
      return {
        message: err.detail || err.title,
        requestId: err.requestId,
      };
    }
    if (err instanceof NetworkError) {
      return { message: 'Cannot reach the server' };
    }
    return { message: 'Failed to start validation.' };
  };

  const triggerError = validateMutation.error
    ? formatMutationError(validateMutation.error)
    : null;

  const progressDone = job?.progress.done ?? 0;
  const progressTotal = job?.progress.total ?? null;
  const progressPercent =
    progressTotal && progressTotal > 0
      ? Math.min(100, Math.round((progressDone / progressTotal) * 100))
      : null;

  return (
    <div className="flex flex-col gap-5">
      {(batch.status === 'mapped' || batch.status === 'validated') && (
        <Panel
          title="Whole-file validation"
          description={
            batch.status === 'validated'
              ? 'Run validation again if needed, or proceed to commit below.'
              : 'Validate every row in the file against the saved mapping before committing.'
          }
          actions={
            canUploadCommit ? (
              <Button
                type="button"
                variant={batch.status === 'validated' ? 'secondary' : 'primary'}
                loading={validateMutation.isPending || isJobRunning}
                disabled={validateMutation.isPending || isJobRunning}
                onClick={() => validateMutation.mutate()}
              >
                {batch.status === 'validated' ? 'Run again' : 'Validate file'}
              </Button>
            ) : undefined
          }
        >
          {triggerError && (
            <div
              role="alert"
              className="rounded-[var(--radius-md)] border border-danger/30 bg-danger-bg px-3 py-2 text-[12px] text-danger"
            >
              <p className="font-medium">{triggerError.message}</p>
              {triggerError.requestId && (
                <p className="mt-0.5 font-mono text-[11px] text-text-tertiary">
                  Request ID: {triggerError.requestId}
                </p>
              )}
            </div>
          )}

          {isJobRunning && (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between text-[12px] text-text-secondary tabular-nums">
                <span className="inline-flex items-center gap-2">
                  <Spinner size="sm" />
                  Validating records…
                </span>
                <span>
                  {progressTotal !== null
                    ? `${progressDone.toLocaleString()} / ${progressTotal.toLocaleString()} (${progressPercent}%)`
                    : `${progressDone.toLocaleString()} processed`}
                </span>
              </div>
              <div
                role="progressbar"
                aria-label="Validation progress"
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
                  {job.error?.summary ?? 'Validation job failed.'}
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
                  onClick={() => validateMutation.mutate()}
                  loading={validateMutation.isPending}
                >
                  <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
                  Retry
                </Button>
              )}
            </div>
          )}

          {!isJobRunning && !job && !triggerError && batch.status === 'mapped' && (
            <p className="text-[13px] text-text-secondary">
              {canUploadCommit
                ? 'Start validation to check all rows for formatting, amount, and date issues.'
                : 'Waiting for an analyst or admin to run whole-file validation.'}
            </p>
          )}

          {!isJobRunning && !job && !triggerError && batch.status === 'validated' && (
            <p className="text-[13px] text-text-secondary">
              {report?.allRecordsRejected ? (
                'Every record was rejected. Fix the mapping and run validation again.'
              ) : (
                <>
                  {batch.validatedAt ? (
                    <>
                      Validated on{' '}
                      <Tooltip content={batch.validatedAt}>
                        <span className="font-medium text-text-primary tabular-nums">
                          {formatTimestamp(batch.validatedAt, timeZone)}
                        </span>
                      </Tooltip>
                      {' · '}
                    </>
                  ) : null}
                  Ready to commit.
                </>
              )}
            </p>
          )}
        </Panel>
      )}

      {report && (
        <Panel
          title="Validation report"
          description="Summary of row-level checks across the full file."
          actions={
            report.rejectedRecords > 0 ? (
              <Badge variant="warning">
                {report.rejectedRecords.toLocaleString()} rejected
              </Badge>
            ) : (
              <Badge variant="success">All records valid</Badge>
            )
          }
        >
          <div className="flex flex-col gap-5">
            {report.allRecordsRejected && (
              <div
                role="alert"
                className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-danger/30 bg-danger-bg px-3 py-2.5 text-[12px] text-danger sm:flex-row sm:items-center sm:justify-between"
              >
                <span className="inline-flex items-center gap-2 font-medium">
                  <AlertTriangle className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                  Every record was rejected. Check the mapping.
                </span>
                {onJumpToMapping && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={onJumpToMapping}
                  >
                    Jump to mapping
                  </Button>
                )}
              </div>
            )}

            {/* Summary row of five figures */}
            <dl className="grid grid-cols-2 gap-4 rounded-[var(--radius-md)] border border-border bg-surface-subtle p-3.5 sm:grid-cols-5">
              <div>
                <dt className="text-[11px] font-medium uppercase tracking-[0.04em] text-text-secondary">
                  Records
                </dt>
                <dd className="mt-0.5 text-[18px] font-semibold text-text-primary tabular-nums">
                  {report.totalRecords.toLocaleString()}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-medium uppercase tracking-[0.04em] text-text-secondary">
                  Valid
                </dt>
                <dd className="mt-0.5 inline-flex items-center gap-1.5 text-[18px] font-semibold text-text-primary tabular-nums">
                  <CheckCircle2
                    className="h-4 w-4 text-success"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  {report.validRecords.toLocaleString()}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-medium uppercase tracking-[0.04em] text-text-secondary">
                  Rejected
                </dt>
                <dd
                  className={
                    report.rejectedRecords > 0
                      ? 'mt-0.5 text-[18px] font-semibold text-danger tabular-nums'
                      : 'mt-0.5 text-[18px] font-semibold text-text-secondary tabular-nums'
                  }
                >
                  {report.rejectedRecords.toLocaleString()}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-medium uppercase tracking-[0.04em] text-text-secondary">
                  Warnings
                </dt>
                <dd
                  className={
                    report.warningRecords > 0
                      ? 'mt-0.5 text-[18px] font-semibold text-text-primary tabular-nums'
                      : 'mt-0.5 text-[18px] font-semibold text-text-secondary tabular-nums'
                  }
                >
                  {report.warningRecords.toLocaleString()}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] font-medium uppercase tracking-[0.04em] text-text-secondary">
                  Duplicates
                </dt>
                <dd
                  className={
                    report.duplicateRecords > 0
                      ? 'mt-0.5 text-[18px] font-semibold text-text-primary tabular-nums'
                      : 'mt-0.5 text-[18px] font-semibold text-text-secondary tabular-nums'
                  }
                >
                  {report.duplicateRecords.toLocaleString()}
                </dd>
              </div>
            </dl>

            {/* Issues table */}
            {sortedIssues.length > 0 && (
              <div className="flex flex-col gap-2">
                <h3 className="text-[13px] font-semibold text-text-primary">
                  Issue breakdown
                </h3>
                <div
                  tabIndex={0}
                  role="region"
                  aria-label="Validation issues"
                  className="w-full overflow-x-auto rounded-[var(--radius-md)] border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <table className="w-full border-collapse text-left text-[12px] leading-5">
                    <thead className="border-b border-border bg-surface-subtle text-text-secondary">
                      <tr>
                        <th scope="col" className="px-3 py-2 font-medium">
                          Issue
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          Severity
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          Count
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border bg-surface">
                      {sortedIssues.map((issue) => (
                        <tr key={`${issue.code}-${issue.severity}`}>
                          <td className="px-3 py-2">
                            <div className="text-text-primary">
                              {VALIDATION_ISSUE_LABELS[issue.code] ?? issue.code}
                            </div>
                            <div className="font-mono text-[11px] text-text-tertiary">
                              {issue.code}
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            <Badge
                              variant={issue.severity === 'error' ? 'danger' : 'warning'}
                            >
                              {issue.severity}
                            </Badge>
                          </td>
                          <td className="px-3 py-2 text-right font-medium text-text-primary tabular-nums">
                            {issue.count.toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Sample rows */}
            {report.samples.length > 0 && (
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
                  <div>
                    <h3 className="text-[13px] font-semibold text-text-primary">
                      Sample flagged rows
                    </h3>
                    <p className="text-[12px] text-text-secondary">
                      Up to 10 sample rows per issue code.
                    </p>
                  </div>
                  <div className="w-full sm:w-64">
                    <Select
                      label="Filter sample by issue"
                      value={selectedIssueCode}
                      options={sampleIssueOptions}
                      onChange={(e) => setSelectedIssueCode(e.target.value)}
                    />
                  </div>
                </div>

                <div
                  tabIndex={0}
                  role="region"
                  aria-label="Validation sample rows"
                  className="w-full overflow-x-auto rounded-[var(--radius-md)] border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <table className="w-full border-collapse text-left text-[12px] leading-5">
                    <thead className="border-b border-border bg-surface-subtle text-text-secondary">
                      <tr>
                        <th scope="col" className="px-3 py-2 font-medium whitespace-nowrap">
                          Record
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium whitespace-nowrap">
                          Issues
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          Cells
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border bg-surface">
                      {filteredSamples.map((sample) => (
                        <tr key={sample.recordNumber}>
                          <td className="px-3 py-2 align-top font-mono text-text-secondary tabular-nums whitespace-nowrap">
                            #{sample.recordNumber}
                          </td>
                          <td className="px-3 py-2 align-top whitespace-nowrap">
                            <ul className="flex flex-col gap-0.5">
                              {sample.issues.map((iss, idx) => (
                                <li key={`${iss.code}-${idx}`} className="text-text-primary">
                                  {VALIDATION_ISSUE_LABELS[iss.code] ?? iss.code}
                                  {iss.field ? ` (${iss.field})` : ''}
                                </li>
                              ))}
                            </ul>
                          </td>
                          <td className="px-3 py-2 align-top">
                            <div className="flex flex-wrap gap-1.5">
                              {sample.cells.map((cell, idx) => {
                                const display = cell === '' ? '∅' : cell;
                                return (
                                  <span
                                    key={idx}
                                    title={cell}
                                    className="max-w-[180px] truncate rounded-[var(--radius-sm)] border border-border bg-surface-subtle px-1.5 py-0.5 font-mono text-[11px] text-text-primary"
                                  >
                                    {display}
                                  </span>
                                );
                              })}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {report.samplesTruncated && (
                  <p className="text-[12px] text-text-secondary">
                    Showing a capped sample of flagged rows; additional rows had similar issues.
                  </p>
                )}
              </div>
            )}
          </div>
        </Panel>
      )}
    </div>
  );
}

