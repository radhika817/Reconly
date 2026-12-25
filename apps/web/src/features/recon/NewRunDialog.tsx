import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button, Dialog, Skeleton, StatusDot } from '../../components/ui';
import { ApiError, NetworkError } from '../../lib/api';
import { queryKeys } from '../../lib/queryKeys';
import { createReconRun, getActiveRuleSet } from './api';

export interface NewRunDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orgId: string;
  orgTimezone: string;
}

function getTodayInTimezone(timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Intl.DateTimeFormat('en-CA', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  }
}

export function NewRunDialog({ open, onOpenChange, orgId, orgTimezone }: NewRunDialogProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const asOfId = useId();
  const dateFromId = useId();
  const dateToId = useId();

  const [asOf, setAsOf] = useState(() => getTodayInTimezone(orgTimezone));
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<{ message: string; requestId?: string } | null>(null);
  const [reusedRunId, setReusedRunId] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());

  useEffect(() => {
    if (open) {
      setAsOf(getTodayInTimezone(orgTimezone));
      setDateFrom('');
      setDateTo('');
      setFieldErrors({});
      setFormError(null);
      setReusedRunId(null);
      setIdempotencyKey(crypto.randomUUID());
    }
  }, [open, orgTimezone]);

  const activeRuleSetQuery = useQuery({
    queryKey: queryKeys.activeRuleSet(orgId),
    queryFn: () => getActiveRuleSet(orgId),
    enabled: open,
    retry: false,
  });

  const noActiveRuleSet =
    activeRuleSetQuery.isError &&
    activeRuleSetQuery.error instanceof ApiError &&
    activeRuleSetQuery.error.status === 404;

  const createMutation = useMutation({
    mutationFn: () =>
      createReconRun(
        orgId,
        {
          asOf,
          ...(dateFrom ? { dateFrom } : {}),
          ...(dateTo ? { dateTo } : {}),
        },
        idempotencyKey,
      ),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.reconRuns(orgId) });
      if (res.reused) {
        setReusedRunId(res.run.id);
        setFormError(null);
        return;
      }
      onOpenChange(false);
      navigate(`/orgs/${orgId}/reconciliation/${res.run.id}`, {
        state: res.jobId ? { jobId: res.jobId } : undefined,
      });
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        const nextFieldErrors: Record<string, string> = {};
        if (err.errors) {
          for (const item of err.errors) {
            nextFieldErrors[item.field] = item.message;
          }
        }
        setFieldErrors(nextFieldErrors);

        let message = err.detail;
        if (err.code === 'no_active_rule_set') {
          message = 'No active rule set is configured for this organization.';
        } else if (err.status === 429) {
          message = 'Too many requests. Please wait a moment and try again.';
        }
        setFormError({ message, requestId: err.requestId });
      } else if (err instanceof NetworkError) {
        setFormError({ message: 'Cannot reach the server. Check your connection and try again.' });
      } else {
        setFormError({ message: 'Failed to start reconciliation run.' });
      }
    },
  });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setFieldErrors({});
    setFormError(null);
    setReusedRunId(null);

    if (!asOf) {
      setFieldErrors({ asOf: 'As-of date is required.' });
      return;
    }
    if (dateFrom && dateTo && dateFrom > dateTo) {
      setFieldErrors({ dateFrom: 'Value date from cannot be after value date to.' });
      return;
    }
    createMutation.mutate();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="New reconciliation run"
      description="Run deterministic matching across all committed gateway and bank sources."
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form="new-recon-run-form"
            size="sm"
            loading={createMutation.isPending}
            disabled={noActiveRuleSet || activeRuleSetQuery.isLoading}
          >
            Start run
          </Button>
        </div>
      }
    >
      <form id="new-recon-run-form" onSubmit={handleSubmit} className="flex flex-col gap-4">
        <div className="rounded-[var(--radius-md)] border border-border bg-bg-subtle px-3 py-2 text-[12px]">
          {activeRuleSetQuery.isLoading ? (
            <Skeleton className="h-4 w-40" />
          ) : noActiveRuleSet ? (
            <div role="alert" className="flex items-center gap-2 text-danger">
              <StatusDot variant="danger" />
              <span>No active rule set is configured. Activate a rule set before running.</span>
            </div>
          ) : activeRuleSetQuery.isError ? (
            <span className="text-danger">Unable to load active rule set.</span>
          ) : activeRuleSetQuery.data ? (
            <span className="text-text-secondary">
              Rule set{' '}
              <span className="font-mono font-medium text-text-primary">
                v{activeRuleSetQuery.data.version}
              </span>
              , active
            </span>
          ) : null}
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={asOfId} className="text-[13px] font-medium text-text-primary">
            As-of date
          </label>
          <input
            id={asOfId}
            type="date"
            required
            value={asOf}
            onChange={(e) => setAsOf(e.target.value)}
            className="h-9 rounded-[var(--radius-md)] border border-border bg-surface px-3 text-[13px] tabular-nums text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          />
          <p className="text-[12px] text-text-secondary">
            Unmatched gateway records are aged against this date. All committed sources are included.
          </p>
          {fieldErrors.asOf && (
            <p className="text-[12px] text-danger" role="alert">
              {fieldErrors.asOf}
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={dateFromId} className="text-[13px] font-medium text-text-primary">
              Value date from
            </label>
            <input
              id={dateFromId}
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="h-9 rounded-[var(--radius-md)] border border-border bg-surface px-3 text-[13px] tabular-nums text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            />
            {fieldErrors.dateFrom && (
              <p className="text-[12px] text-danger" role="alert">
                {fieldErrors.dateFrom}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={dateToId} className="text-[13px] font-medium text-text-primary">
              Value date to
            </label>
            <input
              id={dateToId}
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="h-9 rounded-[var(--radius-md)] border border-border bg-surface px-3 text-[13px] tabular-nums text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            />
            {fieldErrors.dateTo && (
              <p className="text-[12px] text-danger" role="alert">
                {fieldErrors.dateTo}
              </p>
            )}
          </div>
        </div>

        {reusedRunId && (
          <div
            role="status"
            className="flex flex-col gap-1 rounded-[var(--radius-md)] border border-border bg-info-bg px-3 py-2 text-[13px] text-text-primary"
          >
            <span>An identical run already exists for this scope, rule set, and as-of date.</span>
            <Link
              to={`/orgs/${orgId}/reconciliation/${reusedRunId}`}
              onClick={() => onOpenChange(false)}
              className="font-medium text-accent hover:underline"
            >
              Open existing run
            </Link>
          </div>
        )}

        {formError && (
          <div
            role="alert"
            className="rounded-[var(--radius-md)] border border-danger/30 bg-danger-bg px-3 py-2 text-[13px] text-danger"
          >
            <p>{formError.message}</p>
            {formError.requestId && (
              <p className="mt-1 font-mono text-[11px] text-text-secondary">
                Request ID: {formError.requestId}
              </p>
            )}
          </div>
        )}
      </form>
    </Dialog>
  );
}

