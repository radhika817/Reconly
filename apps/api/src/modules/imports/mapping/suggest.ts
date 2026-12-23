import {
  DATE_FORMAT_OPTIONS,
  mappingProfileSchema,
  type DataSourceKind,
  type DateFormatOption,
  type GatewayKind,
  type ImportPreview,
  type ImportPreviewColumn,
  type MappingProfile,
} from '@reconly/shared';
import type { OrgDefaults } from '../normalize/row.js';

export type SuggestionConfidence = 'high' | 'medium' | 'low';

export interface MappingSuggestion {
  profile: MappingProfile | null;
  fieldConfidence: Record<string, SuggestionConfidence>;
  needsConfirmation: string[];
  notes: string[];
}

const SYNONYMS = {
  externalId: ['txn id', 'transaction id', 'txn_id', 'utr', 'external id'],
  reference: ['reference', 'payment ref', 'payment_ref', 'txn ref', 'ref'],
  referenceAlt: ['order ref', 'order_ref', 'order id'],
  settlementId: ['settlement id', 'settlement_id', 'settlement batch', 'batch id'],
  description: ['description', 'narration', 'notes', 'memo'],
  status: ['status', 'state'],
  kind: ['kind', 'type', 'txn type'],
  gross: ['gross amount', 'gross_amount', 'gross'],
  fee: ['fee', 'fees', 'charges'],
  tax: ['tax', 'gst'],
  net: ['net amount', 'net_amount', 'net'],
  amount: ['amount', 'amt'],
  debit: ['debit', 'dr', 'withdrawal'],
  credit: ['credit', 'cr', 'deposit'],
  currency: ['currency', 'currency code', 'currency_code', 'ccy'],
  occurredAt: ['created at', 'created_at', 'created', 'timestamp', 'date'],
  valueDate: ['value date', 'value_date', 'posting date', 'date'],
} as const;

const KIND_SYNONYMS: Record<string, GatewayKind> = {
  payment: 'payment',
  pay: 'payment',
  refund: 'refund',
  chargeback: 'chargeback',
  settlement: 'settlement',
  payout: 'settlement',
};

function findColumn(
  columns: readonly ImportPreviewColumn[],
  synonyms: readonly string[],
  used: Set<string>,
): ImportPreviewColumn | undefined {
  for (const syn of synonyms) {
    const match = columns.find((c) => !used.has(c.name) && c.normalizedName === syn);
    if (match) {
      used.add(match.name);
      return match;
    }
  }
  return undefined;
}

function mapNumberGrouping(
  col: ImportPreviewColumn,
): 'none' | 'western' | 'indian' | 'auto' {
  if (col.numberFormat === 'plain') return 'none';
  if (col.numberFormat === 'western_grouping') return 'western';
  if (col.numberFormat === 'indian_grouping') return 'indian';
  return 'auto';
}

function mapCandidateFormat(candidate: string): DateFormatOption | null {
  if (candidate === 'ISO-8601') return 'ISO8601';
  if ((DATE_FORMAT_OPTIONS as readonly string[]).includes(candidate)) {
    return candidate as DateFormatOption;
  }
  return null;
}

export function suggestMapping(
  sourceKind: DataSourceKind,
  preview: ImportPreview,
  orgDefaults: OrgDefaults,
): MappingSuggestion {
  const columns = preview.columns;
  const used = new Set<string>();
  const fieldConfidence: Record<string, SuggestionConfidence> = {};
  const needsConfirmation: string[] = [];
  const notes: string[] = [];

  const externalIdCol = findColumn(columns, SYNONYMS.externalId, used);
  const referenceCol = findColumn(columns, SYNONYMS.reference, used);
  const referenceAltCol = findColumn(columns, SYNONYMS.referenceAlt, used);
  const settlementIdCol = findColumn(columns, SYNONYMS.settlementId, used);
  const descriptionCol = findColumn(columns, SYNONYMS.description, used);
  const statusCol = findColumn(columns, SYNONYMS.status, used);
  const kindCol = sourceKind === 'gateway' ? findColumn(columns, SYNONYMS.kind, used) : undefined;
  const currencyCol = findColumn(columns, SYNONYMS.currency, used);

  if (externalIdCol) fieldConfidence.externalId = 'high';
  if (referenceCol) fieldConfidence.reference = 'high';
  if (referenceAltCol) fieldConfidence.referenceAlt = 'high';
  if (settlementIdCol) fieldConfidence.settlementId = 'high';
  if (descriptionCol) fieldConfidence.description = 'high';
  if (statusCol) fieldConfidence.status = 'high';
  if (kindCol) fieldConfidence.kind = 'high';

  // Currency
  let currency: MappingProfile['currency'] | null = null;
  if (currencyCol) {
    currency = { column: currencyCol.name };
    fieldConfidence.currency = 'high';
  } else {
    needsConfirmation.push('currency');
    notes.push(
      `No currency column detected; confirm fixed currency (org default ${orgDefaults.defaultCurrency})`,
    );
  }

  // Amounts & Direction
  let amount: MappingProfile['amount'] | null = null;
  let direction: MappingProfile['direction'] | null = null;

  const debitCol = findColumn(columns, SYNONYMS.debit, used);
  const creditCol = findColumn(columns, SYNONYMS.credit, used);
  const grossCol = findColumn(columns, SYNONYMS.gross, used);
  const feeCol = findColumn(columns, SYNONYMS.fee, used);
  const taxCol = findColumn(columns, SYNONYMS.tax, used);
  const netCol = findColumn(columns, SYNONYMS.net, used);
  const singleAmtCol = findColumn(columns, SYNONYMS.amount, used);

  if (sourceKind === 'bank' && debitCol && creditCol) {
    const unit =
      debitCol.detectedType === 'integer' && creditCol.detectedType === 'integer'
        ? 'minor_integer'
        : 'major_decimal';
    if (unit === 'minor_integer') {
      fieldConfidence.amount = 'low';
      needsConfirmation.push('amount.unit');
    } else {
      fieldConfidence.amount = 'high';
    }
    const grouping =
      creditCol.detectedType === 'decimal'
        ? mapNumberGrouping(creditCol)
        : debitCol.detectedType === 'decimal'
          ? mapNumberGrouping(debitCol)
          : 'auto';
    amount = {
      mode: 'debit_credit',
      debitColumn: debitCol.name,
      creditColumn: creditCol.name,
      unit,
      grouping,
      stripSymbols: [],
    };
    direction = { source: 'debit_credit' };
    fieldConfidence.direction = 'high';
  } else if (grossCol) {
    const unit = grossCol.detectedType === 'integer' ? 'minor_integer' : 'major_decimal';
    if (unit === 'minor_integer') {
      fieldConfidence.amount = 'low';
      needsConfirmation.push('amount.unit');
      notes.push('Integer amount columns detected; confirm whether unit is minor_integer or major_decimal');
    } else {
      fieldConfidence.amount = 'high';
    }
    amount = {
      mode: 'gross_fee_tax_net',
      grossColumn: grossCol.name,
      ...(feeCol ? { feeColumn: feeCol.name } : {}),
      ...(taxCol ? { taxColumn: taxCol.name } : {}),
      ...(netCol ? { netColumn: netCol.name } : {}),
      unit,
      grouping: mapNumberGrouping(grossCol),
      stripSymbols: [],
    };
  } else if (singleAmtCol && (feeCol || taxCol || netCol)) {
    const unit = singleAmtCol.detectedType === 'integer' ? 'minor_integer' : 'major_decimal';
    if (unit === 'minor_integer') {
      fieldConfidence.amount = 'low';
      needsConfirmation.push('amount.unit');
      notes.push('Integer amount columns detected; confirm whether unit is minor_integer or major_decimal');
    } else {
      fieldConfidence.amount = 'high';
    }
    amount = {
      mode: 'gross_fee_tax_net',
      grossColumn: singleAmtCol.name,
      ...(feeCol ? { feeColumn: feeCol.name } : {}),
      ...(taxCol ? { taxColumn: taxCol.name } : {}),
      ...(netCol ? { netColumn: netCol.name } : {}),
      unit,
      grouping: mapNumberGrouping(singleAmtCol),
      stripSymbols: [],
    };
  } else if (singleAmtCol) {
    const unit = singleAmtCol.detectedType === 'integer' ? 'minor_integer' : 'major_decimal';
    if (unit === 'minor_integer') {
      fieldConfidence.amount = 'low';
      needsConfirmation.push('amount.unit');
    } else {
      fieldConfidence.amount = 'high';
    }
    amount = {
      mode: 'single',
      column: singleAmtCol.name,
      unit,
      grouping: mapNumberGrouping(singleAmtCol),
      stripSymbols: [],
    };
  }

  // kindMap for gateway
  let kindMap: Record<string, GatewayKind> | undefined;
  if (sourceKind === 'gateway' && kindCol) {
    const distinct = new Set<string>();
    for (const row of preview.rows) {
      const val = row[kindCol.index]?.trim();
      if (val) distinct.add(val);
    }
    const built: Record<string, GatewayKind> = {};
    for (const val of distinct) {
      const mapped = KIND_SYNONYMS[val.toLowerCase()];
      if (mapped) {
        built[val] = mapped;
      }
    }
    if (Object.keys(built).length > 0) {
      kindMap = built;
      direction = { source: 'kind' };
      fieldConfidence.direction = 'high';
    } else {
      needsConfirmation.push('kindMap');
    }
  }

  // Dates
  const dates: MappingProfile['dates'] = {
    timezone: orgDefaults.timezone,
  };

  if (sourceKind === 'gateway') {
    const dtCol = findColumn(columns, SYNONYMS.occurredAt, used);
    if (dtCol) {
      const candidates = (dtCol.dateFormatCandidates ?? [])
        .map(mapCandidateFormat)
        .filter((x): x is DateFormatOption => x !== null);
      if (candidates.length === 1) {
        dates.occurredAt = { column: dtCol.name, format: candidates[0]! };
        fieldConfidence['dates.occurredAt'] = 'high';
      } else {
        fieldConfidence['dates.occurredAt'] = 'low';
        needsConfirmation.push('dates.occurredAt.format');
        if (candidates.length > 1) {
          notes.push(`Ambiguous date format candidates for "${dtCol.name}": ${candidates.join(', ')}`);
        }
      }
    } else {
      needsConfirmation.push('dates.occurredAt');
    }
  } else {
    const vdCol = findColumn(columns, SYNONYMS.valueDate, used);
    if (vdCol) {
      const candidates = (vdCol.dateFormatCandidates ?? [])
        .map(mapCandidateFormat)
        .filter((x): x is DateFormatOption => x !== null);
      if (candidates.length === 1) {
        dates.valueDate = { column: vdCol.name, format: candidates[0]! };
        fieldConfidence['dates.valueDate'] = 'high';
      } else {
        fieldConfidence['dates.valueDate'] = 'low';
        needsConfirmation.push('dates.valueDate.format');
        if (candidates.length > 1) {
          notes.push(`Ambiguous date format candidates for "${vdCol.name}": ${candidates.join(', ')}`);
        }
      }
    } else {
      needsConfirmation.push('dates.valueDate');
    }
  }

  if (!amount || !currency || !direction) {
    return {
      profile: null,
      fieldConfidence,
      needsConfirmation,
      notes,
    };
  }

  const candidate = {
    schemaVersion: 1 as const,
    sourceKind,
    fields: {
      ...(externalIdCol ? { externalId: { column: externalIdCol.name } } : {}),
      ...(referenceCol ? { reference: { column: referenceCol.name } } : {}),
      ...(referenceAltCol ? { referenceAlt: { column: referenceAltCol.name } } : {}),
      ...(settlementIdCol ? { settlementId: { column: settlementIdCol.name } } : {}),
      ...(descriptionCol ? { description: { column: descriptionCol.name } } : {}),
      ...(statusCol ? { status: { column: statusCol.name } } : {}),
      ...(kindCol ? { kind: { column: kindCol.name } } : {}),
    },
    referenceOptions: {
      trim: true,
      uppercase: true,
      stripPrefixes: [],
    },
    amount,
    currency,
    direction,
    ...(kindMap ? { kindMap } : {}),
    dates,
  };

  const parsed = mappingProfileSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      profile: null,
      fieldConfidence,
      needsConfirmation,
      notes,
    };
  }

  return {
    profile: parsed.data,
    fieldConfidence,
    needsConfirmation,
    notes,
  };
}

