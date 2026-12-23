import {
  DATE_FORMAT_OPTIONS,
  type DateFormatOption,
  type ImportPreview,
  type ImportPreviewColumn,
  type MappingProfile,
  type RowIssueCode,
  type ValidationReport,
} from '@reconly/shared';
import type { SelectOption } from '../../../components/ui';

export const COMMON_TIMEZONES = [
  'Asia/Kolkata',
  'UTC',
  'America/New_York',
  'Europe/London',
  'Asia/Singapore',
] as const;

export function getAllTimezones(): string[] {
  try {
    const intlAny = Intl as unknown as {
      supportedValuesOf?: (key: string) => string[];
    };
    if (typeof intlAny.supportedValuesOf === 'function') {
      return intlAny.supportedValuesOf('timeZone');
    }
  } catch {
    // Fallback to common list
  }
  return [...COMMON_TIMEZONES];
}

export const ISSUE_CODE_LABELS: Record<RowIssueCode, string> = {
  missing_required_field: 'Missing required field',
  invalid_amount: 'Invalid amount format',
  amount_precision_loss: 'Excess decimal places for currency',
  amount_not_positive: 'Amount must be greater than zero',
  amount_out_of_range: 'Amount exceeds supported range',
  invalid_currency: 'Unsupported or invalid currency code',
  invalid_date: 'Invalid date or time format',
  nonexistent_local_time: 'Local time does not exist (DST gap)',
  ambiguous_local_time: 'Ambiguous local time (DST overlap)',
  unknown_kind: 'Unmapped transaction kind',
  invalid_direction: 'Unmapped or invalid direction',
  debit_and_credit_both: 'Both debit and credit are filled',
  debit_and_credit_neither: 'Neither debit nor credit is filled',
  ragged_row: 'Row column count differs from header',
  net_mismatch: 'Mapped net differs from gross minus fee and tax',
};

type ValidationIssueCode = ValidationReport['issueCounts'][number]['code'];

export const VALIDATION_ISSUE_LABELS: Record<ValidationIssueCode, string> = {
  ...ISSUE_CODE_LABELS,
  duplicate_row: 'Byte-identical duplicate row in file',
};

export function formatMappingOrigin(
  origin: 'batch' | 'saved' | 'suggested' | null,
  version: number | null,
): string {
  switch (origin) {
    case 'batch':
      return 'Loaded from batch snapshot';
    case 'saved':
      return version ? `Saved profile v${version}` : 'Saved profile';
    case 'suggested':
      return 'Suggested from file headers';
    default:
      return 'Manual configuration';
  }
}

export function mapCandidateToProfileFormat(candidate: string): DateFormatOption | null {
  if (candidate === 'ISO-8601') return 'ISO8601';
  if ((DATE_FORMAT_OPTIONS as readonly string[]).includes(candidate)) {
    return candidate as DateFormatOption;
  }
  return null;
}

export function getFormatOptionsForColumn(
  columns: readonly ImportPreviewColumn[],
  columnName: string | undefined,
): DateFormatOption[] {
  if (!columnName) {
    return [...DATE_FORMAT_OPTIONS];
  }
  const col = columns.find((c) => c.name === columnName);
  const candidates = (col?.dateFormatCandidates ?? [])
    .map(mapCandidateToProfileFormat)
    .filter((f): f is DateFormatOption => f !== null);
  return candidates.length > 0 ? candidates : [...DATE_FORMAT_OPTIONS];
}

export function getUsedColumnMap(profile: MappingProfile): Map<string, string> {
  const used = new Map<string, string>();
  const add = (col: string | undefined, key: string) => {
    if (col) used.set(col, key);
  };
  add(profile.fields.externalId?.column, 'externalId');
  add(profile.fields.reference?.column, 'reference');
  add(profile.fields.referenceAlt?.column, 'referenceAlt');
  add(profile.fields.settlementId?.column, 'settlementId');
  add(profile.fields.description?.column, 'description');
  add(profile.fields.status?.column, 'status');
  add(profile.fields.kind?.column, 'kind');
  if (profile.amount.mode === 'single') {
    add(profile.amount.column, 'amount');
  } else if (profile.amount.mode === 'debit_credit') {
    add(profile.amount.debitColumn, 'debitColumn');
    add(profile.amount.creditColumn, 'creditColumn');
  } else {
    add(profile.amount.grossColumn, 'grossColumn');
    add(profile.amount.feeColumn, 'feeColumn');
    add(profile.amount.taxColumn, 'taxColumn');
    add(profile.amount.netColumn, 'netColumn');
  }
  if ('column' in profile.currency) add(profile.currency.column, 'currency');
  if (profile.direction.source === 'column') add(profile.direction.column, 'direction');
  if (profile.dates.occurredAt) add(profile.dates.occurredAt.column, 'occurredAt');
  if (profile.dates.valueDate) add(profile.dates.valueDate.column, 'valueDate');
  return used;
}

export function buildColumnSelectOptions(
  columns: readonly ImportPreviewColumn[],
  usedMap: Map<string, string>,
  currentKey: string,
  includeEmptyOption: boolean,
): SelectOption[] {
  const opts: SelectOption[] = includeEmptyOption
    ? [{ value: '', label: 'Not mapped' }]
    : [];
  for (const col of columns) {
    const usedBy = usedMap.get(col.name);
    const inUseElsewhere = usedBy !== undefined && usedBy !== currentKey;
    opts.push({
      value: col.name,
      label: `${col.name || '(empty)'} (${col.detectedType})${inUseElsewhere ? ' · in use' : ''}`,
    });
  }
  return opts;
}

export function getDistinctPreviewValues(
  preview: ImportPreview,
  columnName: string | undefined,
): string[] {
  if (!columnName) return [];
  const col = preview.columns.find((c) => c.name === columnName);
  if (!col) return [];
  const values = new Set<string>();
  for (const row of preview.rows) {
    const val = row[col.index]?.trim();
    if (val) values.add(val);
  }
  return Array.from(values);
}

