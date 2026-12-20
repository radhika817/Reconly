import { formatMinorUnits } from '@reconly/shared';
import { clsx } from 'clsx';

export interface MoneyProps {
  amountMinor: string;
  currency: string;
  locale?: string;
  /** When true, highlights negative values with danger text and uses typographic minus sign */
  highlightNegative?: boolean;
  className?: string;
}

export function Money({
  amountMinor,
  currency,
  locale = 'en-IN',
  highlightNegative = true,
  className,
}: MoneyProps) {
  const isNegative = amountMinor.startsWith('-');
  const formatted = formatMinorUnits(amountMinor, currency, locale);
  const display = isNegative ? formatted.replace('-', '−') : formatted;

  return (
    <span
      className={clsx(
        'tabular-nums whitespace-nowrap',
        isNegative && highlightNegative ? 'text-danger' : 'text-text-primary',
        className,
      )}
    >
      {display}
    </span>
  );
}

