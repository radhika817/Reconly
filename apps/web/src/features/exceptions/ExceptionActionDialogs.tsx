import {
  EXCLUDE_REASON_CODES,
  RESOLVE_REASON_CODES,
  requiresApproval,
  type ExceptionDetailResponse,
  type WorkflowAction,
} from '@reconly/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Button, Dialog, Money, Select, StatusDot, Textarea, useToast } from '../../components/ui';
import { ApiError, NetworkError } from '../../lib/api';
import { queryKeys } from '../../lib/queryKeys';
import { getActiveRuleSet } from '../recon/api';
import {
  addExceptionNote,
  approveExceptionDecision,
  assignException,
  listAssignees,
  proposeExceptionDecision,
  rejectExceptionDecision,
  reopenException,
  startException,
} from './api';
import {
  EXCLUDE_REASON_LABELS,
  RESOLVE_REASON_LABELS,
  WORKFLOW_ACTION_META,
} from './labels';

export interface ExceptionActionDialogsProps {
  orgId: string;
  currency: string;
  detail: ExceptionDetailResponse;
  activeAction: WorkflowAction | null;
  initialNote?: string;
  onClose: () => void;
}

export function ExceptionActionDialogs({
  orgId,
  currency,
  detail,
  activeAction,
  initialNote,
  onClose,
}: ExceptionActionDialogsProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const exception = detail.exception;

  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => crypto.randomUUID());
  const [assigneeId, setAssigneeId] = useState<string>(exception.assigneeId ?? '');
  const [note, setNote] = useState('');
  const [reasonCode, setReasonCode] = useState<string>('');
  const [reasonText, setReasonText] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<{
    message: string;
    requestId?: string;
    isVersionConflict?: boolean;
  } | null>(null);

  const isOpen = activeAction !== null;
  const isAssign = activeAction === 'assign' || activeAction === 'unassign';
  const isPropose = activeAction === 'propose_resolve' || activeAction === 'propose_exclude';
  const proposeAction = activeAction === 'propose_exclude' ? 'exclude' : 'resolve';

  // Reset form state and generate one fresh Idempotency-Key per dialog open.
  useEffect(() => {
    if (!activeAction) return;
    setIdempotencyKey(crypto.randomUUID());
    setAssigneeId(exception.assigneeId ?? '');
    setNote(activeAction === 'note' ? (initialNote ?? '') : '');
    setReasonText('');
    setFieldErrors({});
    setFormError(null);
    if (activeAction === 'propose_resolve') {
      setReasonCode(RESOLVE_REASON_CODES[0]);
    } else if (activeAction === 'propose_exclude') {
      setReasonCode(EXCLUDE_REASON_CODES[0]);
    } else {
      setReasonCode('');
    }
  }, [activeAction, exception.assigneeId]);

  const assigneesQuery = useQuery({
    queryKey: queryKeys.assignees(orgId),
    queryFn: () => listAssignees(orgId),
    enabled: isOpen && isAssign,
  });

  const activeRuleSetQuery = useQuery({
    queryKey: queryKeys.activeRuleSet(orgId),
    queryFn: () => getActiveRuleSet(orgId),
    enabled: isOpen && isPropose,
  });

  const handleSuccess = (updated: ExceptionDetailResponse, toastTitle: string) => {
    queryClient.setQueryData(queryKeys.exceptionDetail(orgId, exception.id), updated);
    void queryClient.invalidateQueries({ queryKey: ['org', orgId, 'exceptions', 'list'] });
    void queryClient.invalidateQueries({ queryKey: queryKeys.exceptionsSummary(orgId) });
    toast({ title: toastTitle, variant: 'success' });
    onClose();
  };

  const handleError = (err: unknown) => {
    setFieldErrors({});
    if (err instanceof NetworkError) {
      setFormError({ message: err.message });
      return;
    }
    if (err instanceof ApiError) {
      if (err.status === 409 && err.code === 'version_conflict') {
        setFormError({
          message: 'This exception changed while you were working.',
          requestId: err.requestId,
          isVersionConflict: true,
        });
        return;
      }
      if (
        err.status === 428 ||
        (err.status === 409 && err.code === 'exception_state_invalid')
      ) {
        setFormError({
          message: err.detail || 'This exception can no longer perform that action.',
          requestId: err.requestId,
        });
        void queryClient.invalidateQueries({
          queryKey: queryKeys.exceptionDetail(orgId, exception.id),
        });
        return;
      }
      if (err.status === 403 && err.code === 'four_eyes_violation') {
        setFormError({
          message: 'You proposed this resolution, so another reviewer must decide it.',
          requestId: err.requestId,
        });
        return;
      }
      if (err.status === 422 && err.errors && err.errors.length > 0) {
        const mapped: Record<string, string> = {};
        for (const item of err.errors) {
          mapped[item.field] = item.message;
        }
        setFieldErrors(mapped);
        setFormError({
          message: 'Please check the highlighted fields.',
          requestId: err.requestId,
        });
        return;
      }
      if (err.status === 429) {
        setFormError({
          message: err.retryAfterSeconds
            ? `Too many requests. Try again in ${err.retryAfterSeconds} seconds.`
            : 'Too many requests. Please wait a moment and try again.',
          requestId: err.requestId,
        });
        return;
      }
      setFormError({
        message: err.detail || err.title || 'Request failed.',
        requestId: err.requestId,
      });
      return;
    }
    setFormError({ message: 'An unexpected error occurred.' });
  };

  const mutation = useMutation({
    mutationFn: async () => {
      const version = exception.version;
      switch (activeAction) {
        case 'assign':
        case 'unassign':
          return assignException(
            orgId,
            exception.id,
            version,
            { assigneeId: assigneeId === '' ? null : assigneeId },
            idempotencyKey,
          );
        case 'start':
          return startException(orgId, exception.id, version, idempotencyKey);
        case 'note':
          return addExceptionNote(
            orgId,
            exception.id,
            version,
            { note: note.trim() },
            idempotencyKey,
          );
        case 'propose_resolve':
        case 'propose_exclude':
          return proposeExceptionDecision(
            orgId,
            exception.id,
            version,
            {
              action: proposeAction,
              reasonCode,
              note: note.trim().length > 0 ? note.trim() : undefined,
            },
            idempotencyKey,
          );
        case 'approve':
          return approveExceptionDecision(
            orgId,
            exception.id,
            version,
            { note: note.trim().length > 0 ? note.trim() : undefined },
            idempotencyKey,
          );
        case 'reject':
          return rejectExceptionDecision(
            orgId,
            exception.id,
            version,
            { reason: reasonText.trim() },
            idempotencyKey,
          );
        case 'reopen':
          return reopenException(
            orgId,
            exception.id,
            version,
            { reason: reasonText.trim() },
            idempotencyKey,
          );
        default:
          throw new Error('No active action');
      }
    },
    onSuccess: (updated) => {
      const label = activeAction ? WORKFLOW_ACTION_META[activeAction].label : 'Updated';
      handleSuccess(updated, `${label} saved`);
    },
    onError: handleError,
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setFieldErrors({});
    setFormError(null);

    if (activeAction === 'note') {
      const trimmed = note.trim();
      if (trimmed.length < 1 || trimmed.length > 2000) {
        setFieldErrors({ note: 'Note must be between 1 and 2000 characters.' });
        return;
      }
    }

    if (isPropose && reasonCode === 'other' && note.trim().length < 3) {
      setFieldErrors({
        note: 'A note of at least 3 characters is required when reason is Other.',
      });
      return;
    }

    if ((activeAction === 'reject' || activeAction === 'reopen') && reasonText.trim().length < 3) {
      setFieldErrors({ reason: 'Reason must be at least 3 characters.' });
      return;
    }

    mutation.mutate();
  };

  const handleReloadAfterConflict = async () => {
    await queryClient.refetchQueries({
      queryKey: queryKeys.exceptionDetail(orgId, exception.id),
    });
    setFormError(null);
  };

  const meta = activeAction ? WORKFLOW_ACTION_META[activeAction] : null;

  const reasonOptions =
    proposeAction === 'exclude'
      ? EXCLUDE_REASON_CODES.map((code) => ({
        value: code,
        label: EXCLUDE_REASON_LABELS[code],
      }))
      : RESOLVE_REASON_CODES.map((code) => ({
        value: code,
        label: RESOLVE_REASON_LABELS[code],
      }));

  const thresholdMinor = activeRuleSetQuery.data?.config.approval.reviewerRequiredAboveMinor;
  const needsApprovalPreview =
    thresholdMinor !== undefined
      ? requiresApproval(BigInt(exception.basisMinor), BigInt(thresholdMinor))
      : null;

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) onClose();
      }}
      title={meta?.label ?? 'Exception action'}
      description={meta?.description}
      footer={
        <>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onClose}
            disabled={mutation.isPending}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form="exception-action-form"
            variant={meta?.variant === 'danger' ? 'danger' : 'primary'}
            size="sm"
            loading={mutation.isPending}
          >
            {meta?.label ?? 'Submit'}
          </Button>
        </>
      }
    >
      <form id="exception-action-form" onSubmit={handleSubmit} className="flex flex-col gap-3">
        {isAssign && (
          <Select
            label="Assignee"
            value={assigneeId}
            onChange={(e) => setAssigneeId(e.target.value)}
            error={fieldErrors.assigneeId}
            disabled={assigneesQuery.isLoading}
            options={[
              { value: '', label: 'Unassign' },
              ...(assigneesQuery.data?.items ?? []).map((member) => ({
                value: member.id,
                label: `${member.displayName} (${member.role})`,
              })),
            ]}
          />
        )}

        {activeAction === 'start' && (
          <p className="text-[13px] text-text-secondary">
            This moves the exception from <span className="font-medium text-text-primary">Open</span>{' '}
            to <span className="font-medium text-text-primary">In investigation</span>.
          </p>
        )}

        {activeAction === 'note' && (
          <div className="flex flex-col gap-1">
            <Textarea
              label="Investigation note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={4}
              maxLength={2000}
              placeholder="Document what you checked in the gateway or bank records..."
              error={fieldErrors.note}
              required
            />
            <div className="text-right text-[11px] tabular-nums text-text-tertiary">
              {note.length} / 2000
            </div>
          </div>
        )}

        {isPropose && (
          <>
            <Select
              label="Reason"
              value={reasonCode}
              onChange={(e) => setReasonCode(e.target.value)}
              error={fieldErrors.reasonCode}
              options={reasonOptions}
            />

            <Textarea
              label={reasonCode === 'other' ? 'Note (required)' : 'Note (optional)'}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              maxLength={1000}
              placeholder={
                reasonCode === 'other'
                  ? 'Explain the resolution reason (min 3 characters)...'
                  : 'Optional context for reviewers...'
              }
              error={fieldErrors.note}
              required={reasonCode === 'other'}
            />

            <div className="rounded-[var(--radius-md)] border border-border bg-surface-subtle px-3 py-2 text-[12px]">
              {needsApprovalPreview === null ? (
                <span className="text-text-secondary">Checking approval policy…</span>
              ) : needsApprovalPreview ? (
                <div className="flex flex-col gap-0.5">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-text-primary">
                    <StatusDot variant="warning" />
                    Approval needed
                  </span>
                  <span className="text-text-secondary">
                    Basis <Money amountMinor={exception.basisMinor} currency={currency} /> is above
                    the active threshold{' '}
                    <Money amountMinor={thresholdMinor!} currency={currency} />. A different
                    reviewer must approve.
                  </span>
                </div>
              ) : (
                <div className="flex flex-col gap-0.5">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-text-primary">
                    <StatusDot variant="success" />
                    Resolves immediately
                  </span>
                  <span className="text-text-secondary">
                    Basis <Money amountMinor={exception.basisMinor} currency={currency} /> does not
                    exceed the active threshold{' '}
                    <Money amountMinor={thresholdMinor!} currency={currency} />.
                  </span>
                </div>
              )}
            </div>
          </>
        )}

        {activeAction === 'approve' && (
          <Textarea
            label="Approval note (optional)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            maxLength={1000}
            placeholder="Optional note recorded on the decision..."
            error={fieldErrors.note}
          />
        )}

        {(activeAction === 'reject' || activeAction === 'reopen') && (
          <Textarea
            label="Reason (required)"
            value={reasonText}
            onChange={(e) => setReasonText(e.target.value)}
            rows={3}
            maxLength={500}
            placeholder={
              activeAction === 'reject'
                ? 'Explain what needs further investigation (3 to 500 characters)...'
                : 'Explain why this exception is being reopened (3 to 500 characters)...'
            }
            error={fieldErrors.reason}
            required
          />
        )}

        {formError && (
          <div
            role="alert"
            className="rounded-[var(--radius-md)] border border-danger/40 bg-danger-subtle px-3 py-2 text-[12px] text-danger"
          >
            <p className="font-medium">{formError.message}</p>
            {formError.requestId && (
              <p className="mt-0.5 font-mono text-[11px] text-text-secondary">
                request_id: {formError.requestId}
              </p>
            )}
            {formError.isVersionConflict && (
              <div className="mt-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={handleReloadAfterConflict}
                >
                  Reload
                </Button>
              </div>
            )}
          </div>
        )}
      </form>
    </Dialog>
  );
}

