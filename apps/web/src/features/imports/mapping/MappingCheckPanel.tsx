import type { MappingCheck } from '@reconly/shared';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { Badge, Money, Panel, Tooltip } from '../../../components/ui';
import { formatTimestamp } from '../formatters';
import { ISSUE_CODE_LABELS } from './mapping-helpers';

export interface MappingCheckPanelProps {
  check: MappingCheck | null;
  timezone: string;
  checking: boolean;
  error: string | null;
}

export function MappingCheckPanel({
  check,
  timezone,
  checking,
  error,
}: MappingCheckPanelProps) {
  return (
    <Panel
      title="Normalization dry run"
      description="Live preview of the first 10 rows using the current mapping configuration."
      actions={
        checking ? (
          <Badge variant="info">Checking...</Badge>
        ) : check ? (
          <Badge variant={check.summary.rejected > 0 ? 'warning' : 'success'}>
            {check.summary.ok + check.summary.withWarnings}/{check.summary.total} valid
          </Badge>
        ) : null
      }
    >
      {error && (
        <div
          role="alert"
          className="mb-3 rounded-[var(--radius-md)] border border-danger/30 bg-danger-bg px-3 py-2 text-[12px] text-danger"
        >
          {error}
        </div>
      )}

      {!check ? (
        <p className="text-[13px] text-text-secondary">
          Complete required mapping selections to preview normalized output.
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap gap-4 text-[12px] tabular-nums">
            <span className="inline-flex items-center gap-1.5 text-success">
              <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.5} />
              OK: <strong>{check.summary.ok}</strong>
            </span>
            <span className="text-warning">
              Warnings: <strong>{check.summary.withWarnings}</strong>
            </span>
            <span className={check.summary.rejected > 0 ? 'text-danger' : 'text-text-secondary'}>
              Rejected: <strong>{check.summary.rejected}</strong>
            </span>
          </div>

          {check.summary.topIssueCodes.length > 0 && (
            <div className="rounded-[var(--radius-md)] border border-border bg-surface-subtle px-3 py-2">
              <p className="text-[11px] font-medium uppercase tracking-[0.04em] text-text-secondary">
                Top issues
              </p>
              <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-text-primary">
                {check.summary.topIssueCodes.map((item) => (
                  <li key={item.code}>
                    {ISSUE_CODE_LABELS[item.code]} ({item.count})
                  </li>
                ))}
              </ul>
            </div>
          )}

          {check.allPreviewRowsRejected && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-[var(--radius-md)] border border-warning/40 bg-warning-bg px-3 py-2 text-[12px] text-warning"
            >
              <AlertTriangle className="h-4 w-4 shrink-0" strokeWidth={1.5} />
              <span>
                All preview rows were rejected with the current mapping. Verify amount units and date formats before saving.
              </span>
            </div>
          )}

          <div
            tabIndex={0}
            role="region"
            aria-label="Normalized preview rows"
            className="w-full overflow-x-auto rounded-[var(--radius-md)] border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <table className="w-full border-collapse text-left text-[12px] leading-5">
              <thead className="border-b border-border bg-surface-subtle text-text-secondary">
                <tr>
                  <th scope="col" className="px-2.5 py-1.5 font-medium whitespace-nowrap">Row</th>
                  <th scope="col" className="px-2.5 py-1.5 font-medium whitespace-nowrap">Kind</th>
                  <th scope="col" className="px-2.5 py-1.5 font-medium whitespace-nowrap">Direction</th>
                  <th scope="col" className="px-2.5 py-1.5 font-medium whitespace-nowrap">Reference</th>
                  <th scope="col" className="px-2.5 py-1.5 text-right font-medium whitespace-nowrap">Amount</th>
                  <th scope="col" className="px-2.5 py-1.5 font-medium whitespace-nowrap">Currency</th>
                  <th scope="col" className="px-2.5 py-1.5 font-medium whitespace-nowrap">Occurred at</th>
                  <th scope="col" className="px-2.5 py-1.5 font-medium whitespace-nowrap">Value date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {check.rows.slice(0, 10).map((row) => {
                  const n = row.normalized;
                  if (!n) {
                    return (
                      <tr key={row.recordNumber} className="bg-danger-bg/30">
                        <td className="px-2.5 py-1.5 font-mono tabular-nums text-text-secondary">
                          {row.recordNumber}
                        </td>
                        <td colSpan={7} className="px-2.5 py-1.5 text-danger">
                          Rejected:{' '}
                          {row.issues.map((i) => ISSUE_CODE_LABELS[i.code]).join('; ')}
                        </td>
                      </tr>
                    );
                  }
                  return (
                    <tr key={row.recordNumber} className="hover:bg-surface-subtle">
                      <td className="px-2.5 py-1.5 font-mono tabular-nums text-text-secondary">
                        {row.recordNumber}
                      </td>
                      <td className="px-2.5 py-1.5 font-mono text-text-primary">{n.kind}</td>
                      <td className="px-2.5 py-1.5 text-text-secondary">{n.direction}</td>
                      <td className="px-2.5 py-1.5 font-mono text-text-primary">
                        {n.reference ?? '—'}
                      </td>
                      <td className="px-2.5 py-1.5 text-right">
                        <Money amountMinor={n.amountMinor} currency={n.currency} />
                      </td>
                      <td className="px-2.5 py-1.5 font-mono text-text-secondary">
                        {n.currency}
                      </td>
                      <td className="px-2.5 py-1.5 whitespace-nowrap tabular-nums text-text-secondary">
                        {n.occurredAt ? (
                          <Tooltip content={n.occurredAt}>
                            <span>{formatTimestamp(n.occurredAt, timezone)}</span>
                          </Tooltip>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-2.5 py-1.5 font-mono tabular-nums text-text-secondary">
                        {n.valueDate}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Panel>
  );
}

