import { currencyExponent, MoneyFormatError } from '@reconly/shared';

export type ValidateCurrencyResult =
  | { ok: true; currency: string; exponent: number }
  | { ok: false; code: 'invalid_currency'; message: string };

const UPPER_THREE = /^[A-Z]{3}$/;

/**
 * Validates that the currency string is 3 uppercase letters and a supported
 * monetary ISO 4217 code (excluding XXX, XTS, and precious-metal/unit codes).
 */
export function validateCurrency(raw: string): ValidateCurrencyResult {
  const trimmed = raw.trim();
  if (!UPPER_THREE.test(trimmed)) {
    return {
      ok: false,
      code: 'invalid_currency',
      message: 'Currency must be a valid 3-letter uppercase ISO 4217 code',
    };
  }

  try {
    const exponent = currencyExponent(trimmed);
    return { ok: true, currency: trimmed, exponent };
  } catch (err) {
    if (err instanceof MoneyFormatError) {
      return {
        ok: false,
        code: 'invalid_currency',
        message: 'Currency code is not a supported monetary ISO 4217 currency',
      };
    }
    throw err;
  }
}

