import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import { Check, Copy, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, IconButton, Money, Skeleton, StatusDot } from '../../components/ui';
import { EXCEPTION_STATUS_META, SEVERITY_META } from '../exceptions/labels';
import { formatTimestamp } from '../imports/formatters';
import { getRuleLabel } from '../recon/evidence';
import { ApiError } from '../../lib/api';
import { getOutcomeMeta, type ReconciliationOutcome } from '../../lib/outcomes';
import { queryKeys } from '../../lib/queryKeys';
import { getTransactionDetail } from './api';

export interface TransactionDetailDrawerProps {
  orgId: string;
  timezone: string;
  txId: string | null;
  onClose: () => void;
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable in some environments; ignore silently.
    }
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      aria-label={label}
      className="inline-flex h-6 w-6 items-center justify-center rounded-[var(--radius-sm)] border border-border text-text-secondary transition-colors hover:border-border-strong hover:text-text-primary"
    >
      {copied ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
    </button>
  );
}

export function TransactionDetailDrawer({
  orgId,
  timezone,
  txId,
  onClose,
}: TransactionDetailDrawerProps) {
  const detailQuery = useQuery({
    queryKey: queryKeys.transactionDetail(orgId, txId ?? ''),
    queryFn: () => getTransactionDetail(orgId, txId!),
    enabled: Boolean(txId),
  });

  const detail = detailQuery.data;
  const tx = detail?.transaction;
  const isGateway = tx?.source.kind === 'gateway';

  return (
    <DialogPrimitive.Root
      open={Boolean(txId)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-text-primary/25 transition-opacity duration-150" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed right-0 top-0 z-50 flex h-full w-full max-w-lg flex-col border-l border-border bg-surface shadow-[var(--shadow-popover)]"
        >
          <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
            <div className="min-w-0">
              <DialogPrimitive.Title className="text-[15px] font-semibold text-text-primary">
                Transaction detail
              </DialogPrimitive.Title>
              {tx && (
                <p className="mt-0.5 truncate font-mono text-[12px] text-text-secondary">{tx.id}</p>
              )}
            </div>
            <DialogPrimitive.Close asChild>
              <IconButton label="Close drawer" size="sm">
                <X className="h-4 w-4" strokeWidth={1.5} />
              </IconButton>
            </DialogPrimitive.Close>
          </div>

          <div className="flex-1 overflow-y-auto p-5">
            {detailQuery.isLoading ? (
              <div className="flex flex-col gap-3">
                <Skeleton className="h-6 w-48" />
                <Skeleton className="h-32 w-full" />
                <Skeleton className="h-24 w-full" />
              </div>
            ) : detailQuery.isError ? (
              <div role="alert" className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-border p-4">
                <div className="flex items-center gap-2">
                  <StatusDot variant="danger" />
                  <span className="text-[13px] font-semibold text-text-primary">
                    {detailQuery.error instanceof ApiError && detailQuery.error.status === 404
                      ? 'Transaction not found'
                      : 'Could not load transaction'}
                  </span>
                </div>
                {detailQuery.error instanceof ApiError && (
                  <p className="font-mono text-[11px] text-text-secondary">
                    {detailQuery.error.code} · request_id: {detailQuery.error.requestId}
                  </p>
                )}
                {!(detailQuery.error instanceof ApiError && detailQuery.error.status === 404) && (
                  <div>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => void detailQuery.refetch()}
                    >
                      Retry
                    </Button>
                  </div>
                )}
              </div>
            ) : detail && tx ? (
              <div className="flex flex-col gap-5">
                {/* Core attributes */}
                <div className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-border p-3.5 text-[13px]">
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
                    <div>
                      <dt className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                        Amount
                      </dt>
                      <dd className="mt-0.5 text-[15px] font-semibold">
                        <Money amountMinor={tx.amountMinor} currency={tx.currency} />{' '}
                        <span className="font-mono text-[11px] text-text-tertiary">
                          {tx.currency}
                        </span>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                        Source
                      </dt>
                      <dd className="mt-0.5 text-text-primary">
                        {tx.source.name}{' '}
                        <span className="text-[12px] text-text-secondary">({tx.source.kind})</span>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                        Kind & direction
                      </dt>
                      <dd className="mt-0.5 capitalize text-text-primary">
                        {tx.kind} · {tx.direction}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                        Value date
                      </dt>
                      <dd className="mt-0.5 tabular-nums text-text-primary">{tx.valueDate}</dd>
                    </div>
                    <div>
                      <dt className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                        Occurred at
                      </dt>
                      <dd className="mt-0.5 tabular-nums text-text-primary">
                        {tx.occurredAt ? formatTimestamp(tx.occurredAt, timezone) : '—'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                        Status
                      </dt>
                      <dd className="mt-0.5 text-text-primary">{tx.status ?? '—'}</dd>
                    </div>

                    <div className="col-span-2 border-t border-border pt-2.5">
                      <dt className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                        Transaction ID
                      </dt>
                      <dd className="mt-0.5 flex items-center justify-between gap-2 font-mono text-[12px] text-text-primary">
                        <span className="min-w-0 truncate">{tx.id}</span>
                        <CopyButton value={tx.id} label="Copy transaction ID" />
                      </dd>
                    </div>

                    {tx.reference && (
                      <div className="col-span-2">
                        <dt className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                          Reference
                        </dt>
                        <dd className="mt-0.5 flex items-center justify-between gap-2 font-mono text-[12px] text-text-primary">
                          <span className="min-w-0 truncate">{tx.reference}</span>
                          <CopyButton value={tx.reference} label="Copy reference" />
                        </dd>
                      </div>
                    )}

                    {tx.referenceAlt && (
                      <div className="col-span-2">
                        <dt className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                          Alternate reference
                        </dt>
                        <dd className="mt-0.5 font-mono text-[12px] text-text-primary">
                          {tx.referenceAlt}
                        </dd>
                      </div>
                    )}

                    {tx.externalId && (
                      <div className="col-span-2">
                        <dt className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                          External ID
                        </dt>
                        <dd className="mt-0.5 font-mono text-[12px] text-text-primary">
                          {tx.externalId}
                        </dd>
                      </div>
                    )}

                    {tx.settlementId && (
                      <div className="col-span-2">
                        <dt className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                          Settlement ID
                        </dt>
                        <dd className="mt-0.5 font-mono text-[12px] text-text-primary">
                          {tx.settlementId}
                        </dd>
                      </div>
                    )}
                  </dl>

                  {isGateway && (
                    <dl className="grid grid-cols-4 gap-2 border-t border-border pt-2.5 text-[12px]">
                      <div>
                        <dt className="text-text-secondary">Gross</dt>
                        <dd className="mt-0.5 font-medium">
                          {tx.gross ? <Money amountMinor={tx.gross} currency={tx.currency} /> : '—'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-text-secondary">Fee</dt>
                        <dd className="mt-0.5 font-medium">
                          {tx.fee ? <Money amountMinor={tx.fee} currency={tx.currency} /> : '—'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-text-secondary">Tax</dt>
                        <dd className="mt-0.5 font-medium">
                          {tx.tax ? <Money amountMinor={tx.tax} currency={tx.currency} /> : '—'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-text-secondary">Net</dt>
                        <dd className="mt-0.5 font-medium">
                          {tx.net ? <Money amountMinor={tx.net} currency={tx.currency} /> : '—'}
                        </dd>
                      </div>
                    </dl>
                  )}

                  {tx.flags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 border-t border-border pt-2.5">
                      {tx.flags.map((flag) => (
                        <Badge key={flag} variant="warning">
                          {flag}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>

                {/* Reconciliation state */}
                <div className="rounded-[var(--radius-md)] border border-border p-3.5 text-[13px]">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                    Reconciliation
                  </div>
                  {detail.reconciliation ? (
                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge
                          variant={
                            getOutcomeMeta(detail.reconciliation.outcome as ReconciliationOutcome)
                              .variant
                          }
                          dot
                        >
                          {
                            getOutcomeMeta(detail.reconciliation.outcome as ReconciliationOutcome)
                              .label
                          }
                        </Badge>
                        <span className="text-text-secondary">
                          via stage {detail.reconciliation.stage} (
                          {getRuleLabel(detail.reconciliation.rule)})
                        </span>
                      </div>
                      <Link
                        to={`/orgs/${orgId}/reconciliation/${detail.reconciliation.runId}?outcome=${detail.reconciliation.outcome}`}
                        className="text-[12px] font-medium text-accent hover:underline"
                      >
                        View run
                      </Link>
                    </div>
                  ) : (
                    <p className="mt-1 text-text-secondary">Not in a run yet</p>
                  )}
                </div>

                {/* Open exception */}
                <div className="rounded-[var(--radius-md)] border border-border p-3.5 text-[13px]">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                    Open exception
                  </div>
                  {detail.openException ? (
                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Badge
                          variant={SEVERITY_META[detail.openException.severity].variant}
                          dot
                        >
                          {SEVERITY_META[detail.openException.severity].label}
                        </Badge>
                        <Badge
                          variant={EXCEPTION_STATUS_META[detail.openException.status].variant}
                          dot
                        >
                          {EXCEPTION_STATUS_META[detail.openException.status].label}
                        </Badge>
                      </div>
                      <Link
                        to={`/orgs/${orgId}/exceptions/${detail.openException.id}`}
                        className="text-[12px] font-medium text-accent hover:underline"
                      >
                        Open workspace
                      </Link>
                    </div>
                  ) : (
                    <p className="mt-1 text-text-secondary">No open exception</p>
                  )}
                </div>

                {/* Import batch */}
                <div className="rounded-[var(--radius-md)] border border-border p-3.5 text-[13px]">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                    Import batch
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="truncate text-text-primary">
                      {detail.importBatch.filename}{' '}
                      <span className="tabular-nums text-text-secondary">
                        (row {detail.importBatch.rowNumber})
                      </span>
                    </span>
                    <Link
                      to={`/orgs/${orgId}/imports/${detail.importBatch.id}`}
                      className="shrink-0 text-[12px] font-medium text-accent hover:underline"
                    >
                      View batch
                    </Link>
                  </div>
                </div>

                {/* Collapsed Original source row */}
                <details className="rounded-[var(--radius-md)] border border-border bg-surface-subtle p-3.5">
                  <summary className="cursor-pointer text-[12px] font-medium text-text-secondary">
                    Original source row
                  </summary>
                  <div
                    tabIndex={0}
                    role="region"
                    aria-label="Original source row fields"
                    className="mt-2.5 overflow-x-auto rounded-[var(--radius-sm)] border border-border bg-surface"
                  >
                    <table className="w-full border-collapse text-left font-mono text-[11px]">
                      <thead>
                        <tr className="border-b border-border bg-surface-subtle text-text-secondary">
                          <th className="px-2.5 py-1.5">Column</th>
                          <th className="px-2.5 py-1.5">Value</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(detail.rawPayload).map(([k, v]) => (
                          <tr key={k} className="border-b border-border last:border-b-0">
                            <td className="px-2.5 py-1.5 align-top text-text-secondary">{k}</td>
                            <td className="px-2.5 py-1.5 align-top break-all text-text-primary">
                              {v === null || v === undefined ? '' : String(v)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              </div>
            ) : null}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

