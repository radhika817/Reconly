import { describe, expect, it } from 'vitest';
import {
  currencyExponent,
  formatMinorUnits,
  formatMinorUnitsPlain,
  MoneyFormatError,
} from './money.js';

describe('currencyExponent', () => {
  it('returns standard exponents for INR, JPY, and KWD', () => {
    expect(currencyExponent('INR')).toBe(2);
    expect(currencyExponent('inr')).toBe(2);
    expect(currencyExponent('JPY')).toBe(0);
    expect(currencyExponent('KWD')).toBe(3);
  });

  it('throws MoneyFormatError for invalid or non-monetary currency codes', () => {
    expect(() => currencyExponent('XXY')).toThrow(MoneyFormatError);
    expect(() => currencyExponent('XXX')).toThrow(MoneyFormatError);
    expect(() => currencyExponent('XAU')).toThrow(MoneyFormatError);
    expect(() => currencyExponent('IN')).toThrow(MoneyFormatError);
    expect(() => currencyExponent('123')).toThrow(MoneyFormatError);
  });
});

describe('formatMinorUnits', () => {
  it('formats standard INR amounts in en-IN', () => {
    expect(formatMinorUnits('100050', 'INR', 'en-IN')).toBe('₹1,000.50');
    expect(formatMinorUnits('10000000', 'INR', 'en-IN')).toBe('₹1,00,000.00');
  });

  it('formats zero', () => {
    expect(formatMinorUnits('0', 'INR', 'en-IN')).toBe('₹0.00');
    expect(formatMinorUnits('0', 'USD', 'en-US')).toBe('$0.00');
  });

  it('formats negative amounts', () => {
    expect(formatMinorUnits('-2500', 'INR', 'en-IN')).toBe('-₹25.00');
    expect(formatMinorUnits('-1050', 'USD', 'en-US')).toBe('-$10.50');
  });

  it('handles values above Number.MAX_SAFE_INTEGER (2^53) without precision loss', () => {
    // 9007199254740993 is 2^53 + 1; minor units = 900719925474099305 -> 9,007,199,254,740,993.05
    expect(formatMinorUnits('900719925474099305', 'USD', 'en-US')).toBe('$9,007,199,254,740,993.05');
  });

  it('handles 0-exponent currencies (JPY)', () => {
    expect(formatMinorUnits('1500', 'JPY', 'en-US')).toBe('¥1,500');
    expect(formatMinorUnits('-500', 'JPY', 'en-US')).toBe('-¥500');
  });

  it('handles 3-exponent currencies (KWD)', () => {
    expect(formatMinorUnits('1234567', 'KWD', 'en-US')).toBe('KWD\u00a01,234.567');
    expect(formatMinorUnits('5', 'KWD', 'en-US')).toBe('KWD\u00a00.005');
  });

  it('throws MoneyFormatError for invalid inputs', () => {
    expect(() => formatMinorUnits('12.34', 'INR')).toThrow(MoneyFormatError);
    expect(() => formatMinorUnits('', 'INR')).toThrow(MoneyFormatError);
    expect(() => formatMinorUnits('abc', 'INR')).toThrow(MoneyFormatError);
    expect(() => formatMinorUnits('100', 'IN')).toThrow(MoneyFormatError);
    expect(() => formatMinorUnits('100', '123')).toThrow(MoneyFormatError);
  });

  it('formatMinorUnitsPlain formats exponent 0, 2, 3, negatives, and values above 2^53 without grouping', () => {
    expect(formatMinorUnitsPlain('0', 'INR')).toBe('0.00');
    expect(formatMinorUnitsPlain('100050', 'INR')).toBe('1000.50');
    expect(formatMinorUnitsPlain('-2500', 'INR')).toBe('-25.00');
    expect(formatMinorUnitsPlain('1500', 'JPY')).toBe('1500');
    expect(formatMinorUnitsPlain('-42', 'JPY')).toBe('-42');
    expect(formatMinorUnitsPlain('1005', 'KWD')).toBe('1.005');
    expect(formatMinorUnitsPlain('-5', 'KWD')).toBe('-0.005');
    expect(formatMinorUnitsPlain('900719925474099399', 'INR')).toBe('9007199254740993.99');
  });
});

