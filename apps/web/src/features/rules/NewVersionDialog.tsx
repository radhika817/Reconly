import {
  DEFAULT_RULE_SET,
  type RuleSetConfig,
  type RuleSetResponse,
} from '@reconly/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Checkbox,
  Dialog,
  Input,
  Textarea,
  useToast,
} from '../../components/ui';
import { ApiError, NetworkError } from '../../lib/api';
import { queryKeys } from '../../lib/queryKeys';
import { parseDecimalToMinor } from '../transactions/amount';
import { createRuleSet } from './api';
import {
  bpsToPlainPercentInput,
  diffRuleSetConfigs,
  formatMinorPlainForInput,
  percentStringToBps,
} from './formatters';

export interface NewVersionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orgId: string;
  currency: string;
  baseRuleSet: RuleSetResponse | null;
  onCreated: (version: number) => void;
  onSelectExisting: (version: number) => void;
}

type FieldKey =
  | 'windowDays'
  | 'tolerance'
  | 'expectedDays'
  | 'maxDays'
  | 'maxPerRecord'
  | 'minScore'
  | 'approvalThreshold'
  | 'note';

function parseIntInRange(
  raw: string,
  min: number,
  max: number,
  label: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: `${label} must be a whole number` };
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    return { ok: false, error: `${label} must be between ${min} and ${max}` };
  }
  return { ok: true, value };
}

function mapApiPathToFieldKey(path: string): FieldKey | null {
  if (path.endsWith('windowDays')) return 'windowDays';
  if (path.endsWith('toleranceMinor')) return 'tolerance';
  if (path.endsWith('expectedDays')) return 'expectedDays';
  if (path.endsWith('maxDays')) return 'maxDays';
  if (path.endsWith('maxPerRecord')) return 'maxPerRecord';
  if (path.endsWith('minScore')) return 'minScore';
  if (path.endsWith('reviewerRequiredAboveMinor')) return 'approvalThreshold';
  if (path === 'note') return 'note';
  return null;
}

export function NewVersionDialog({
  open,
  onOpenChange,
  orgId,
  currency,
  baseRuleSet,
  onCreated,
  onSelectExisting,
}: NewVersionDialogProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const baseConfig: RuleSetConfig = baseRuleSet?.config ?? DEFAULT_RULE_SET;
  const baseLabel = baseRuleSet ? `version ${baseRuleSet.version}` : 'default settings';

  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [windowDays, setWindowDays] = useState('');
  const [sameDirection, setSameDirection] = useState(true);
  const [tolerance, setTolerance] = useState('');
  const [groupBySettlementId, setGroupBySettlementId] = useState(true);
  const [expectedDays, setExpectedDays] = useState('');
  const [maxDays, setMaxDays] = useState('');
  const [maxPerRecord, setMaxPerRecord] = useState('');
  const [minScore, setMinScore] = useState('');
  const [approvalThreshold, setApprovalThreshold] = useState('');
  const [note, setNote] = useState('');

  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [formError, setFormError] = useState<{ message: string; requestId?: string } | null>(
    null,
  );
  const [duplicateVersion, setDuplicateVersion] = useState<number | null>(null);

  const refs: Record<FieldKey, React.RefObject<HTMLInputElement | HTMLTextAreaElement | null>> = {
    windowDays: useRef<HTMLInputElement>(null),
    tolerance: useRef<HTMLInputElement>(null),
    expectedDays: useRef<HTMLInputElement>(null),
    maxDays: useRef<HTMLInputElement>(null),
    maxPerRecord: useRef<HTMLInputElement>(null),
    minScore: useRef<HTMLInputElement>(null),
    approvalThreshold: useRef<HTMLInputElement>(null),
    note: useRef<HTMLTextAreaElement>(null),
  };

  useEffect(() => {
    if (!open) return;
    setIdempotencyKey(crypto.randomUUID());
    setWindowDays(String(baseConfig.amountDate.windowDays));
    setSameDirection(baseConfig.amountDate.sameDirection);
    setTolerance(formatMinorPlainForInput(baseConfig.feeAware.toleranceMinor, currency));
    setGroupBySettlementId(baseConfig.feeAware.groupBySettlementId);
    setExpectedDays(String(baseConfig.delay.expectedDays));
    setMaxDays(String(baseConfig.delay.maxDays));
    setMaxPerRecord(String(baseConfig.candidates.maxPerRecord));
    setMinScore(bpsToPlainPercentInput(baseConfig.candidates.minScore));
    setApprovalThreshold(
      formatMinorPlainForInput(baseConfig.approval.reviewerRequiredAboveMinor, currency),
    );
    setNote('');
    setFieldErrors({});
    setFormError(null);
    setDuplicateVersion(null);
  }, [open, baseConfig, currency]);

  const parsedResult = useMemo(() => {
    const errors: Partial<Record<FieldKey, string>> = {};
    const wd = parseIntInRange(windowDays, 0, 30, 'Date window');
    if (!wd.ok) errors.windowDays = wd.error;

    const tol = parseDecimalToMinor(tolerance, currency);
    if (!tol.ok) {
      errors.tolerance = tol.error;
    } else if (BigInt(tol.minor) < 0n) {
      errors.tolerance = 'Fee tolerance must be 0 or greater';
    }

    const ed = parseIntInRange(expectedDays, 0, 30, 'Expected days');
    if (!ed.ok) errors.expectedDays = ed.error;

    const md = parseIntInRange(maxDays, 0, 60, 'Maximum days');
    if (!md.ok) errors.maxDays = md.error;

    if (ed.ok && md.ok && ed.value > md.value) {
      errors.expectedDays = 'Expected days cannot exceed maximum days';
    }

    const mpr = parseIntInRange(maxPerRecord, 1, 10, 'Max candidates');
    if (!mpr.ok) errors.maxPerRecord = mpr.error;

    const ms = percentStringToBps(minScore);
    if (!ms.ok) errors.minScore = ms.error;

    const app = parseDecimalToMinor(approvalThreshold, currency);
    if (!app.ok) {
      errors.approvalThreshold = app.error;
    } else if (BigInt(app.minor) < 0n) {
      errors.approvalThreshold = 'Approval threshold must be 0 or greater';
    }

    if (note.length > 300) {
      errors.note = 'Note must be 300 characters or fewer';
    }

    const hasErrors = Object.keys(errors).length > 0;
    const candidateConfig: RuleSetConfig | null = hasErrors
      ? null
      : {
          exactReference: {
            fields: [...baseConfig.exactReference.fields],
          },
          amountDate: {
            windowDays: (wd as { ok: true; value: number }).value,
            sameDirection,
          },
          feeAware: {
            toleranceMinor: (tol as { ok: true; minor: string }).minor,
            groupBySettlementId,
          },
          delay: {
            expectedDays: (ed as { ok: true; value: number }).value,
            maxDays: (md as { ok: true; value: number }).value,
          },
          candidates: {
            maxPerRecord: (mpr as { ok: true; value: number }).value,
            minScore: (ms as { ok: true; bps: number }).bps,
          },
          approval: {
            reviewerRequiredAboveMinor: (app as { ok: true; minor: string }).minor,
          },
        };

    return { errors, candidateConfig };
  }, [
    windowDays,
    sameDirection,
    tolerance,
    groupBySettlementId,
    expectedDays,
    maxDays,
    maxPerRecord,
    minScore,
    approvalThreshold,
    note,
    currency,
    baseConfig.exactReference.fields,
  ]);

  const changes = useMemo(() => {
    if (!parsedResult.candidateConfig) return [];
    return diffRuleSetConfigs(baseConfig, parsedResult.candidateConfig, currency).filter(
      (r) => r.changed,
    );
  }, [baseConfig, parsedResult.candidateConfig, currency]);

  const hasChanges = parsedResult.candidateConfig !== null && changes.length > 0;

  const focusField = (key: FieldKey) => {
    const el = refs[key].current;
    if (el) el.focus();
  };

  const mutation = useMutation({
    mutationFn: (config: RuleSetConfig) =>
      createRuleSet(
        orgId,
        {
          config,
          note: note.trim() ? note.trim() : undefined,
        },
        idempotencyKey,
      ),
    onSuccess: async (res) => {
      if (res.duplicate) {
        setDuplicateVersion(res.ruleSet.version);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: queryKeys.ruleSets(orgId) });
      toast({
        variant: 'success',
        title: `Created rule set version ${res.ruleSet.version}`,
        description: 'Review the new version and activate it when ready.',
      });
      onCreated(res.ruleSet.version);
      onOpenChange(false);
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        if (err.status === 422 && err.errors?.length) {
          const nextErrors: Partial<Record<FieldKey, string>> = {};
          let firstKey: FieldKey | null = null;
          for (const issue of err.errors) {
            const key = mapApiPathToFieldKey(issue.field);
            if (key) {
              nextErrors[key] = issue.message;
              if (!firstKey) firstKey = key;
            }
          }
          if (Object.keys(nextErrors).length > 0) {
            setFieldErrors(nextErrors);
            if (firstKey) focusField(firstKey);
          }
        }
        setFormError({
          message:
            err.status === 403
              ? 'You do not have permission to create rule set versions.'
              : err.status === 429
                ? 'Too many requests. Wait a moment and try again.'
                : err.detail || err.title,
          requestId: err.requestId,
        });
        return;
      }
      if (err instanceof NetworkError) {
        setFormError({ message: err.message });
        return;
      }
      setFormError({ message: 'Failed to create rule set version.' });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setDuplicateVersion(null);
    setFieldErrors(parsedResult.errors);

    const firstInvalid = (Object.keys(parsedResult.errors) as FieldKey[])[0];
    if (firstInvalid) {
      focusField(firstInvalid);
      return;
    }

    if (!parsedResult.candidateConfig || changes.length === 0) {
      return;
    }

    mutation.mutate(parsedResult.candidateConfig);
  };

  const mergedError = (key: FieldKey) => fieldErrors[key] ?? parsedResult.errors[key];

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="New rule set version"
      description={`Cloned from ${baseLabel}. Creating a version does not activate it.`}
      maxWidthClassName="max-w-2xl"
    >
      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        {formError && (
          <div
            role="alert"
            className="rounded-[var(--radius-md)] border border-danger/40 bg-danger-subtle px-3 py-2 text-[13px] text-danger"
          >
            <p>{formError.message}</p>
            {formError.requestId && (
              <p className="mt-0.5 font-mono text-[11px]">
                Request ID: {formError.requestId}
              </p>
            )}
          </div>
        )}

        {duplicateVersion !== null && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-info/40 bg-info-subtle px-3 py-2 text-[13px] text-text-primary"
          >
            <div className="flex items-center gap-2">
              <Info className="h-4 w-4 shrink-0 text-info" strokeWidth={1.5} />
              <span>These settings already exist as version {duplicateVersion}.</span>
            </div>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                onSelectExisting(duplicateVersion);
                onOpenChange(false);
              }}
            >
              View version {duplicateVersion}
            </Button>
          </div>
        )}

        <div className="rounded-[var(--radius-md)] border border-border bg-surface-subtle/50 px-3 py-2.5">
          <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-text-secondary">
            Exact reference (fixed)
          </div>
          <p className="mt-1 font-mono text-[12px] text-text-primary">
            {baseConfig.exactReference.fields.join(', ')}
          </p>
          <p className="mt-0.5 text-[11px] text-text-tertiary">
            Exact reference fields are fixed by the deterministic engine schema.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Input
            ref={refs.windowDays as React.RefObject<HTMLInputElement>}
            label="Amount & date window (days)"
            type="text"
            inputMode="numeric"
            value={windowDays}
            onChange={(e) => setWindowDays(e.target.value)}
            error={mergedError('windowDays')}
            hint="Whole days, 0 to 30."
          />

          <div className="flex items-end pb-1.5">
            <Checkbox
              label="Require same credit/debit direction"
              checked={sameDirection}
              onChange={(e) => setSameDirection(e.target.checked)}
            />
          </div>

          <Input
            ref={refs.tolerance as React.RefObject<HTMLInputElement>}
            label={`Fee-aware tolerance (${currency})`}
            type="text"
            inputMode="decimal"
            value={tolerance}
            onChange={(e) => setTolerance(e.target.value)}
            error={mergedError('tolerance')}
            hint="Maximum net-vs-bank difference allowed."
          />

          <div className="flex items-end pb-1.5">
            <Checkbox
              label="Group payments by settlement ID"
              checked={groupBySettlementId}
              onChange={(e) => setGroupBySettlementId(e.target.checked)}
            />
          </div>

          <Input
            ref={refs.expectedDays as React.RefObject<HTMLInputElement>}
            label="Expected settlement days"
            type="text"
            inputMode="numeric"
            value={expectedDays}
            onChange={(e) => setExpectedDays(e.target.value)}
            error={mergedError('expectedDays')}
            hint="Whole days, 0 to 30 (must be ≤ max days)."
          />

          <Input
            ref={refs.maxDays as React.RefObject<HTMLInputElement>}
            label="Maximum delay days"
            type="text"
            inputMode="numeric"
            value={maxDays}
            onChange={(e) => setMaxDays(e.target.value)}
            error={mergedError('maxDays')}
            hint="Whole days, 0 to 60."
          />

          <Input
            ref={refs.maxPerRecord as React.RefObject<HTMLInputElement>}
            label="Max candidates per record"
            type="text"
            inputMode="numeric"
            value={maxPerRecord}
            onChange={(e) => setMaxPerRecord(e.target.value)}
            error={mergedError('maxPerRecord')}
            hint="Whole number, 1 to 10."
          />

          <Input
            ref={refs.minScore as React.RefObject<HTMLInputElement>}
            label="Minimum candidate score (%)"
            type="text"
            inputMode="decimal"
            value={minScore}
            onChange={(e) => setMinScore(e.target.value)}
            error={mergedError('minScore')}
            hint="0 to 100%, up to 2 decimal places."
          />

          <div className="sm:col-span-2">
            <Input
              ref={refs.approvalThreshold as React.RefObject<HTMLInputElement>}
              label={`Reviewer approval required above (${currency})`}
              type="text"
              inputMode="decimal"
              value={approvalThreshold}
              onChange={(e) => setApprovalThreshold(e.target.value)}
              error={mergedError('approvalThreshold')}
              hint="Exception resolutions strictly above this amount require four-eyes approval."
            />
          </div>
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between">
            <label
              htmlFor="rule-version-note"
              className="text-[12px] font-medium text-text-secondary"
            >
              Version note (optional)
            </label>
            <span className="text-[11px] text-text-tertiary tabular-nums">
              {note.length} / 300
            </span>
          </div>
          <Textarea
            id="rule-version-note"
            ref={refs.note as React.RefObject<HTMLTextAreaElement>}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={300}
            rows={2}
            placeholder="Why these parameters are changing…"
            error={mergedError('note')}
          />
        </div>

        <div className="rounded-[var(--radius-md)] border border-border bg-surface-subtle/40 px-3 py-2.5">
          <div className="text-[12px] font-semibold text-text-primary">What changes</div>
          {parsedResult.candidateConfig === null ? (
            <p className="mt-1 text-[12px] text-text-tertiary">
              Fix the highlighted fields to preview parameter changes.
            </p>
          ) : changes.length === 0 ? (
            <p className="mt-1 text-[12px] text-text-secondary">
              No changes from {baseLabel}
            </p>
          ) : (
            <ul className="mt-1.5 space-y-1 text-[12px] text-text-secondary">
              {changes.map((c) => (
                <li key={c.key} className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium text-text-primary">{c.label}</span>
                  <span className="font-mono text-[11px] tabular-nums">
                    {c.valueA} → {c.valueB}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
          <p className="text-[11px] text-text-tertiary">
            Creating a version does not activate it.
          </p>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={mutation.isPending}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              loading={mutation.isPending}
              disabled={!hasChanges || mutation.isPending}
            >
              Create version
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}

