import {
  currencyExponent,
  normalizedRowSchema,
  type CanonicalRowKind,
  type MappingProfile,
  type NormalizedRow,
  type RowIssue,
} from '@reconly/shared';
import { parseAmount } from './amount.js';
import { validateCurrency } from './currency.js';
import { parseDateTime } from './date.js';
import { normalizeReference } from './reference.js';

export interface OrgDefaults {
  defaultCurrency: string;
  timezone: string;
}

export interface NormalizeRowResult {
  normalized: NormalizedRow | null;
  issues: RowIssue[];
}

function buildHeaderLookup(headerNames: readonly string[]): Map<string, number> {
  const map = new Map<string, number>();
  headerNames.forEach((name, idx) => {
    if (!map.has(name)) {
      map.set(name, idx);
    }
  });
  return map;
}

function getCell(
  lookup: Map<string, number>,
  rawRecord: readonly string[],
  column: string | undefined,
): string | undefined {
  if (!column) return undefined;
  const idx = lookup.get(column);
  if (idx === undefined) return undefined;
  return rawRecord[idx];
}

export function normalizeRow(
  profile: MappingProfile,
  headerNames: readonly string[],
  rawRecord: readonly string[],
  recordNumber: number,
  _orgDefaults: OrgDefaults,
): NormalizeRowResult {
  const issues: RowIssue[] = [];
  const flags: string[] = [];
  const lookup = buildHeaderLookup(headerNames);

  if (rawRecord.length !== headerNames.length) {
    issues.push({
      code: 'ragged_row',
      severity: 'warning',
      message: 'Row field count differs from header column count',
    });
  }

  // 1. Currency
  let resolvedCurrency = 'INR';
  let exponent = 2;
  let currencyValid = false;

  if ('fixed' in profile.currency) {
    resolvedCurrency = profile.currency.fixed;
    exponent = currencyExponent(resolvedCurrency);
    currencyValid = true;
  } else {
    const rawCurr = getCell(lookup, rawRecord, profile.currency.column)?.trim() ?? '';
    if (rawCurr.length === 0) {
      issues.push({
        code: 'missing_required_field',
        severity: 'error',
        field: 'currency',
        message: 'Currency value is required',
      });
    } else {
      const currRes = validateCurrency(rawCurr);
      if (!currRes.ok) {
        issues.push({
          code: currRes.code,
          severity: 'error',
          field: 'currency',
          message: currRes.message,
        });
      } else {
        resolvedCurrency = currRes.currency;
        exponent = currRes.exponent;
        currencyValid = true;
      }
    }
  }

  // 2. Dates
  let occurredAt: string | null = null;
  let occurredAtPrecision: 'datetime' | 'date' = 'datetime';
  let valueDate = '';

  const primaryDateSpec =
    profile.sourceKind === 'gateway' ? profile.dates.occurredAt : profile.dates.valueDate;
  const primaryDateField = profile.sourceKind === 'gateway' ? 'occurredAt' : 'valueDate';

  if (primaryDateSpec) {
    const rawDate = getCell(lookup, rawRecord, primaryDateSpec.column)?.trim() ?? '';
    if (rawDate.length === 0) {
      issues.push({
        code: 'missing_required_field',
        severity: 'error',
        field: primaryDateField,
        message: `Required ${primaryDateField} value is missing`,
      });
    } else {
      const dtRes = parseDateTime(rawDate, primaryDateSpec.format, profile.dates.timezone);
      if (!dtRes.ok) {
        issues.push({
          code: dtRes.code,
          severity: 'error',
          field: primaryDateField,
          message: dtRes.message,
        });
      } else {
        occurredAt = dtRes.occurredAt;
        occurredAtPrecision = dtRes.occurredAtPrecision;
        valueDate = dtRes.valueDate;
        for (const w of dtRes.warnings) {
          issues.push({ ...w, field: primaryDateField });
        }
      }
    }
  }

  // Optional secondary valueDate on gateway if explicitly mapped
  if (profile.sourceKind === 'gateway' && profile.dates.valueDate) {
    const rawVd = getCell(lookup, rawRecord, profile.dates.valueDate.column)?.trim() ?? '';
    if (rawVd.length > 0) {
      const vdRes = parseDateTime(rawVd, profile.dates.valueDate.format, profile.dates.timezone);
      if (!vdRes.ok) {
        issues.push({
          code: vdRes.code,
          severity: 'error',
          field: 'valueDate',
          message: vdRes.message,
        });
      } else {
        valueDate = vdRes.valueDate;
      }
    }
  }

  // 3. Kind (for gateway)
  let gatewayKind: 'payment' | 'refund' | 'chargeback' | 'settlement' | null = null;
  if (profile.sourceKind === 'gateway') {
    const rawKind = getCell(lookup, rawRecord, profile.fields.kind?.column)?.trim() ?? '';
    if (rawKind.length === 0) {
      issues.push({
        code: 'missing_required_field',
        severity: 'error',
        field: 'kind',
        message: 'Transaction kind is required',
      });
    } else if (profile.kindMap) {
      const lowerKey = rawKind.toLowerCase();
      const matchedEntry = Object.entries(profile.kindMap).find(
        ([k]) => k.trim().toLowerCase() === lowerKey,
      );
      if (!matchedEntry) {
        issues.push({
          code: 'unknown_kind',
          severity: 'error',
          field: 'kind',
          message: 'Transaction kind is not present in kindMap',
        });
      } else {
        gatewayKind = matchedEntry[1];
      }
    }
  }

  // 4. Amounts and direction (only use currency exponent if currency was valid, else 2 for syntax checks)
  const effectiveExponent = currencyValid ? exponent : 2;
  let amountMinor: bigint | null = null;
  let grossMinor: bigint | null = null;
  let feeMinor: bigint | null = null;
  let taxMinor: bigint | null = null;
  let netMinor: bigint | null = null;
  let signNegative = false;
  let dcDirection: 'credit' | 'debit' | null = null;

  if (profile.amount.mode === 'single') {
    const rawAmt = getCell(lookup, rawRecord, profile.amount.column);
    const amtRes = parseAmount(rawAmt, {
      unit: profile.amount.unit,
      grouping: profile.amount.grouping,
      stripSymbols: profile.amount.stripSymbols,
      exponent: effectiveExponent,
    });
    if (!amtRes.ok) {
      issues.push({ code: amtRes.code, severity: 'error', field: 'amount', message: amtRes.message });
    } else if (amtRes.empty) {
      issues.push({
        code: 'missing_required_field',
        severity: 'error',
        field: 'amount',
        message: 'Amount is required',
      });
    } else if (amtRes.minor === 0n) {
      issues.push({
        code: 'amount_not_positive',
        severity: 'error',
        field: 'amount',
        message: 'Amount must be greater than zero',
      });
    } else if (amtRes.minor < 0n) {
      if (profile.direction.source === 'sign') {
        signNegative = true;
        amountMinor = -amtRes.minor;
      } else {
        issues.push({
          code: 'amount_not_positive',
          severity: 'error',
          field: 'amount',
          message: 'Amount must be positive',
        });
      }
    } else {
      amountMinor = amtRes.minor;
    }
  } else if (profile.amount.mode === 'debit_credit') {
    const debitRes = parseAmount(getCell(lookup, rawRecord, profile.amount.debitColumn), {
      unit: profile.amount.unit,
      grouping: profile.amount.grouping,
      stripSymbols: profile.amount.stripSymbols,
      exponent: effectiveExponent,
    });
    const creditRes = parseAmount(getCell(lookup, rawRecord, profile.amount.creditColumn), {
      unit: profile.amount.unit,
      grouping: profile.amount.grouping,
      stripSymbols: profile.amount.stripSymbols,
      exponent: effectiveExponent,
    });

    if (!debitRes.ok) {
      issues.push({ code: debitRes.code, severity: 'error', field: 'debit', message: debitRes.message });
    }
    if (!creditRes.ok) {
      issues.push({ code: creditRes.code, severity: 'error', field: 'credit', message: creditRes.message });
    }

    if (debitRes.ok && creditRes.ok) {
      if (!debitRes.empty && !creditRes.empty) {
        issues.push({
          code: 'debit_and_credit_both',
          severity: 'error',
          field: 'amount',
          message: 'Both debit and credit columns are populated',
        });
      } else if (debitRes.empty && creditRes.empty) {
        issues.push({
          code: 'debit_and_credit_neither',
          severity: 'error',
          field: 'amount',
          message: 'Neither debit nor credit column is populated',
        });
      } else if (!debitRes.empty) {
        if (debitRes.minor <= 0n) {
          issues.push({
            code: 'amount_not_positive',
            severity: 'error',
            field: 'debit',
            message: 'Debit amount must be greater than zero',
          });
        } else {
          amountMinor = debitRes.minor;
          dcDirection = 'debit';
        }
      } else if (!creditRes.empty) {
        if (creditRes.minor <= 0n) {
          issues.push({
            code: 'amount_not_positive',
            severity: 'error',
            field: 'credit',
            message: 'Credit amount must be greater than zero',
          });
        } else {
          amountMinor = creditRes.minor;
          dcDirection = 'credit';
        }
      }
    }
  } else {
    // gross_fee_tax_net
    const grossRes = parseAmount(getCell(lookup, rawRecord, profile.amount.grossColumn), {
      unit: profile.amount.unit,
      grouping: profile.amount.grouping,
      stripSymbols: profile.amount.stripSymbols,
      exponent: effectiveExponent,
    });
    if (!grossRes.ok) {
      issues.push({ code: grossRes.code, severity: 'error', field: 'gross', message: grossRes.message });
    } else if (grossRes.empty) {
      issues.push({
        code: 'missing_required_field',
        severity: 'error',
        field: 'gross',
        message: 'Gross amount is required',
      });
    } else if (grossRes.minor <= 0n) {
      issues.push({
        code: 'amount_not_positive',
        severity: 'error',
        field: 'gross',
        message: 'Gross amount must be greater than zero',
      });
    } else {
      grossMinor = grossRes.minor;
      amountMinor = grossRes.minor;
    }

    if (profile.amount.feeColumn) {
      const feeRes = parseAmount(getCell(lookup, rawRecord, profile.amount.feeColumn), {
        unit: profile.amount.unit,
        grouping: profile.amount.grouping,
        stripSymbols: profile.amount.stripSymbols,
        exponent: effectiveExponent,
      });
      if (!feeRes.ok) {
        issues.push({ code: feeRes.code, severity: 'error', field: 'fee', message: feeRes.message });
      } else if (feeRes.empty) {
        feeMinor = 0n;
      } else if (feeRes.minor < 0n) {
        issues.push({
          code: 'amount_not_positive',
          severity: 'error',
          field: 'fee',
          message: 'Fee amount cannot be negative',
        });
      } else {
        feeMinor = feeRes.minor;
      }
    } else {
      feeMinor = 0n;
    }

    if (profile.amount.taxColumn) {
      const taxRes = parseAmount(getCell(lookup, rawRecord, profile.amount.taxColumn), {
        unit: profile.amount.unit,
        grouping: profile.amount.grouping,
        stripSymbols: profile.amount.stripSymbols,
        exponent: effectiveExponent,
      });
      if (!taxRes.ok) {
        issues.push({ code: taxRes.code, severity: 'error', field: 'tax', message: taxRes.message });
      } else if (taxRes.empty) {
        taxMinor = 0n;
      } else if (taxRes.minor < 0n) {
        issues.push({
          code: 'amount_not_positive',
          severity: 'error',
          field: 'tax',
          message: 'Tax amount cannot be negative',
        });
      } else {
        taxMinor = taxRes.minor;
      }
    } else {
      taxMinor = 0n;
    }

    if (profile.amount.netColumn) {
      const netRes = parseAmount(getCell(lookup, rawRecord, profile.amount.netColumn), {
        unit: profile.amount.unit,
        grouping: profile.amount.grouping,
        stripSymbols: profile.amount.stripSymbols,
        exponent: effectiveExponent,
      });
      if (!netRes.ok) {
        issues.push({ code: netRes.code, severity: 'error', field: 'net', message: netRes.message });
      } else if (!netRes.empty) {
        if (netRes.minor < 0n) {
          issues.push({
            code: 'amount_not_positive',
            severity: 'error',
            field: 'net',
            message: 'Net amount cannot be negative',
          });
        } else {
          netMinor = netRes.minor;
        }
      }
    }

    if (grossMinor !== null && feeMinor !== null && taxMinor !== null) {
      const computedNet = grossMinor - feeMinor - taxMinor;
      if (netMinor === null) {
        netMinor = computedNet;
      } else if (netMinor !== computedNet) {
        flags.push('net_mismatch');
        issues.push({
          code: 'net_mismatch',
          severity: 'warning',
          field: 'net',
          message: 'Mapped net amount differs from gross minus fee minus tax',
        });
      }
    }
  }

  // 5. Resolve direction
  let direction: 'credit' | 'debit' | null = null;
  if (profile.direction.source === 'debit_credit') {
    direction = dcDirection;
  } else if (profile.direction.source === 'sign') {
    direction = signNegative ? 'debit' : 'credit';
  } else if (profile.direction.source === 'fixed') {
    direction = profile.direction.value;
  } else if (profile.direction.source === 'kind') {
    if (gatewayKind) {
      direction =
        gatewayKind === 'payment' || gatewayKind === 'settlement' ? 'credit' : 'debit';
    }
  } else if (profile.direction.source === 'column') {
    const rawDir = getCell(lookup, rawRecord, profile.direction.column)?.trim() ?? '';
    if (rawDir.length === 0) {
      issues.push({
        code: 'invalid_direction',
        severity: 'error',
        field: 'direction',
        message: 'Direction column value is missing',
      });
    } else {
      const lower = rawDir.toLowerCase();
      const found = Object.entries(profile.direction.map).find(
        ([k]) => k.trim().toLowerCase() === lower,
      );
      if (!found) {
        issues.push({
          code: 'invalid_direction',
          severity: 'error',
          field: 'direction',
          message: 'Direction value is not in direction map',
        });
      } else {
        direction = found[1];
      }
    }
  }

  // 6. Identifiers, references, description, status
  const externalIdRaw = getCell(lookup, rawRecord, profile.fields.externalId?.column)?.trim() ?? '';
  const externalId = externalIdRaw.length > 0 ? externalIdRaw : null;

  if (profile.sourceKind === 'gateway' && !externalId) {
    issues.push({
      code: 'missing_required_field',
      severity: 'error',
      field: 'externalId',
      message: 'External ID is required for gateway rows',
    });
  }

  const reference = normalizeReference(
    getCell(lookup, rawRecord, profile.fields.reference?.column),
    profile.referenceOptions,
  );
  const referenceAlt = normalizeReference(
    getCell(lookup, rawRecord, profile.fields.referenceAlt?.column),
    profile.referenceOptions,
  );
  const settlementId = normalizeReference(
    getCell(lookup, rawRecord, profile.fields.settlementId?.column),
    profile.referenceOptions,
  );

  if (profile.sourceKind === 'gateway' && gatewayKind) {
    if (
      (gatewayKind === 'payment' ||
        gatewayKind === 'refund' ||
        gatewayKind === 'chargeback') &&
      !reference
    ) {
      issues.push({
        code: 'missing_required_field',
        severity: 'error',
        field: 'reference',
        message: `Reference is required for ${gatewayKind} rows`,
      });
    }
    if (gatewayKind === 'settlement' && !settlementId) {
      issues.push({
        code: 'missing_required_field',
        severity: 'error',
        field: 'settlementId',
        message: 'Settlement ID is required for settlement rows',
      });
    }
  }

  const descRaw = getCell(lookup, rawRecord, profile.fields.description?.column)?.trim() ?? '';
  const description = descRaw.length > 0 ? descRaw : null;

  const statusRaw = getCell(lookup, rawRecord, profile.fields.status?.column)?.trim() ?? '';
  const status = statusRaw.length > 0 ? statusRaw : null;

  if (issues.some((i) => i.severity === 'error')) {
    return { normalized: null, issues };
  }

  const canonicalKind: CanonicalRowKind =
    profile.sourceKind === 'gateway'
      ? gatewayKind!
      : direction === 'credit'
        ? 'bank_credit'
        : 'bank_debit';

  const normalized = normalizedRowSchema.parse({
    recordNumber,
    externalId,
    kind: canonicalKind,
    direction: direction!,
    reference,
    referenceAlt,
    settlementId,
    amountMinor: amountMinor!.toString(),
    currency: resolvedCurrency,
    grossMinor: grossMinor !== null ? grossMinor.toString() : null,
    feeMinor: feeMinor !== null ? feeMinor.toString() : null,
    taxMinor: taxMinor !== null ? taxMinor.toString() : null,
    netMinor: netMinor !== null ? netMinor.toString() : null,
    occurredAt,
    occurredAtPrecision,
    valueDate,
    description,
    status,
    flags,
  });

  return { normalized, issues };
}

