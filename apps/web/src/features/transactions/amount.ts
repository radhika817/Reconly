import { currencyExponent } from '@reconly/shared';

/**
 * BigInt-safe parser converting a human decimal string (e.g. "1,000.50" or "-25")
 * into an integer minor-unit string using the ISO 4217 currency exponent (defaulting to 2).
 * Returns { ok: true, minor } or { ok: false, error }.
 */
export function parseDecimalToMinor(
  raw: string,
  currency?: string,
): { ok: true; minor: string } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Amount is required' };
  }

  let exponent = 2;
  if (currency && /^[A-Za-z]{3}$/.test(currency.trim())) {
    try {
      exponent = currencyExponent(currency.trim().toUpperCase());
    } catch {
      exponent = 2;
    }
  }

  const cleaned = trimmed.replace(/[\s,]/g, '');
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(cleaned);
  if (!match) {
    return { ok: false, error: 'Enter a valid decimal number (e.g. 1,000.50)' };
  }

  const sign = match[1] === '-' ? -1n : 1n;
  const whole = match[2]!;
  const frac = match[3] ?? '';

  if (frac.length > exponent) {
    return {
      ok: false,
      error:
        exponent === 0
          ? 'This currency does not allow decimal places'
          : `At most ${exponent} decimal ${exponent === 1 ? 'place' : 'places'} allowed`,
    };
  }

  const paddedFrac = frac.padEnd(exponent, '0');
  const combined = BigInt(`${whole}${paddedFrac}`) * sign;
  return { ok: true, minor: combined.toString() };
}

