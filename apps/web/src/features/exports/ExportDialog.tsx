import {
  EXCEPTION_SEVERITIES,
  EXCEPTION_STATUSES,
  type CreateExportRequest,
  type ExportKind,
} from '@reconly/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Dialog, Select, useToast } from '../../components/ui';
import { ApiError, NetworkError } from '../../lib/api';
import {
  RECONCILIATION_OUTCOMES,
  getOutcomeMeta,
} from '../../lib/outcomes';
import { queryKeys } from '../../lib/queryKeys';
import { listAssignees } from '../exceptions/api';
import { EXCEPTION_STATUS_META, SEVERITY_META } from '../exceptions/labels';
import { listReconRuns } from '../recon/api';
import { createExport } from './api';

export interface ExportDialogProps {
  orgId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialKind?: ExportKind;
  initialExceptionFilters?: {
    status?: string;
    outcome?: string;
    severity?: string;
    assigneeId?: string;
    runId?: string;
  };
  initialTransactionFilters?: Record<string, string | undefined>;
  navigateOnCreate?: boolean;
}

export function ExportDialog({
  orgId,
  open,
  onOpenChange,
  initialKind = 'exceptions',
  initialExceptionFilters,
  initialTransactionFilters,
  navigateOnCreate = false,
}: ExportDialogProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => crypto.randomUUID());
  const [kind, setKind] = useState<ExportKind>(initialKind);

  // Exceptions filters
  const [exStatus, setExStatus] = useState('');
  const [exOutcome, setExOutcome] = useState('');
  const [exSeverity, setExSeverity] = useState('');
  const [exAssigneeId, setExAssigneeId] = useState('');

  // Run results
  const [runId, setRunId] = useState('');

  const [formError, setFormError] = useState<{
    message: string;
    requestId?: string;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    setIdempotencyKey(crypto.randomUUID());
    setKind(initialKind);
    setExStatus(initialExceptionFilters?.status ?? '');
    setExOutcome(initialExceptionFilters?.outcome ?? '');
    setExSeverity(initialExceptionFilters?.severity ?? '');
    setExAssigneeId(initialExceptionFilters?.assigneeId ?? '');
    setRunId(initialExceptionFilters?.runId ?? '');
    setFormError(null);
  }, [open, initialKind, initialExceptionFilters]);

  const assigneesQuery = useQuery({
    queryKey: queryKeys.assignees(orgId),
    queryFn: () => listAssignees(orgId),
    enabled: open && kind === 'exceptions',
  });

  const runsQuery = useQuery({
    queryKey: queryKeys.reconRuns(orgId, { status: 'succeeded' }),
    queryFn: () => listReconRuns(orgId, { status: 'succeeded', limit: 50 }),
    enabled: open && kind === 'run_results',
  });

  useEffect(() => {
    if (open && kind === 'run_results' && !runId && runsQuery.data?.items[0]) {
      setRunId(runsQuery.data.items[0].id);
    }
  }, [open, kind, runId, runsQuery.data]);

  const mutation = useMutation({
    mutationFn: async () => {
      let body: CreateExportRequest;
      if (kind === 'exceptions') {
        body = {
          kind: 'exceptions',
          params: {
            ...(exStatus ? { status: exStatus as CreateExportRequest['params'] extends never ? never : never } : {}),
            ...(exOutcome ? { outcome: exOutcome } : {}),
            ...(exSeverity ? { severity: exSeverity } : {}),
            ...(exAssigneeId ? { assigneeId: exAssigneeId } : {}),
          } as Extract<CreateExportRequest, { kind: 'exceptions' }>['params'],
        };
      } else if (kind === 'transactions') {
        const cleanParams: Record<string, string> = {};
        for (const [k, v] of Object.entries(initialTransactionFilters ?? {})) {
          if (v !== undefined && v !== '') {
            cleanParams[k] = v;
          }
        }
        body = {
          kind: 'transactions',
          params: cleanParams as Extract<CreateExportRequest, { kind: 'transactions' }>['params'],
        };
      } else {
        body = {
          kind: 'run_results',
          params: { runId },
        };
      }
      return createExport(orgId, body, idempotencyKey);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.exports(orgId) });
      toast({ title: 'Export queued', variant: 'success' });
      onOpenChange(false);
      if (navigateOnCreate) {
        navigate(`/orgs/${orgId}/reports`);
      }
    },
    onError: (err) => {
      if (err instanceof NetworkError) {
        setFormError({ message: err.message });
        return;
      }
      if (err instanceof ApiError) {
        if (err.status === 429) {
          setFormError({
            message: 'Export rate limit exceeded (max 20 per hour). Try again later.',
            requestId: err.requestId,
          });
          return;
        }
        setFormError({
          message: err.detail || err.title || 'Failed to create export',
          requestId: err.requestId,
        });
        return;
      }
      setFormError({ message: 'Unexpected error creating export.' });
    },
  });

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (kind === 'run_results' && !runId) {
      setFormError({ message: 'Select a succeeded reconciliation run.' });
      return;
    }
    mutation.mutate();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !mutation.isPending) onOpenChange(false);
      }}
      title="New export"
      description="Generate a CSV file in the background."
      footer={
        <>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => onOpenChange(false)}
            disabled={mutation.isPending}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form="new-export-form"
            variant="primary"
            size="sm"
            loading={mutation.isPending}
          >
            Create export
          </Button>
        </>
      }
    >
      <form id="new-export-form" onSubmit={handleSubmit} className="flex flex-col gap-3">
        <Select
          label="Export kind"
          value={kind}
          onChange={(e) => setKind(e.target.value as ExportKind)}
          options={[
            { value: 'exceptions', label: 'Exceptions' },
            { value: 'transactions', label: 'Transactions' },
            { value: 'run_results', label: 'Reconciliation run results' },
          ]}
        />

        {kind === 'exceptions' && (
          <div className="flex flex-col gap-2.5">
            <Select
              label="Status filter"
              value={exStatus}
              onChange={(e) => setExStatus(e.target.value)}
              options={[
                { value: '', label: 'All statuses' },
                ...EXCEPTION_STATUSES.map((s) => ({
                  value: s,
                  label: EXCEPTION_STATUS_META[s].label,
                })),
              ]}
            />
            <Select
              label="Outcome filter"
              value={exOutcome}
              onChange={(e) => setExOutcome(e.target.value)}
              options={[
                { value: '', label: 'All outcomes' },
                ...RECONCILIATION_OUTCOMES.filter((o) => o !== 'MATCHED').map((o) => ({
                  value: o,
                  label: getOutcomeMeta(o).label,
                })),
              ]}
            />
            <Select
              label="Severity filter"
              value={exSeverity}
              onChange={(e) => setExSeverity(e.target.value)}
              options={[
                { value: '', label: 'All severities' },
                ...EXCEPTION_SEVERITIES.map((sev) => ({
                  value: sev,
                  label: SEVERITY_META[sev].label,
                })),
              ]}
            />
            <Select
              label="Assignee filter"
              value={exAssigneeId}
              onChange={(e) => setExAssigneeId(e.target.value)}
              options={[
                { value: '', label: 'Anyone' },
                ...(assigneesQuery.data?.items ?? []).map((a) => ({
                  value: a.id,
                  label: a.displayName,
                })),
              ]}
            />
          </div>
        )}

        {kind === 'transactions' && (
          <p className="rounded-[var(--radius-md)] border border-border bg-surface-subtle px-3 py-2 text-[12px] text-text-secondary">
            {initialTransactionFilters &&
            Object.values(initialTransactionFilters).some((v) => Boolean(v))
              ? 'Includes transactions matching your active explorer filters.'
              : 'Includes all committed transactions in this organization.'}
          </p>
        )}

        {kind === 'run_results' && (
          <Select
            label="Reconciliation run"
            value={runId}
            onChange={(e) => setRunId(e.target.value)}
            disabled={runsQuery.isLoading}
            options={
              runsQuery.data?.items.length
                ? runsQuery.data.items.map((r) => ({
                    value: r.id,
                    label: `${r.asOf} (v${r.ruleSet.version})`,
                  }))
                : [{ value: '', label: 'No succeeded runs available' }]
            }
          />
        )}

        <p className="text-[12px] text-text-secondary">
          Exports UTF-8 CSV with RFC 4180 quoting. Monetary amounts are written as plain decimals
          without grouping separators (for example <span className="font-mono">1250.50</span>).
        </p>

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
          </div>
        )}
      </form>
    </Dialog>
  );
}

