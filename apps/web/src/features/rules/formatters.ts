import {
  currencyExponent,
  formatMinorUnits,
  type RuleSetConfig,
} from '@reconly/shared';

/**
 * Formats an integer basis-points score (0..10000) as a percentage string
 * using integer-only arithmetic (e.g. 6000 -> "60.00%", 7550 -> "75.50%", 1 -> "0.01%").
 */
export function bpsToPercentString(bps: number): string {
  const clamped = Math.max(0, Math.min(10000, Math.trunc(bps)));
  const whole = Math.floor(clamped / 100);
  const frac = String(clamped % 100).padStart(2, '0');
  return `${whole}.${frac}%`;
}

/**
 * Formats an integer basis-points score (0..10000) as a plain decimal string
 * suitable for prefilling a percentage input (e.g. 6000 -> "60.00").
 */
export function bpsToPlainPercentInput(bps: number): string {
  const clamped = Math.max(0, Math.min(10000, Math.trunc(bps)));
  const whole = Math.floor(clamped / 100);
  const frac = String(clamped % 100).padStart(2, '0');
  return `${whole}.${frac}`;
}

/**
 * Parses a percentage string (0..100 with up to 2 decimal places) into integer
 * basis points (0..10000) using string/integer arithmetic only (no floats).
 */
export function percentStringToBps(
  raw: string,
): { ok: true; bps: number } | { ok: false; error: string } {
  const trimmed = raw.trim().replace(/%$/, '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Minimum score is required' };
  }
  const match = /^(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!match) {
    return { ok: false, error: 'Enter a percentage between 0 and 100 (e.g. 60.00)' };
  }
  const whole = match[1]!;
  const frac = match[2] ?? '';
  if (frac.length > 2) {
    return { ok: false, error: 'At most 2 decimal places allowed (0.01% steps)' };
  }
  if (whole.length > 3) {
    return { ok: false, error: 'Score must be between 0 and 100%' };
  }
  const bps = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (bps < 0 || bps > 10000) {
    return { ok: false, error: 'Score must be between 0 and 100%' };
  }
  return { ok: true, bps };
}

/**
 * Converts a minor-unit integer string (e.g. "500000") into a plain decimal string
 * (e.g. "5000.00") for prefilling a money input without floating-point arithmetic.
 */
export function formatMinorPlainForInput(minorStr: string, currency: string): string {
  let exponent = 2;
  try {
    exponent = currencyExponent(currency);
  } catch {
    exponent = 2;
  }
  const raw = minorStr.trim();
  const isNeg = raw.startsWith('-');
  const digits = isNeg ? raw.slice(1) : raw;
  if (!/^\d+$/.test(digits)) {
    return '0';
  }
  if (exponent === 0) {
    return isNeg ? `-${digits}` : digits;
  }
  const padded = digits.padStart(exponent + 1, '0');
  const intPart = padded.slice(0, -exponent);
  const fracPart = padded.slice(-exponent);
  return `${isNeg ? '-' : ''}${intPart}.${fracPart}`;
}

export function shortenHash(hash: string, length = 12): string {
  if (hash.length <= length) return hash;
  return hash.slice(0, length);
}

export interface RuleDiffRow {
  key: string;
  group: string;
  label: string;
  valueA: string;
  valueB: string;
  changed: boolean;
}

function formatDays(n: number): string {
  return n === 1 ? '1 day' : `${n} days`;
}

export function diffRuleSetConfigs(
  a: RuleSetConfig,
  b: RuleSetConfig,
  currency: string,
): RuleDiffRow[] {
  const fieldsA = a.exactReference.fields.join(', ');
  const fieldsB = b.exactReference.fields.join(', ');
  const tolA = formatMinorUnits(a.feeAware.toleranceMinor, currency);
  const tolB = formatMinorUnits(b.feeAware.toleranceMinor, currency);
  const appA = formatMinorUnits(a.approval.reviewerRequiredAboveMinor, currency);
  const appB = formatMinorUnits(b.approval.reviewerRequiredAboveMinor, currency);
  const minScoreA = bpsToPercentString(a.candidates.minScore);
  const minScoreB = bpsToPercentString(b.candidates.minScore);

  const rows: Array<Omit<RuleDiffRow, 'changed'>> = [
    {
      key: 'exactReference.fields',
      group: 'Exact reference',
      label: 'Reference fields',
      valueA: fieldsA,
      valueB: fieldsB,
    },
    {
      key: 'amountDate.windowDays',
      group: 'Amount & date window',
      label: 'Date window',
      valueA: formatDays(a.amountDate.windowDays),
      valueB: formatDays(b.amountDate.windowDays),
    },
    {
      key: 'amountDate.sameDirection',
      group: 'Amount & date window',
      label: 'Direction requirement',
      valueA: a.amountDate.sameDirection ? 'Same direction required' : 'Any direction',
      valueB: b.amountDate.sameDirection ? 'Same direction required' : 'Any direction',
    },
    {
      key: 'feeAware.toleranceMinor',
      group: 'Fee-aware matching',
      label: 'Fee tolerance',
      valueA: tolA,
      valueB: tolB,
    },
    {
      key: 'feeAware.groupBySettlementId',
      group: 'Fee-aware matching',
      label: 'Group by settlement ID',
      valueA: a.feeAware.groupBySettlementId ? 'Enabled' : 'Disabled',
      valueB: b.feeAware.groupBySettlementId ? 'Enabled' : 'Disabled',
    },
    {
      key: 'delay.expectedDays',
      group: 'Settlement delay',
      label: 'Expected settlement days',
      valueA: formatDays(a.delay.expectedDays),
      valueB: formatDays(b.delay.expectedDays),
    },
    {
      key: 'delay.maxDays',
      group: 'Settlement delay',
      label: 'Maximum delay before missing',
      valueA: formatDays(a.delay.maxDays),
      valueB: formatDays(b.delay.maxDays),
    },
    {
      key: 'candidates.maxPerRecord',
      group: 'Candidate suggestions',
      label: 'Max candidates per record',
      valueA: String(a.candidates.maxPerRecord),
      valueB: String(b.candidates.maxPerRecord),
    },
    {
      key: 'candidates.minScore',
      group: 'Candidate suggestions',
      label: 'Minimum match score',
      valueA: minScoreA,
      valueB: minScoreB,
    },
    {
      key: 'approval.reviewerRequiredAboveMinor',
      group: 'Approval',
      label: 'Reviewer required above',
      valueA: appA,
      valueB: appB,
    },
  ];

  return rows.map((row) => ({
    ...row,
    changed: row.valueA !== row.valueB,
  }));
}

