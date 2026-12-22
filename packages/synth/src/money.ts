import type { Prng } from './prng.js';

/**
 * Formats an integer minor-unit amount (e.g. paise) into a decimal string
 * using BigInt integer division and modulo only (never floating-point).
 */
export function minorToDecimalString(minor: bigint, exponent: 2 = 2): string {
  if (exponent !== 2) {
    throw new Error(`Unsupported exponent: ${String(exponent)}`);
  }
  const sign = minor < 0n ? '-' : '';
  const abs = minor < 0n ? -minor : minor;
  const whole = abs / 100n;
  const frac = abs % 100n;
  return `${sign}${whole.toString()}.${frac.toString().padStart(2, '0')}`;
}

/**
 * Formats a non-negative integer minor-unit amount with international thousands
 * separators (e.g. "100,000.50").
 */
export function minorToInternationalDecimalString(minor: bigint): string {
  const base = minorToDecimalString(minor, 2);
  const [whole, frac] = base.split('.');
  const formattedWhole = whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${formattedWhole}.${frac}`;
}

/**
 * Formats a non-negative integer minor-unit amount with Indian thousands
 * separators (e.g. "1,00,000.50").
 */
export function minorToIndianDecimalString(minor: bigint): string {
  const base = minorToDecimalString(minor, 2);
  const [whole, frac] = base.split('.');
  if (whole!.length <= 3) {
    return `${whole}.${frac}`;
  }
  const lastThree = whole!.slice(-3);
  const rest = whole!.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${lastThree}.${frac}`;
}

/**
 * Parses a decimal string (with optional commas) into integer minor units (exponent 2).
 * Rejects floating-point artefacts or excess decimal precision.
 */
export function decimalStringToMinor(raw: string, exponent: 2 = 2): bigint {
  if (exponent !== 2) {
    throw new Error(`Unsupported exponent: ${String(exponent)}`);
  }
  const cleaned = raw.trim().replaceAll(',', '');
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(cleaned);
  if (!match) {
    throw new Error(`Invalid decimal amount: "${raw}"`);
  }
  const sign = match[1] === '-' ? -1n : 1n;
  const whole = BigInt(match[2]!);
  const fracStr = match[3] ?? '';
  if (fracStr.length > 2) {
    throw new Error(`Excess decimal precision in amount: "${raw}"`);
  }
  const frac = BigInt(fracStr.padEnd(2, '0'));
  return sign * (whole * 100n + frac);
}

/**
 * Computes round-half-up(amountMinor * bps / 10000) using integer BigInt math.
 */
export function roundHalfUpBps(amountMinor: bigint, bps: bigint): bigint {
  if (amountMinor < 0n || bps < 0n) {
    throw new Error('roundHalfUpBps requires non-negative operands');
  }
  return (amountMinor * bps + 5000n) / 10000n;
}

/**
 * Picks a realistic skewed INR payment amount in minor units (mostly ₹50.00 to ₹50,000.00)
 * using integer PRNG draws only.
 */
export function pickSkewedAmountMinor(rng: Prng): bigint {
  const bucket = rng.nextInt(1, 100);
  let rupees: number;
  if (bucket <= 60) {
    rupees = rng.nextInt(50, 2000);
  } else if (bucket <= 90) {
    rupees = rng.nextInt(2001, 15000);
  } else {
    rupees = rng.nextInt(15001, 50000);
  }
  const paise = rng.nextInt(0, 1) === 0 ? 0 : 50;
  return BigInt(rupees) * 100n + BigInt(paise);
}

/**
 * Computes realistic gateway fee (~2%) and GST (18% of fee) using integer basis points.
 */
export function computeFeeAndTax(grossMinor: bigint, feeBps: bigint): {
  feeMinor: bigint;
  taxMinor: bigint;
  netMinor: bigint;
} {
  const feeMinor = roundHalfUpBps(grossMinor, feeBps);
  const taxMinor = roundHalfUpBps(feeMinor, 1800n);
  const netMinor = grossMinor - feeMinor - taxMinor;
  return { feeMinor, taxMinor, netMinor };
}

