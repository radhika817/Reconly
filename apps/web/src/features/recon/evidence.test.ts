import { describe, expect, it } from 'vitest';
import {
  explainMatchGroupEvidence,
  extractCandidateScores,
  formatBasisPointsPercent,
  getRuleLabel,
  integerPercent,
} from './evidence';

describe('recon evidence helpers', () => {
  it.each([
    {
      ruleId: 'stage1.exact_reference',
      outcome: 'MATCHED',
      evidence: { matchedField: 'reference', reference: 'PAY-100' },
      expectedSubstring: 'PAY-100',
    },
    {
      ruleId: 'stage2.amount_date_window',
      outcome: 'MATCHED',
      evidence: { dayDiff: 2, windowDays: 3 },
      expectedSubstring: 'within 2 day(s)',
    },
    {
      ruleId: 'stage3.settlement_batch',
      outcome: 'FEE_OR_TAX_DIFFERENCE',
      evidence: { settlementId: 'SET-01', components: ['fee', 'tax'] },
      expectedSubstring: 'SET-01',
    },
    {
      ruleId: 'stage3.fee_aware_single',
      outcome: 'MATCHED',
      evidence: {},
      expectedSubstring: 'net amount',
    },
    {
      ruleId: 'stage4.candidate_suggestion',
      outcome: 'REQUIRES_REVIEW',
      evidence: { bestScore: 7154, pairs: [{ gatewayId: 'g1', bankId: 'b1' }] },
      expectedSubstring: '71%',
    },
    {
      ruleId: 'stage5.duplicate',
      outcome: 'DUPLICATE',
      evidence: { duplicateKey: 'gateway|INR|credit|REF-1|10000' },
      expectedSubstring: 'REF-1',
    },
    {
      ruleId: 'stage5.pending_or_delayed',
      outcome: 'PENDING_OR_DELAYED',
      evidence: { ageDays: 4, maxDays: 7 },
      expectedSubstring: 'aged 4 day(s)',
    },
    {
      ruleId: 'stage5.missing_in_bank',
      outcome: 'MISSING_IN_BANK',
      evidence: { ageDays: 12, maxDays: 7 },
      expectedSubstring: 'exceeding the 7-day',
    },
    {
      ruleId: 'stage5.missing_in_gateway',
      outcome: 'MISSING_IN_GATEWAY',
      evidence: {},
      expectedSubstring: 'no matching gateway record',
    },
    {
      ruleId: 'custom.unknown_rule',
      outcome: 'AMOUNT_MISMATCH',
      evidence: { foo: 'bar', count: 3 },
      expectedSubstring: 'foo: bar',
    },
  ])('explains $ruleId ($outcome)', ({ ruleId, outcome, evidence, expectedSubstring }) => {
    const lines = explainMatchGroupEvidence({
      ruleId,
      outcome: outcome as never,
      evidence,
      expectedMinor: '10000',
      observedMinor: '10000',
      diffMinor: '0',
    });
    expect(lines.join(' ')).toContain(expectedSubstring);
    if (!ruleId.startsWith('custom.')) {
      expect(getRuleLabel(ruleId)).not.toBe(ruleId);
    }
  });

  it('computes integer percent and basis points without floats', () => {
    expect(integerPercent(1, 3)).toBe(33);
    expect(integerPercent(0, 10)).toBe(0);
    expect(integerPercent(5, 0)).toBe(0);
    expect(formatBasisPointsPercent(7154)).toBe('71%');
    expect(formatBasisPointsPercent(9880)).toBe('98%');
  });

  it('extracts candidate scores by member id', () => {
    const scores = extractCandidateScores({
      pairs: [
        {
          gatewayId: 'gw-1',
          bankId: 'bk-1',
          totalScore: 7154,
          amountScore: 9880,
          dateScore: 7858,
          referenceScore: 1000,
        },
      ],
    });
    expect(scores.get('bk-1')).toEqual({
      totalScore: 7154,
      amountScore: 9880,
      dateScore: 7858,
      referenceScore: 1000,
    });
    expect(scores.get('gw-1')?.totalScore).toBe(7154);
  });
});

