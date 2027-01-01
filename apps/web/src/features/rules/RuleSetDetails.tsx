import type { RuleSetConfig } from '@reconly/shared';
import { clsx } from 'clsx';
import { ChevronDown, ChevronRight, Minus } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Badge, Button, Money } from '../../components/ui';
import { bpsToPercentString, diffRuleSetConfigs } from './formatters';

interface ParameterItemProps {
  label: string;
  value: ReactNode;
  description: string;
  sensitivity?: string;
}

function ParameterItem({ label, value, description, sensitivity }: ParameterItemProps) {
  return (
    <div className="flex flex-col gap-1 border-b border-border/60 py-2.5 last:border-b-0 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-text-primary">{label}</div>
        <p className="mt-0.5 text-[12px] text-text-secondary">{description}</p>
        {sensitivity && (
          <p className="mt-0.5 text-[11px] text-text-tertiary">{sensitivity}</p>
        )}
      </div>
      <div className="shrink-0 text-[13px] font-medium text-text-primary tabular-nums sm:text-right">
        {value}
      </div>
    </div>
  );
}

interface ParameterGroupProps {
  title: string;
  children: ReactNode;
}

function ParameterGroup({ title, children }: ParameterGroupProps) {
  return (
    <section className="rounded-[var(--radius-md)] border border-border bg-surface-subtle/40 px-4 py-3">
      <h3 className="text-[12px] font-semibold uppercase tracking-[0.04em] text-text-secondary">
        {title}
      </h3>
      <div className="mt-1.5">{children}</div>
    </section>
  );
}

export interface RuleSetParametersProps {
  config: RuleSetConfig;
  currency: string;
}

export function RuleSetParameters({ config, currency }: RuleSetParametersProps) {
  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
      <ParameterGroup title="Exact reference">
        <ParameterItem
          label="Reference fields"
          value={
            <span className="font-mono text-[12px]">
              {config.exactReference.fields.join(', ')}
            </span>
          }
          description="Matches a gateway record to a bank record when any normalized reference matches exactly."
        />
      </ParameterGroup>

      <ParameterGroup title="Amount & date window">
        <ParameterItem
          label="Date window"
          value={`${config.amountDate.windowDays} ${config.amountDate.windowDays === 1 ? 'day' : 'days'}`}
          description="Maximum calendar-day difference allowed between gateway and bank value dates."
          sensitivity="Wider windows increase false matches when many transactions share the same amount."
        />
        <ParameterItem
          label="Direction requirement"
          value={config.amountDate.sameDirection ? 'Same direction required' : 'Any direction'}
          description="Controls whether credit/debit direction must match for amount-and-date candidates."
        />
      </ParameterGroup>

      <ParameterGroup title="Fee-aware matching">
        <ParameterItem
          label="Fee tolerance"
          value={
            <Money
              amountMinor={config.feeAware.toleranceMinor}
              currency={currency}
              highlightNegative={false}
            />
          }
          description="Maximum difference allowed between computed net gateway amount and bank credit."
          sensitivity="Higher tolerance absorbs larger fee discrepancies without flagging them for review."
        />
        <ParameterItem
          label="Group by settlement ID"
          value={config.feeAware.groupBySettlementId ? 'Enabled' : 'Disabled'}
          description="Groups gateway payments by settlement ID before matching against batch bank credits."
        />
      </ParameterGroup>

      <ParameterGroup title="Settlement delay">
        <ParameterItem
          label="Expected settlement days"
          value={`${config.delay.expectedDays} ${config.delay.expectedDays === 1 ? 'day' : 'days'}`}
          description="Typical number of calendar days before a gateway payment settles at the bank."
        />
        <ParameterItem
          label="Maximum delay before missing"
          value={`${config.delay.maxDays} ${config.delay.maxDays === 1 ? 'day' : 'days'}`}
          description="Unmatched gateway records within this window are classified as pending rather than missing."
          sensitivity="Lower maximum days surfaces delayed settlements sooner."
        />
      </ParameterGroup>

      <ParameterGroup title="Candidate suggestions">
        <ParameterItem
          label="Max candidates per record"
          value={String(config.candidates.maxPerRecord)}
          description="Maximum number of candidate bank matches attached to a record for manual review."
        />
        <ParameterItem
          label="Minimum match score"
          value={bpsToPercentString(config.candidates.minScore)}
          description="Minimum deterministic similarity score required to propose a candidate pair."
          sensitivity="Lower minimum scores show more weak candidates for manual review."
        />
      </ParameterGroup>

      <ParameterGroup title="Approval">
        <ParameterItem
          label="Reviewer required above"
          value={
            <Money
              amountMinor={config.approval.reviewerRequiredAboveMinor}
              currency={currency}
              highlightNegative={false}
            />
          }
          description="Exception resolutions strictly above this amount require four-eyes reviewer approval."
        />
      </ParameterGroup>
    </div>
  );
}

export interface RuleSetDiffTableProps {
  configA: RuleSetConfig;
  labelA: string;
  configB: RuleSetConfig;
  labelB: string;
  currency: string;
  defaultShowUnchanged?: boolean;
}

export function RuleSetDiffTable({
  configA,
  labelA,
  configB,
  labelB,
  currency,
  defaultShowUnchanged = false,
}: RuleSetDiffTableProps) {
  const [showUnchanged, setShowUnchanged] = useState(defaultShowUnchanged);
  const rows = diffRuleSetConfigs(configA, configB, currency);
  const changedRows = rows.filter((r) => r.changed);
  const unchangedRows = rows.filter((r) => !r.changed);
  const visibleRows = showUnchanged ? rows : changedRows;

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12px] text-text-secondary">
          {changedRows.length === 0
            ? 'No parameter differences between these versions.'
            : `${changedRows.length} ${changedRows.length === 1 ? 'parameter' : 'parameters'} changed between ${labelA} and ${labelB}.`}
        </p>
        {unchangedRows.length > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setShowUnchanged((prev) => !prev)}
            aria-expanded={showUnchanged}
          >
            {showUnchanged ? (
              <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.5} />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.5} />
            )}
            {showUnchanged
              ? `Hide unchanged (${unchangedRows.length})`
              : `Show unchanged (${unchangedRows.length})`}
          </Button>
        )}
      </div>

      {visibleRows.length > 0 && (
        <div
          tabIndex={0}
          role="region"
          aria-label="Rule set version comparison"
          className="w-full overflow-x-auto rounded-[var(--radius-lg)] border border-border bg-surface"
        >
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-border bg-surface-subtle text-[11px] font-medium uppercase tracking-[0.04em] text-text-secondary">
                <th className="px-3 py-2">Parameter</th>
                <th className="px-3 py-2">{labelA}</th>
                <th className="px-3 py-2">{labelB}</th>
                <th className="px-3 py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border text-[13px]">
              {visibleRows.map((row) => (
                <tr
                  key={row.key}
                  className={clsx(row.changed && 'bg-info-subtle/35')}
                >
                  <td className="px-3 py-2.5">
                    <div className="font-medium text-text-primary">{row.label}</div>
                    <div className="text-[11px] text-text-tertiary">{row.group}</div>
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[12px] text-text-primary tabular-nums">
                    {row.valueA}
                  </td>
                  <td className="px-3 py-2.5 font-mono text-[12px] text-text-secondary tabular-nums">
                    {row.valueB}
                  </td>
                  <td className="px-3 py-2.5">
                    {row.changed ? (
                      <Badge variant="info">Changed</Badge>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[12px] text-text-tertiary">
                        <Minus className="h-3 w-3" strokeWidth={1.5} />
                        Unchanged
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

