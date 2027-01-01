import { DEFAULT_RULE_SET } from '@reconly/shared';
import { describe, expect, it } from 'vitest';
import {
  bpsToPercentString,
  bpsToPlainPercentInput,
  diffRuleSetConfigs,
  formatMinorPlainForInput,
  percentStringToBps,
} from './formatters';

describe('rules formatters', () => {
  it('formats basis points to percentage strings using integer arithmetic', () => {
    expect(bpsToPercentString(0)).toBe('0.00%');
    expect(bpsToPercentString(1)).toBe('0.01%');
    expect(bpsToPercentString(6000)).toBe('60.00%');
    expect(bpsToPercentString(7550)).toBe('75.50%');
    expect(bpsToPercentString(10000)).toBe('100.00%');
    expect(bpsToPlainPercentInput(7550)).toBe('75.50');
  });

  it('parses percentage strings to basis points and rejects >2 decimals or out of range', () => {
    expect(percentStringToBps('60')).toEqual({ ok: true, bps: 6000 });
    expect(percentStringToBps('75.5')).toEqual({ ok: true, bps: 7550 });
    expect(percentStringToBps('0.01%')).toEqual({ ok: true, bps: 1 });
    expect(percentStringToBps('100.00')).toEqual({ ok: true, bps: 10000 });
    expect(percentStringToBps('60.123').ok).toBe(false);
    expect(percentStringToBps('100.01').ok).toBe(false);
    expect(percentStringToBps('-1').ok).toBe(false);
  });

  it('formats minor units for plain input without floats', () => {
    expect(formatMinorPlainForInput('5000000', 'INR')).toBe('50000.00');
    expect(formatMinorPlainForInput('0', 'INR')).toBe('0.00');
    expect(formatMinorPlainForInput('5', 'INR')).toBe('0.05');
    expect(formatMinorPlainForInput('100', 'JPY')).toBe('100');
  });

  it('diffs two rule set configs and flags only changed parameters', () => {
    const modified = {
      ...DEFAULT_RULE_SET,
      amountDate: { ...DEFAULT_RULE_SET.amountDate, windowDays: 5 },
      candidates: { ...DEFAULT_RULE_SET.candidates, minScore: 7550 },
    };
    const rows = diffRuleSetConfigs(DEFAULT_RULE_SET, modified, 'INR');
    const changed = rows.filter((r) => r.changed);
    expect(changed.map((r) => r.key)).toEqual([
      'amountDate.windowDays',
      'candidates.minScore',
    ]);
    expect(changed[1]!.valueB).toBe('75.50%');
  });
});

