import type { MatchGroupResponse } from '@reconly/shared';
import { Badge, Dialog, Money } from '../../components/ui';
import { getOutcomeMeta, type ReconciliationOutcome } from '../../lib/outcomes';
import {
  explainMatchGroupEvidence,
  extractCandidateScores,
  formatBasisPointsPercent,
  getRuleLabel,
} from './evidence';

export interface MatchGroupDialogProps {
  group: MatchGroupResponse | null;
  onOpenChange: (open: boolean) => void;
}

function getOutcomeMetaSafe(outcome: string) {
  if (outcome === 'IGNORED') {
    return getOutcomeMeta('IGNORED_OR_EXCLUDED');
  }
  return getOutcomeMeta(outcome as ReconciliationOutcome);
}

export function MatchGroupDialog({ group, onOpenChange }: MatchGroupDialogProps) {
  if (!group) return null;

  const meta = getOutcomeMetaSafe(group.outcome);
  const currency = group.members[0]?.currency ?? 'INR';
  const explanationLines = explainMatchGroupEvidence(group);
  const candidateScores =
    group.outcome === 'REQUIRES_REVIEW' ? extractCandidateScores(group.evidence) : new Map();

  return (
    <Dialog
      open={Boolean(group)}
      onOpenChange={onOpenChange}
      title={`Group #${group.groupIndex + 1}`}
      description={`${getRuleLabel(group.ruleId)} · Stage ${group.stage} · Confidence ${group.confidenceClass}`}
      maxWidthClassName="max-w-4xl"
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Badge variant={meta.variant}>{meta.label}</Badge>
          <span className="font-mono text-[12px] text-text-secondary">{group.ruleId}</span>
        </div>

        <div className="grid grid-cols-3 gap-3 rounded-[var(--radius-md)] border border-border bg-bg-subtle p-3">
          <div>
            <div className="text-[11px] font-medium uppercase tracking-wide text-text-secondary">
              Expected
            </div>
            <div className="mt-1 text-[14px] font-medium">
              <Money amountMinor={group.expectedMinor} currency={currency} highlightNegative={false} />
            </div>
          </div>
          <div>
            <div className="text-[11px] font-medium uppercase tracking-wide text-text-secondary">
              Observed
            </div>
            <div className="mt-1 text-[14px] font-medium">
              <Money amountMinor={group.observedMinor} currency={currency} highlightNegative={false} />
            </div>
          </div>
          <div>
            <div className="text-[11px] font-medium uppercase tracking-wide text-text-secondary">
              Difference
            </div>
            <div className="mt-1 text-[14px] font-medium">
              <Money amountMinor={group.diffMinor} currency={currency} />
            </div>
          </div>
        </div>

        <div className="rounded-[var(--radius-md)] border border-border bg-surface p-3">
          <h3 className="text-[13px] font-semibold text-text-primary">Explanation</h3>
          <ul className="mt-1.5 flex flex-col gap-1 text-[13px] text-text-secondary">
            {explanationLines.map((line, idx) => (
              <li key={idx}>{line}</li>
            ))}
          </ul>
        </div>

        <div>
          <h3 className="mb-2 text-[13px] font-semibold text-text-primary">
            Members ({group.members.length})
          </h3>
          <div
            tabIndex={0}
            role="region"
            aria-label="Match group members"
            className="overflow-x-auto rounded-[var(--radius-md)] border border-border"
          >
            <table className="w-full border-collapse text-left text-[12px]">
              <thead className="border-b border-border bg-bg-subtle text-text-secondary">
                <tr>
                  <th className="px-3 py-2 font-medium">Role</th>
                  <th className="px-3 py-2 font-medium">Source</th>
                  <th className="px-3 py-2 font-medium">Kind</th>
                  <th className="px-3 py-2 font-medium">Dir</th>
                  <th className="px-3 py-2 font-medium">Reference</th>
                  <th className="px-3 py-2 font-medium text-right">Amount</th>
                  <th className="px-3 py-2 font-medium">Value date</th>
                  {candidateScores.size > 0 && (
                    <th className="px-3 py-2 font-medium">Candidate score</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-border bg-surface">
                {group.members.map((m) => {
                  const score = candidateScores.get(m.transactionId);
                  return (
                    <tr key={m.transactionId}>
                      <td className="px-3 py-2 font-medium text-text-primary">{m.role}</td>
                      <td className="px-3 py-2 text-text-secondary">{m.sourceName}</td>
                      <td className="px-3 py-2 text-text-secondary">{m.kind}</td>
                      <td className="px-3 py-2 text-text-secondary">{m.direction}</td>
                      <td className="px-3 py-2 font-mono text-text-primary">
                        {m.reference ?? '—'}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Money amountMinor={m.amountMinor} currency={m.currency} highlightNegative={false} />
                      </td>
                      <td className="px-3 py-2 tabular-nums text-text-secondary">{m.valueDate}</td>
                      {candidateScores.size > 0 && (
                        <td className="px-3 py-2 tabular-nums text-text-secondary">
                          {score ? (
                            <span>
                              {formatBasisPointsPercent(score.totalScore)} (amt{' '}
                              {formatBasisPointsPercent(score.amountScore)}, date{' '}
                              {formatBasisPointsPercent(score.dateScore)}
                              {score.referenceScore !== undefined
                                ? `, ref ${formatBasisPointsPercent(score.referenceScore)}`
                                : ''}
                              )
                            </span>
                          ) : (
                            '—'
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <details className="rounded-[var(--radius-md)] border border-border bg-bg-subtle px-3 py-2">
          <summary className="cursor-pointer text-[12px] font-medium text-text-secondary">
            Raw evidence
          </summary>
          <pre className="mt-2 overflow-x-auto font-mono text-[11px] text-text-primary">
            {JSON.stringify(group.evidence, null, 2)}
          </pre>
        </details>
      </div>
    </Dialog>
  );
}

