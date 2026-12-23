import { z } from 'zod';
import { importBatchSchema, importBatchStatusSchema, type DataSourceKind } from './imports.js';
import { currencyExponent } from './money.js';

export const DATE_FORMAT_OPTIONS = [
  'YYYY-MM-DD',
  'DD/MM/YYYY',
  'DD-MM-YYYY',
  'MM/DD/YYYY',
  'ISO8601',
  'DD-MM-YYYY HH:mm',
  'DD/MM/YYYY HH:mm',
] as const;

export type DateFormatOption = (typeof DATE_FORMAT_OPTIONS)[number];
export const dateFormatOptionSchema = z.enum(DATE_FORMAT_OPTIONS);

export const AMOUNT_UNITS = ['major_decimal', 'minor_integer'] as const;
export type AmountUnit = (typeof AMOUNT_UNITS)[number];

export const AMOUNT_GROUPINGS = ['none', 'western', 'indian', 'auto'] as const;
export type AmountGrouping = (typeof AMOUNT_GROUPINGS)[number];

export const GATEWAY_KINDS = ['payment', 'refund', 'chargeback', 'settlement'] as const;
export type GatewayKind = (typeof GATEWAY_KINDS)[number];

export const CANONICAL_ROW_KINDS = [
  'payment',
  'refund',
  'chargeback',
  'settlement',
  'bank_credit',
  'bank_debit',
] as const;
export type CanonicalRowKind = (typeof CANONICAL_ROW_KINDS)[number];

export const ROW_ISSUE_CODES = [
  'missing_required_field',
  'invalid_amount',
  'amount_precision_loss',
  'amount_not_positive',
  'amount_out_of_range',
  'invalid_currency',
  'invalid_date',
  'nonexistent_local_time',
  'ambiguous_local_time',
  'unknown_kind',
  'invalid_direction',
  'debit_and_credit_both',
  'debit_and_credit_neither',
  'ragged_row',
  'net_mismatch',
] as const;

export type RowIssueCode = (typeof ROW_ISSUE_CODES)[number];
export const rowIssueCodeSchema = z.enum(ROW_ISSUE_CODES);

const columnRefSchema = z.object({
  column: z.string().min(1),
});

const stripSymbolSchema = z
  .string()
  .min(1)
  .max(10)
  .refine((s) => !/[\d.,]/.test(s), {
    message: 'stripSymbols entries cannot contain digits, "." or ","',
  });

const amountBaseFields = {
  unit: z.enum(AMOUNT_UNITS),
  grouping: z.enum(AMOUNT_GROUPINGS).default('auto'),
  stripSymbols: z.array(stripSymbolSchema).max(5).default([]),
};

export const mappingAmountSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('single'),
    column: z.string().min(1),
    ...amountBaseFields,
  }),
  z.object({
    mode: z.literal('debit_credit'),
    debitColumn: z.string().min(1),
    creditColumn: z.string().min(1),
    ...amountBaseFields,
  }),
  z.object({
    mode: z.literal('gross_fee_tax_net'),
    grossColumn: z.string().min(1),
    feeColumn: z.string().min(1).optional(),
    taxColumn: z.string().min(1).optional(),
    netColumn: z.string().min(1).optional(),
    ...amountBaseFields,
  }),
]);

export const mappingCurrencySchema = z.union([
  z.object({ column: z.string().min(1) }),
  z.object({ fixed: z.string().regex(/^[A-Z]{3}$/, 'Fixed currency must be 3 uppercase letters') }),
]);

export const mappingDirectionSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('kind') }),
  z.object({ source: z.literal('debit_credit') }),
  z.object({ source: z.literal('sign') }),
  z.object({
    source: z.literal('column'),
    column: z.string().min(1),
    map: z.record(z.enum(['credit', 'debit'])),
  }),
  z.object({
    source: z.literal('fixed'),
    value: z.enum(['credit', 'debit']),
  }),
]);

export const mappingDateFieldSchema = z.object({
  column: z.string().min(1),
  format: dateFormatOptionSchema,
});

export const mappingReferenceOptionsSchema = z.object({
  trim: z.boolean().default(true),
  uppercase: z.boolean().default(true),
  stripPrefixes: z.array(z.string().min(1).max(20)).max(10).default([]),
});

export function isValidIanaTimezone(tz: string): boolean {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const mappingProfileSchema = z
  .object({
    schemaVersion: z.literal(1),
    sourceKind: z.enum(['gateway', 'bank']),
    fields: z.object({
      externalId: columnRefSchema.optional(),
      reference: columnRefSchema.optional(),
      referenceAlt: columnRefSchema.optional(),
      settlementId: columnRefSchema.optional(),
      description: columnRefSchema.optional(),
      status: columnRefSchema.optional(),
      kind: columnRefSchema.optional(),
    }),
    referenceOptions: mappingReferenceOptionsSchema.default({
      trim: true,
      uppercase: true,
      stripPrefixes: [],
    }),
    amount: mappingAmountSchema,
    currency: mappingCurrencySchema,
    direction: mappingDirectionSchema,
    kindMap: z.record(z.enum(GATEWAY_KINDS)).optional(),
    dates: z.object({
      timezone: z.string().min(1),
      occurredAt: mappingDateFieldSchema.optional(),
      valueDate: mappingDateFieldSchema.optional(),
    }),
  })
  .superRefine((val, ctx) => {
    if (!isValidIanaTimezone(val.dates.timezone)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['dates', 'timezone'],
        message: 'Invalid IANA timezone',
      });
    }

    if ('fixed' in val.currency) {
      try {
        currencyExponent(val.currency.fixed);
      } catch {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['currency', 'fixed'],
          message: 'Unsupported currency code',
        });
      }
    }

    if (val.amount.mode === 'debit_credit' && val.direction.source !== 'debit_credit') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['direction', 'source'],
        message: 'debit_credit amount mode requires direction source debit_credit',
      });
    }
    if (val.direction.source === 'debit_credit' && val.amount.mode !== 'debit_credit') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['amount', 'mode'],
        message: 'direction source debit_credit requires amount mode debit_credit',
      });
    }

    if (val.direction.source === 'kind') {
      if (!val.fields.kind) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fields', 'kind'],
          message: 'direction source kind requires fields.kind',
        });
      }
      if (!val.kindMap || Object.keys(val.kindMap).length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['kindMap'],
          message: 'direction source kind requires a non-empty kindMap',
        });
      }
    }

    if (val.sourceKind === 'gateway') {
      if (!val.fields.externalId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fields', 'externalId'],
          message: 'Gateway profile requires fields.externalId',
        });
      }
      if (!val.fields.kind) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fields', 'kind'],
          message: 'Gateway profile requires fields.kind',
        });
      }
      if (!val.kindMap || Object.keys(val.kindMap).length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['kindMap'],
          message: 'Gateway profile requires kindMap',
        });
      }
      if (!val.dates.occurredAt) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['dates', 'occurredAt'],
          message: 'Gateway profile requires dates.occurredAt',
        });
      }
      if (val.amount.mode === 'debit_credit') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['amount', 'mode'],
          message: 'Gateway profile requires single or gross_fee_tax_net amount mode',
        });
      }
    } else {
      if (val.fields.kind) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fields', 'kind'],
          message: 'Bank profile cannot map fields.kind',
        });
      }
      if (!val.dates.valueDate) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['dates', 'valueDate'],
          message: 'Bank profile requires dates.valueDate',
        });
      }
    }

    // Ensure distinct columns across unrelated canonical fields
    const used = new Map<string, string>();
    const checkCol = (col: string | undefined, path: (string | number)[]) => {
      if (!col) return;
      const existing = used.get(col);
      if (existing) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path,
          message: `Column "${col}" is already mapped to ${existing}`,
        });
      } else {
        used.set(col, path.join('.'));
      }
    };

    checkCol(val.fields.externalId?.column, ['fields', 'externalId', 'column']);
    checkCol(val.fields.reference?.column, ['fields', 'reference', 'column']);
    checkCol(val.fields.referenceAlt?.column, ['fields', 'referenceAlt', 'column']);
    checkCol(val.fields.settlementId?.column, ['fields', 'settlementId', 'column']);
    checkCol(val.fields.description?.column, ['fields', 'description', 'column']);
    checkCol(val.fields.status?.column, ['fields', 'status', 'column']);
    checkCol(val.fields.kind?.column, ['fields', 'kind', 'column']);

    if (val.amount.mode === 'single') {
      checkCol(val.amount.column, ['amount', 'column']);
    } else if (val.amount.mode === 'debit_credit') {
      checkCol(val.amount.debitColumn, ['amount', 'debitColumn']);
      checkCol(val.amount.creditColumn, ['amount', 'creditColumn']);
    } else {
      checkCol(val.amount.grossColumn, ['amount', 'grossColumn']);
      checkCol(val.amount.feeColumn, ['amount', 'feeColumn']);
      checkCol(val.amount.taxColumn, ['amount', 'taxColumn']);
      checkCol(val.amount.netColumn, ['amount', 'netColumn']);
    }

    if ('column' in val.currency) {
      checkCol(val.currency.column, ['currency', 'column']);
    }
    if (val.direction.source === 'column') {
      checkCol(val.direction.column, ['direction', 'column']);
    }
    checkCol(val.dates.occurredAt?.column, ['dates', 'occurredAt', 'column']);
    checkCol(val.dates.valueDate?.column, ['dates', 'valueDate', 'column']);
  });

export type MappingProfile = z.infer<typeof mappingProfileSchema>;

export interface CanonicalFieldSpec {
  key: string;
  label: string;
  requiredAtProfile: boolean;
  requiredAtRow: string;
  acceptedTypes: string[];
  description: string;
}

export function canonicalFieldCatalogue(sourceKind: DataSourceKind): CanonicalFieldSpec[] {
  const common: CanonicalFieldSpec[] = [
    {
      key: 'externalId',
      label: 'External ID',
      requiredAtProfile: sourceKind === 'gateway',
      requiredAtRow: sourceKind === 'gateway' ? 'Always required for gateway rows' : 'Recommended (UTR)',
      acceptedTypes: ['text', 'integer'],
      description: 'Provider transaction identifier (gateway txn_id or bank UTR).',
    },
    {
      key: 'reference',
      label: 'Reference',
      requiredAtProfile: false,
      requiredAtRow:
        sourceKind === 'gateway'
          ? 'Required for payment, refund, and chargeback rows'
          : 'Optional bank reference',
      acceptedTypes: ['text', 'integer'],
      description: 'Primary payment or settlement reference used for exact matching.',
    },
    {
      key: 'referenceAlt',
      label: 'Alternate Reference',
      requiredAtProfile: false,
      requiredAtRow: 'Optional',
      acceptedTypes: ['text', 'integer'],
      description: 'Secondary reference (for example merchant order_ref).',
    },
    {
      key: 'settlementId',
      label: 'Settlement ID',
      requiredAtProfile: false,
      requiredAtRow: 'Required for gateway settlement rows',
      acceptedTypes: ['text'],
      description: 'Batch settlement identifier linking gateway payments to settlement credits.',
    },
    {
      key: 'currency',
      label: 'Currency',
      requiredAtProfile: true,
      requiredAtRow: 'Always required (column or fixed 3-letter ISO 4217 code)',
      acceptedTypes: ['text'],
      description: 'ISO 4217 currency code (for example INR).',
    },
    {
      key: 'description',
      label: 'Description / Narration',
      requiredAtProfile: false,
      requiredAtRow: 'Optional',
      acceptedTypes: ['text'],
      description: 'Transaction description or bank narration.',
    },
  ];

  if (sourceKind === 'gateway') {
    return [
      ...common,
      {
        key: 'kind',
        label: 'Kind',
        requiredAtProfile: true,
        requiredAtRow: 'Must map via kindMap to payment, refund, chargeback, or settlement',
        acceptedTypes: ['text'],
        description: 'Gateway transaction kind.',
      },
      {
        key: 'status',
        label: 'Status',
        requiredAtProfile: false,
        requiredAtRow: 'Optional',
        acceptedTypes: ['text'],
        description: 'Provider status string.',
      },
      {
        key: 'amount',
        label: 'Amounts (single or gross/fee/tax/net)',
        requiredAtProfile: true,
        requiredAtRow: 'Gross/amount must be > 0; fee and tax may be >= 0',
        acceptedTypes: ['decimal', 'integer'],
        description: 'Gateway gross, fee, tax, and net amounts.',
      },
      {
        key: 'dates.occurredAt',
        label: 'Occurred At',
        requiredAtProfile: true,
        requiredAtRow: 'Valid date or datetime in declared format',
        acceptedTypes: ['datetime', 'date'],
        description: 'Gateway creation timestamp (valueDate derived in org timezone).',
      },
    ];
  }

  return [
    ...common,
    {
      key: 'amount',
      label: 'Amounts (debit/credit or single)',
      requiredAtProfile: true,
      requiredAtRow: 'Exactly one of debit or credit filled (> 0) in debit_credit mode',
      acceptedTypes: ['decimal', 'integer', 'empty'],
      description: 'Bank statement debit and credit amounts.',
    },
    {
      key: 'dates.valueDate',
      label: 'Value Date',
      requiredAtProfile: true,
      requiredAtRow: 'Valid date in declared format',
      acceptedTypes: ['date', 'datetime'],
      description: 'Bank posting/value date.',
    },
  ];
}

export const rowIssueSchema = z.object({
  code: rowIssueCodeSchema,
  severity: z.enum(['error', 'warning']),
  field: z.string().optional(),
  message: z.string(),
});

export type RowIssue = z.infer<typeof rowIssueSchema>;

export const normalizedRowSchema = z.object({
  recordNumber: z.number().int().positive(),
  externalId: z.string().nullable(),
  kind: z.enum(CANONICAL_ROW_KINDS),
  direction: z.enum(['credit', 'debit']),
  reference: z.string().nullable(),
  referenceAlt: z.string().nullable(),
  settlementId: z.string().nullable(),
  amountMinor: z.string().regex(/^-?\d+$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
  grossMinor: z.string().regex(/^-?\d+$/).nullable(),
  feeMinor: z.string().regex(/^-?\d+$/).nullable(),
  taxMinor: z.string().regex(/^-?\d+$/).nullable(),
  netMinor: z.string().regex(/^-?\d+$/).nullable(),
  occurredAt: z.string().nullable(),
  occurredAtPrecision: z.enum(['datetime', 'date']),
  valueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  description: z.string().nullable(),
  status: z.string().nullable(),
  flags: z.array(z.string()),
});

export type NormalizedRow = z.infer<typeof normalizedRowSchema>;

export const mappingCheckRowSchema = z.object({
  recordNumber: z.number().int().positive(),
  normalized: normalizedRowSchema.nullable(),
  issues: z.array(rowIssueSchema),
});

export const mappingCheckSchema = z.object({
  rows: z.array(mappingCheckRowSchema),
  summary: z.object({
    total: z.number().int().nonnegative(),
    ok: z.number().int().nonnegative(),
    withWarnings: z.number().int().nonnegative(),
    rejected: z.number().int().nonnegative(),
    topIssueCodes: z.array(
      z.object({
        code: rowIssueCodeSchema,
        count: z.number().int().positive(),
      }),
    ),
  }),
  allPreviewRowsRejected: z.boolean(),
});

export type MappingCheck = z.infer<typeof mappingCheckSchema>;

export const mappingProfileSummaryItemSchema = z.object({
  headerFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  latestVersion: z.number().int().positive(),
  versionCount: z.number().int().positive(),
  latestProfileId: z.string().uuid(),
  updatedAt: z.string(),
});

export const mappingProfileVersionSchema = z.object({
  id: z.string().uuid(),
  sourceId: z.string().uuid(),
  headerFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  version: z.number().int().positive(),
  config: mappingProfileSchema,
  configHash: z.string().regex(/^[0-9a-f]{64}$/),
  createdBy: z.string().uuid(),
  createdAt: z.string(),
});

export type MappingProfileVersion = z.infer<typeof mappingProfileVersionSchema>;

export const mappingSuggestionConfidenceSchema = z.enum(['high', 'medium', 'low']);

export const getImportMappingResponseSchema = z.object({
  status: importBatchStatusSchema,
  fieldCatalogue: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      requiredAtProfile: z.boolean(),
      requiredAtRow: z.string(),
      acceptedTypes: z.array(z.string()),
      description: z.string(),
    }),
  ),
  current: z.object({
    origin: z.enum(['batch', 'saved', 'suggested']).nullable(),
    profile: mappingProfileSchema.nullable(),
    profileVersion: z.number().int().positive().nullable(),
    needsConfirmation: z.array(z.string()),
    fieldConfidence: z.record(mappingSuggestionConfidenceSchema),
    notes: z.array(z.string()),
  }),
  check: mappingCheckSchema.nullable(),
});

export type GetImportMappingResponse = z.infer<typeof getImportMappingResponseSchema>;

export const checkImportMappingRequestSchema = z.object({
  profile: mappingProfileSchema,
});

export type CheckImportMappingRequest = z.infer<typeof checkImportMappingRequestSchema>;

export const putImportMappingRequestSchema = z.object({
  profile: mappingProfileSchema,
  saveAsProfile: z.boolean().default(true),
});

export type PutImportMappingRequest = z.infer<typeof putImportMappingRequestSchema>;

export const putImportMappingResponseSchema = z.object({
  batch: importBatchSchema,
  profileId: z.string().uuid().nullable(),
  profileVersion: z.number().int().positive().nullable(),
  check: mappingCheckSchema,
});

export type PutImportMappingResponse = z.infer<typeof putImportMappingResponseSchema>;

