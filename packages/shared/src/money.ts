export class MoneyFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoneyFormatError';
  }
}

const INTEGER_PATTERN = /^-?\d+$/;
const CURRENCY_PATTERN = /^[A-Za-z]{3}$/;

/**
 * ISO 4217 non-monetary, testing, and precious-metal codes excluded from
 * operational currency validation.
 */
export const EXCLUDED_NON_MONETARY_CURRENCIES = new Set([
  'XXX',
  'XTS',
  'XAU',
  'XAG',
  'XPT',
  'XPD',
  'XBA',
  'XBB',
  'XBC',
  'XBD',
  'XSU',
  'XUA',
  'XDR',
]);

let supportedCurrencySet: Set<string> | null = null;
function getSupportedCurrencies(): Set<string> {
  if (!supportedCurrencySet) {
    supportedCurrencySet = new Set(Intl.supportedValuesOf('currency'));
  }
  return supportedCurrencySet;
}

/**
 * Returns the ISO 4217 decimal exponent (e.g. INR -> 2, JPY -> 0, KWD -> 3)
 * derived via Intl.NumberFormat resolvedOptions. Throws MoneyFormatError for
 * unknown or non-monetary currency codes.
 */
export function currencyExponent(code: string): number {
  if (typeof code !== 'string' || !CURRENCY_PATTERN.test(code)) {
    throw new MoneyFormatError(
      `Invalid currency code "${String(code)}": expected a 3-letter ISO 4217 code`,
    );
  }
  const normalized = code.toUpperCase();
  if (
    EXCLUDED_NON_MONETARY_CURRENCIES.has(normalized) ||
    !getSupportedCurrencies().has(normalized)
  ) {
    throw new MoneyFormatError(`Unsupported currency code "${normalized}"`);
  }
  const formatter = new Intl.NumberFormat('en', {
    style: 'currency',
    currency: normalized,
  });
  return formatter.resolvedOptions().maximumFractionDigits ?? 2;
}

/**
 * Formats an integer minor-unit string (e.g. "100050" paise) into a localized
 * currency string using BigInt arithmetic so precision is never lost.
 */
export function formatMinorUnits(
  amountMinor: string,
  currency: string,
  locale = 'en-IN',
): string {
  if (typeof amountMinor !== 'string' || !INTEGER_PATTERN.test(amountMinor)) {
    throw new MoneyFormatError(
      `Invalid minor-unit amount "${String(amountMinor)}": expected an integer string`,
    );
  }
  if (typeof currency !== 'string' || !CURRENCY_PATTERN.test(currency)) {
    throw new MoneyFormatError(
      `Invalid currency code "${String(currency)}": expected a 3-letter ISO 4217 code`,
    );
  }

  const normalizedCurrency = currency.toUpperCase();
  const currencyFormatter = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: normalizedCurrency,
  });

  const exponent = currencyFormatter.resolvedOptions().maximumFractionDigits ?? 2;
  const value = BigInt(amountMinor);
  const isNegative = value < 0n;
  const absValue = isNegative ? -value : value;

  const divisor = 10n ** BigInt(exponent);
  const wholePart = absValue / divisor;
  const fractionPart = absValue % divisor;

  const wholeFormatted = new Intl.NumberFormat(locale, {
    useGrouping: true,
    maximumFractionDigits: 0,
  }).format(wholePart);

  const decimalSeparator =
    currencyFormatter.formatToParts(1.1).find((part) => part.type === 'decimal')?.value ?? '.';

  const numericString =
    exponent > 0
      ? `${wholeFormatted}${decimalSeparator}${fractionPart.toString().padStart(exponent, '0')}`
      : wholeFormatted;

  // Use Intl.NumberFormat parts on a unit value to preserve locale currency symbol placement & spacing.
  const templateParts = currencyFormatter.formatToParts(isNegative ? -1 : 1);
  return templateParts
    .map((part) => {
      if (part.type === 'integer') {
        return numericString;
      }
      if (part.type === 'decimal' || part.type === 'fraction' || part.type === 'group') {
        return '';
      }
      return part.value;
    })
    .join('');
}

/**
 * Formats an integer minor-unit string into a plain decimal string (no grouping
 * separators, "." decimal point, "-" prefix when negative) using BigInt arithmetic
 * and the ISO 4217 currency exponent. Safe for values above 2^53.
 */
export function formatMinorUnitsPlain(amountMinor: string, currency: string): string {
  if (typeof amountMinor !== 'string' || !INTEGER_PATTERN.test(amountMinor)) {
    throw new MoneyFormatError(
      `Invalid minor-unit amount "${String(amountMinor)}": expected an integer string`,
    );
  }
  const exponent = currencyExponent(currency);
  const value = BigInt(amountMinor);
  const isNegative = value < 0n;
  const absValue = isNegative ? -value : value;

  if (exponent === 0) {
    return `${isNegative ? '-' : ''}${absValue.toString()}`;
  }

  const divisor = 10n ** BigInt(exponent);
  const wholePart = absValue / divisor;
  const fractionPart = absValue % divisor;
  return `${isNegative ? '-' : ''}${wholePart.toString()}.${fractionPart
    .toString()
    .padStart(exponent, '0')}`;
}

