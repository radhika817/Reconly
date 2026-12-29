import { describe, expect, it } from 'vitest';
import { maskAccountLike, sanitizeToolData, stripControlChars } from './sanitize.js';

describe('AI tool sanitization and masking', () => {
  it('strips control characters including NUL, ESC, and RTL override', () => {
    const dirty = 'PAY\u0000-001\u001B[31m\u202Eabc\u2066xyz\n\t';
    expect(stripControlChars(dirty)).toBe('PAY-001[31mabcxyz');
  });

  it('caps strings at 300 characters and sets truncated flag', () => {
    const longDesc = 'A'.repeat(1000);
    const shortRef = 'PAY-123';
    const result = sanitizeToolData({
      description: longDesc,
      reference: shortRef,
      nested: [{ note: 'B'.repeat(301) }],
    });

    expect(result.truncated).toBe(true);
    expect(result.data.description).toHaveLength(300);
    expect(result.data.reference).toBe('PAY-123');
    expect(result.data.nested[0]!.note).toHaveLength(300);

    const exact = sanitizeToolData({ text: 'C'.repeat(300) });
    expect(exact.truncated).toBe(false);
    expect(exact.data.text).toHaveLength(300);
  });

  it('masks account-like values while preserving last 4 characters', () => {
    expect(maskAccountLike('123456789012')).toBe('********9012');
    expect(maskAccountLike('ACCT-9876-5432')).toBe('****-****-5432');
    expect(maskAccountLike('1234')).toBe('****');
    expect(maskAccountLike('12')).toBe('****');
  });
});

