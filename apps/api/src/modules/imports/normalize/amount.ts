import type { AmountGrouping, AmountUnit, RowIssueCode } from '@reconly/shared';

export const MAX_SAFE_MINOR_BIGINT = 9_007_199_254_740_991n;

export type ParseAmountResult =
  | { ok: true; empty: true }
  | { ok: true; empty: false; minor: bigint }
  | { ok: false; code: RowIssueCode; message: string };

const NONE_GROUPING_INT = /^\d+$/;
const WESTERN_GROUPING_INT = /^\d{1,3}(,\d{3})+$/;
const INDIAN_GROUPING_INT = /^\d{1,2}(,\d{2})*,\d{3}$/;
const DIGITS_ONLY = /^\d+$/;

function isValidIntGrouping(intPart: string, grouping: AmountGrouping): boolean {
  if (NONE_GROUPING_INT.test(intPart)) {
    return grouping === 'none' || grouping === 'western' || grouping === 'indian' || grouping === 'auto';
  }
  if (grouping === 'none') {
    return false;
  }
  if (grouping === 'western') {
    return WESTERN_GROUPING_INT.test(intPart);
  }
  if (grouping === 'indian') {
    return INDIAN_GROUPING_INT.test(intPart);
  }
  return WESTERN_GROUPING_INT.test(intPart) || INDIAN_GROUPING_INT.test(intPart);
}

/**
 * Parses a raw amount cell into BigInt minor units using string and BigInt math only.
 */
export function parseAmount(
  rawText: string | undefined | null,
  options: {
    unit: AmountUnit;
    grouping: AmountGrouping;
    stripSymbols: readonly string[];
    exponent: number;
  },
): ParseAmountResult {
  if (rawText === undefined || rawText === null) {
    return { ok: true, empty: true };
  }

  let s = rawText.trim();
  for (const sym of options.stripSymbols) {
    if (sym.length > 0) {
      s = s.split(sym).join('');
    }
  }
  s = s.trim();

  if (s.length === 0) {
    return { ok: true, empty: true };
  }

  // Reject scientific notation, accounting parentheses, internal spaces, or leading/trailing dots
  if (/[eE()\s]/.test(s) || s.startsWith('+') || s.endsWith('.')) {
    return {
      ok: false,
      code: 'invalid_amount',
      message: 'Amount is not in a valid numeric format',
    };
  }

  const isNegative = s.startsWith('-');
  const unsigned = isNegative ? s.slice(1) : s;
  if (unsigned.length === 0 || unsigned.startsWith('.')) {
    return {
      ok: false,
      code: 'invalid_amount',
      message: 'Amount is not in a valid numeric format',
    };
  }

  const dotParts = unsigned.split('.');
  if (dotParts.length > 2) {
    return {
      ok: false,
      code: 'invalid_amount',
      message: 'Amount contains multiple decimal separators',
    };
  }

  const intPart = dotParts[0]!;
  const fracPart = dotParts[1];

  if (!isValidIntGrouping(intPart, options.grouping)) {
    return {
      ok: false,
      code: 'invalid_amount',
      message: 'Amount integer grouping is invalid',
    };
  }

  const cleanInt = intPart.replace(/,/g, '');
  let absMinor: bigint;

  if (options.unit === 'minor_integer') {
    if (fracPart !== undefined) {
      return {
        ok: false,
        code: 'invalid_amount',
        message: 'Minor-integer amount cannot contain a decimal point',
      };
    }
    absMinor = BigInt(cleanInt);
  } else {
    let scaledFrac = '';
    if (fracPart !== undefined) {
      if (!DIGITS_ONLY.test(fracPart)) {
        return {
          ok: false,
          code: 'invalid_amount',
          message: 'Amount fractional part contains invalid characters',
        };
      }
      if (fracPart.length > options.exponent) {
        const extra = fracPart.slice(options.exponent);
        if (!/^0+$/.test(extra)) {
          return {
            ok: false,
            code: 'amount_precision_loss',
            message: 'Amount has more decimal places than currency supports',
          };
        }
      }
      scaledFrac = fracPart.slice(0, options.exponent).padEnd(options.exponent, '0');
    } else {
      scaledFrac = '0'.repeat(options.exponent);
    }
    absMinor = BigInt(cleanInt + scaledFrac);
  }

  const minor = isNegative && absMinor !== 0n ? -absMinor : absMinor;

  if (minor > MAX_SAFE_MINOR_BIGINT || minor < -MAX_SAFE_MINOR_BIGINT) {
    return {
      ok: false,
      code: 'amount_out_of_range',
      message: 'Amount exceeds supported 53-bit minor-unit range',
    };
  }

  return { ok: true, empty: false, minor };
}

