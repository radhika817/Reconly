import type { RuleSetResponse } from '@reconly/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Button, Dialog, Textarea, useToast } from '../../components/ui';
import { ApiError, NetworkError } from '../../lib/api';
import { queryKeys } from '../../lib/queryKeys';
import { activateRuleSet } from './api';
import { RuleSetDiffTable } from './RuleSetDetails';

export interface ActivateRuleSetDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orgId: string;
  currency: string;
  targetRuleSet: RuleSetResponse | null;
  activeRuleSet: RuleSetResponse | null;
}

export function ActivateRuleSetDialog({
  open,
  onOpenChange,
  orgId,
  currency,
  targetRuleSet,
  activeRuleSet,
}: ActivateRuleSetDialogProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<{ message: string; requestId?: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    setIdempotencyKey(crypto.randomUUID());
    setReason('');
    setError(null);
  }, [open, targetRuleSet?.id]);

  const mutation = useMutation({
    mutationFn: () => {
      if (!targetRuleSet) {
        throw new Error('No rule set selected');
      }
      return activateRuleSet(
        orgId,
        targetRuleSet.id,
        { reason: reason.trim() ? reason.trim() : undefined },
        idempotencyKey,
      );
    },
    onSuccess: async (activated) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.activeRuleSet(orgId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.ruleSets(orgId) }),
        queryClient.invalidateQueries({
          queryKey: ['org', orgId, 'dashboard', 'summary'],
        }),
      ]);
      toast({
        variant: 'success',
        title: `Activated rule set version ${activated.version}`,
        description: 'New reconciliation runs will use this version.',
      });
      onOpenChange(false);
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        setError({
          message:
            err.status === 403
              ? 'You do not have permission to activate rule sets.'
              : err.status === 429
                ? 'Too many requests. Wait a moment and try again.'
                : err.detail || err.title,
          requestId: err.requestId,
        });
        return;
      }
      if (err instanceof NetworkError) {
        setError({ message: err.message });
        return;
      }
      setError({ message: 'Failed to activate rule set.' });
    },
  });

  if (!targetRuleSet) return null;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Activate version ${targetRuleSet.version}`}
      description="Confirm activating this rule set version for future reconciliation runs."
      maxWidthClassName="max-w-2xl"
    >
      <div className="space-y-4">
        {error && (
          <div
            role="alert"
            className="rounded-[var(--radius-md)] border border-danger/40 bg-danger-subtle px-3 py-2 text-[13px] text-danger"
          >
            <p>{error.message}</p>
            {error.requestId && (
              <p className="mt-0.5 font-mono text-[11px]">Request ID: {error.requestId}</p>
            )}
          </div>
        )}

        {activeRuleSet && activeRuleSet.id !== targetRuleSet.id && (
          <RuleSetDiffTable
            configA={activeRuleSet.config}
            labelA={`v${activeRuleSet.version} (Active)`}
            configB={targetRuleSet.config}
            labelB={`v${targetRuleSet.version}`}
            currency={currency}
          />
        )}

        <div className="rounded-[var(--radius-md)] border border-border bg-surface-subtle/50 px-3.5 py-3 text-[12px] text-text-secondary">
          <div className="font-semibold text-text-primary">What activation affects</div>
          <ul className="mt-1.5 list-disc space-y-1 pl-4">
            <li>
              Applies to new reconciliation runs only. Existing runs, match groups, and
              exceptions keep the version they ran with.
            </li>
            <li>
              The approval threshold takes effect immediately for new exception resolution
              proposals.
            </li>
            <li>Exception severities are re-derived on the next reconciliation run.</li>
            <li>This activation is recorded in the organization audit log.</li>
            <li>Rolling back is non-destructive: simply activate an older version.</li>
          </ul>
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between">
            <label
              htmlFor="activate-rule-reason"
              className="text-[12px] font-medium text-text-secondary"
            >
              Activation reason (optional)
            </label>
            <span className="text-[11px] text-text-tertiary tabular-nums">
              {reason.length} / 300
            </span>
          </div>
          <Textarea
            id="activate-rule-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={300}
            rows={2}
            placeholder="Reason for activating this version…"
          />
        </div>

        <div className="flex justify-end gap-2 border-t border-border pt-3">
          <Button
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
            disabled={mutation.isPending}
          >
            Cancel
          </Button>
          <Button
            type="button"
            loading={mutation.isPending}
            disabled={mutation.isPending}
            onClick={() => mutation.mutate()}
          >
            Activate version {targetRuleSet.version}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

