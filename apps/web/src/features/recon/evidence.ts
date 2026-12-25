import type { MatchGroupResponse } from '@reconly/shared';

export const RULE_LABELS: Record<string, string> = {
  'stage1.exact_reference': 'Exact reference',
  'stage2.amount_date_window': 'Amount & date window',
  'stage3.settlement_batch': 'Settlement batch',
  'stage3.fee_aware_single': 'Fee-aware single payment',
  'stage4.candidate_suggestion': 'Candidate suggestion',
  'stage5.duplicate': 'Duplicate record',
  'stage5.pending_or_delayed': 'Pending or delayed',
  'stage5.missing_in_bank': 'Missing in bank',
  'stage5.missing_in_gateway': 'Missing in gateway',
};

export function getRuleLabel(ruleId: string): string {
  return RULE_LABELS[ruleId] ?? ruleId;
}

export function integerPercent(part: number, total: number): number {
  if (total <= 0 || part <= 0) return 0;
  return Math.floor((part * 100) / total);
}

export function formatBasisPointsPercent(bps: number): string {
  const clamped = Math.max(0, Math.trunc(bps));
  return `${Math.floor(clamped / 100)}%`;
}

export interface CandidateScoreInfo {
  totalScore: number;
  amountScore: number;
  dateScore: number;
  referenceScore?: number;
}

export function extractCandidateScores(
  evidence: Record<string, unknown>,
): Map<string, CandidateScoreInfo> {
  const map = new Map<string, CandidateScoreInfo>();
  const pairs = evidence.pairs;
  if (!Array.isArray(pairs)) return map;

  for (const item of pairs) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Record<string, unknown>;
    if (
      typeof p.totalScore !== 'number' ||
      typeof p.amountScore !== 'number' ||
      typeof p.dateScore !== 'number'
    ) {
      continue;
    }
    const info: CandidateScoreInfo = {
      totalScore: p.totalScore,
      amountScore: p.amountScore,
      dateScore: p.dateScore,
      ...(typeof p.referenceScore === 'number' ? { referenceScore: p.referenceScore } : {}),
    };
    if (typeof p.bankId === 'string') {
      const existing = map.get(p.bankId);
      if (!existing || info.totalScore > existing.totalScore) {
        map.set(p.bankId, info);
      }
    }
    if (typeof p.gatewayId === 'string') {
      const existing = map.get(p.gatewayId);
      if (!existing || info.totalScore > existing.totalScore) {
        map.set(p.gatewayId, info);
      }
    }
  }
  return map;
}

function formatFallbackKeyValues(evidence: Record<string, unknown>): string[] {
  const entries = Object.entries(evidence);
  if (entries.length === 0) {
    return ['No additional evidence details recorded.'];
  }
  return entries.map(([k, v]) => {
    const val =
      v === null || v === undefined
        ? '—'
        : typeof v === 'object'
          ? JSON.stringify(v)
          : String(v);
    return `${k}: ${val}`;
  });
}

export function explainMatchGroupEvidence(
  group: Pick<
    MatchGroupResponse,
    'ruleId' | 'outcome' | 'evidence' | 'expectedMinor' | 'observedMinor' | 'diffMinor'
  >,
): string[] {
  const ev = group.evidence ?? {};
  const lines: string[] = [];

  switch (group.ruleId) {
    case 'stage1.exact_reference': {
      const field = typeof ev.matchedField === 'string' ? ev.matchedField : 'reference';
      const ref = typeof ev.reference === 'string' ? ev.reference : '—';
      lines.push(`Matched on exact ${field} "${ref}" with matching currency and direction.`);
      if (group.outcome === 'FEE_OR_TAX_DIFFERENCE') {
        const comps = Array.isArray(ev.components) ? ev.components.join(' + ') : 'fee/tax';
        lines.push(`Bank amount equals gateway gross minus ${comps}.`);
      } else if (group.outcome === 'AMOUNT_MISMATCH') {
        lines.push('Exact reference matched, but the bank amount differs beyond tolerance.');
      } else if (group.outcome === 'AMBIGUOUS') {
        lines.push('Multiple records shared this reference on at least one side; withheld from matching.');
      }
      return lines;
    }

    case 'stage2.amount_date_window': {
      const dayDiff = typeof ev.dayDiff === 'number' ? ev.dayDiff : null;
      const win = typeof ev.windowDays === 'number' ? ev.windowDays : null;
      if (group.outcome === 'AMBIGUOUS') {
        lines.push('Multiple records shared the same amount within the date window; withheld from matching.');
      } else if (dayDiff !== null && win !== null) {
        lines.push(`Paired by identical amount within ${dayDiff} day(s) (window: ${win} days).`);
      } else {
        lines.push('Paired by identical amount within the configured value-date window.');
      }
      return lines;
    }

    case 'stage3.settlement_batch': {
      const sid = typeof ev.settlementId === 'string' ? ev.settlementId : '—';
      lines.push(`Grouped gateway payments under settlement ID "${sid}" against the bank credit.`);
      if (group.outcome === 'FEE_OR_TAX_DIFFERENCE') {
        const comps = Array.isArray(ev.components) ? ev.components.join(' + ') : 'fee/tax';
        lines.push(`Bank credit differs from computed net, explained by ${comps}.`);
      } else if (group.outcome === 'AMOUNT_MISMATCH') {
        lines.push('Settlement ID linked the batch, but the bank credit differs from expected net.');
      } else if (group.outcome === 'AMBIGUOUS') {
        lines.push('Multiple bank credits or conflicting settlement IDs prevented a unique match.');
      }
      if (ev.settlementRowMismatch === true) {
        lines.push('Note: gateway settlement summary row differed from the sum of payment nets.');
      }
      return lines;
    }

    case 'stage3.fee_aware_single': {
      if (group.outcome === 'AMBIGUOUS') {
        lines.push('Multiple single payments matched the net amount within the settlement delay window.');
      } else {
        lines.push('Matched single gateway payment net amount (gross minus fee and tax) to bank credit.');
      }
      return lines;
    }

    case 'stage4.candidate_suggestion': {
      const bestScore = typeof ev.bestScore === 'number' ? formatBasisPointsPercent(ev.bestScore) : null;
      const pairCount = Array.isArray(ev.pairs) ? ev.pairs.length : null;
      lines.push(
        bestScore
          ? `Suggested candidate match with best similarity score ${bestScore}${pairCount ? ` across ${pairCount} pair(s)` : ''}.`
          : 'Suggested candidate match based on amount, date proximity, and reference similarity.',
      );
      lines.push('Requires manual review before claiming.');
      return lines;
    }

    case 'stage5.duplicate': {
      const key = typeof ev.duplicateKey === 'string' ? ev.duplicateKey : null;
      lines.push(
        key
          ? `Multiple records share the same source, currency, direction, reference, and amount (${key}).`
          : 'Multiple records share the same source, currency, direction, reference, and amount.',
      );
      return lines;
    }

    case 'stage5.pending_or_delayed': {
      const age = typeof ev.ageDays === 'number' ? ev.ageDays : null;
      const maxDays = typeof ev.maxDays === 'number' ? ev.maxDays : null;
      lines.push(
        age !== null && maxDays !== null
          ? `Unmatched gateway record aged ${age} day(s), within the ${maxDays}-day settlement delay window.`
          : 'Unmatched gateway record still within the configured settlement delay window.',
      );
      if (ev.futureDated === true) {
        lines.push('Value date is after the run as-of date (future-dated).');
      }
      return lines;
    }

    case 'stage5.missing_in_bank': {
      const age = typeof ev.ageDays === 'number' ? ev.ageDays : null;
      const maxDays = typeof ev.maxDays === 'number' ? ev.maxDays : null;
      lines.push(
        age !== null && maxDays !== null
          ? `No matching bank entry found; aged ${age} day(s), exceeding the ${maxDays}-day delay window.`
          : 'No matching bank entry found past the configured settlement delay window.',
      );
      return lines;
    }

    case 'stage5.missing_in_gateway': {
      lines.push('Bank statement entry has no matching gateway record in this scope.');
      return lines;
    }

    default:
      return formatFallbackKeyValues(ev);
  }
}

