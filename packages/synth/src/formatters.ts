import { formatCsvRow } from './csv.js';
import {
  addDays,
  formatBankValueDate,
  formatGatewayACreatedAt,
  formatGatewayBCreated,
  type UtcDay,
} from './dates.js';
import {
  minorToDecimalString,
  minorToIndianDecimalString,
  minorToInternationalDecimalString,
} from './money.js';
import type { CanonicalBankRow, CanonicalGatewayRow, GatewayFormat } from './types.js';

export const GATEWAY_A_HEADERS = [
  'txn_id',
  'kind',
  'status',
  'reference',
  'order_ref',
  'settlement_id',
  'currency',
  'gross_amount',
  'fee',
  'tax',
  'net_amount',
  'created_at',
  'description',
] as const;

export const GATEWAY_B_HEADERS = [
  'Transaction Id',
  'Type',
  'Payment Ref',
  'Settlement Batch',
  'Amount',
  'Fee',
  'GST',
  'Net',
  'Currency Code',
  'Created',
  'Notes',
] as const;

export const BANK_HEADERS = [
  'value_date',
  'utr',
  'reference',
  'narration',
  'debit',
  'credit',
] as const;

export function getGatewayHeaders(format: GatewayFormat): readonly string[] {
  return format === 'a' ? GATEWAY_A_HEADERS : GATEWAY_B_HEADERS;
}

function formatAmountForGateway(
  minorStr: string,
  format: GatewayFormat,
  rawOverride?: string,
): string {
  if (rawOverride !== undefined) {
    return rawOverride;
  }
  if (format === 'b') {
    return minorStr;
  }
  return minorToDecimalString(BigInt(minorStr), 2);
}

export function formatGatewayCsvRow(
  row: CanonicalGatewayRow,
  format: GatewayFormat,
  baseEpochDay: number,
  baseDay: UtcDay,
): string {
  const day = addDays(baseDay, row.createdAtEpochDay - baseEpochDay);
  const createdStr =
    row.rawDateOverride !== undefined
      ? row.rawDateOverride
      : format === 'a'
        ? formatGatewayACreatedAt(day, row.createdAtMinuteOfDay)
        : formatGatewayBCreated(day, row.createdAtMinuteOfDay);

  const gross = formatAmountForGateway(row.grossMinor, format, row.rawAmountOverride);
  const fee = formatAmountForGateway(row.feeMinor, format);
  const tax = formatAmountForGateway(row.taxMinor, format);
  const net = formatAmountForGateway(row.netMinor, format, row.rawAmountOverride);

  if (format === 'a') {
    return formatCsvRow([
      row.txnId,
      row.kind,
      row.status,
      row.reference,
      row.orderRef,
      row.settlementId,
      row.currency,
      gross,
      fee,
      tax,
      net,
      createdStr,
      row.description,
    ]);
  }

  return formatCsvRow([
    row.txnId,
    row.kind,
    row.reference,
    row.settlementId,
    gross,
    fee,
    tax,
    net,
    row.currency,
    createdStr,
    row.description,
  ]);
}

function formatBankAmount(minor: bigint, style: CanonicalBankRow['numberStyle']): string {
  if (style === 'indian') {
    return minorToIndianDecimalString(minor);
  }
  if (style === 'international') {
    return minorToInternationalDecimalString(minor);
  }
  return minorToDecimalString(minor, 2);
}

export function formatBankCsvRow(
  row: CanonicalBankRow,
  baseEpochDay: number,
  baseDay: UtcDay,
): string {
  const day = addDays(baseDay, row.valueDateEpochDay - baseEpochDay);
  const amountStr = formatBankAmount(row.amountMinor, row.numberStyle);
  const debit = row.direction === 'debit' ? amountStr : '';
  const credit = row.direction === 'credit' ? amountStr : '';

  return formatCsvRow([
    formatBankValueDate(day),
    row.utr,
    row.reference,
    row.narration,
    debit,
    credit,
  ]);
}

