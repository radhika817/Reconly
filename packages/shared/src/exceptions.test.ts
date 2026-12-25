import { describe, expect, it } from 'vitest';
import {
  SEVERITY_AGE_BUMP_DAYS,
  SEVERITY_POLICY_VERSION,
  deriveSeverity,
} from './exceptions.js';

describe('deriveSeverity', () => {
  const threshold = 5_000_000n; // 50,000.00 INR; tenth = 500_000n

  it('exports policy version 1', () => {
    expect(SEVERITY_POLICY_VERSION).toBe(1);
    expect(SEVERITY_AGE_BUMP_DAYS).toBe(14);
  });

  it('uses absolute diffMinor for AMOUNT_MISMATCH and FEE_OR_TAX_DIFFERENCE', () => {
    expect(
      deriveSeverity({
        outcome: 'AMOUNT_MISMATCH',
        expectedMinor: 10_000_000n,
        observedMinor: 9_999_000n,
        diffMinor: -1_000n,
        approvalThresholdMinor: threshold,
        ageDays: 0,
      }),
    ).toEqual({ severity: 'low', basisMinor: 1_000n });

    expect(
      deriveSeverity({
        outcome: 'FEE_OR_TAX_DIFFERENCE',
        expectedMinor: 10_000_000n,
        observedMinor: 9_500_000n,
        diffMinor: -500_000n,
        approvalThresholdMinor: threshold,
        ageDays: 0,
      }),
    ).toEqual({ severity: 'medium', basisMinor: 500_000n });
  });

  it('uses max(expected, observed) for other outcomes', () => {
    expect(
      deriveSeverity({
        outcome: 'MISSING_IN_BANK',
        expectedMinor: 5_000_000n,
        observedMinor: 0n,
        diffMinor: -5_000_000n,
        approvalThresholdMinor: threshold,
        ageDays: 0,
      }),
    ).toEqual({ severity: 'high', basisMinor: 5_000_000n });

    expect(
      deriveSeverity({
        outcome: 'MISSING_IN_GATEWAY',
        expectedMinor: 0n,
        observedMinor: 499_999n,
        diffMinor: 499_999n,
        approvalThresholdMinor: threshold,
        ageDays: 0,
      }),
    ).toEqual({ severity: 'low', basisMinor: 499_999n });
  });

  it('tests exact threshold, one below, and tenth boundary', () => {
    expect(
      deriveSeverity({
        outcome: 'MISSING_IN_BANK',
        expectedMinor: threshold,
        observedMinor: 0n,
        diffMinor: 0n,
        approvalThresholdMinor: threshold,
        ageDays: 0,
      }).severity,
    ).toBe('high');

    expect(
      deriveSeverity({
        outcome: 'MISSING_IN_BANK',
        expectedMinor: threshold - 1n,
        observedMinor: 0n,
        diffMinor: 0n,
        approvalThresholdMinor: threshold,
        ageDays: 0,
      }).severity,
    ).toBe('medium');

    expect(
      deriveSeverity({
        outcome: 'MISSING_IN_BANK',
        expectedMinor: threshold / 10n,
        observedMinor: 0n,
        diffMinor: 0n,
        approvalThresholdMinor: threshold,
        ageDays: 0,
      }).severity,
    ).toBe('medium');

    expect(
      deriveSeverity({
        outcome: 'MISSING_IN_BANK',
        expectedMinor: threshold / 10n - 1n,
        observedMinor: 0n,
        diffMinor: 0n,
        approvalThresholdMinor: threshold,
        ageDays: 0,
      }).severity,
    ).toBe('low');
  });

  it('bumps severity by one tier when ageDays > 14 (14 vs 15) and caps at high', () => {
    expect(
      deriveSeverity({
        outcome: 'MISSING_IN_BANK',
        expectedMinor: 100n,
        observedMinor: 0n,
        diffMinor: 0n,
        approvalThresholdMinor: threshold,
        ageDays: 14,
      }).severity,
    ).toBe('low');

    expect(
      deriveSeverity({
        outcome: 'MISSING_IN_BANK',
        expectedMinor: 100n,
        observedMinor: 0n,
        diffMinor: 0n,
        approvalThresholdMinor: threshold,
        ageDays: 15,
      }).severity,
    ).toBe('medium');

    expect(
      deriveSeverity({
        outcome: 'MISSING_IN_BANK',
        expectedMinor: 500_000n,
        observedMinor: 0n,
        diffMinor: 0n,
        approvalThresholdMinor: threshold,
        ageDays: 15,
      }).severity,
    ).toBe('high');

    expect(
      deriveSeverity({
        outcome: 'MISSING_IN_BANK',
        expectedMinor: 5_000_000n,
        observedMinor: 0n,
        diffMinor: 0n,
        approvalThresholdMinor: threshold,
        ageDays: 15,
      }).severity,
    ).toBe('high');
  });
});

