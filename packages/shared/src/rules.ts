import { z } from 'zod';
import { canonicalJson } from './canonical-json.js';
import { sha256HexUtf8 } from './header-fingerprint.js';

export const EXACT_REFERENCE_FIELDS = ['reference', 'reference_alt'] as const;
export type ExactReferenceField = (typeof EXACT_REFERENCE_FIELDS)[number];

const nonNegativeMinorStringSchema = z
  .string()
  .regex(/^(0|[1-9]\d{0,17})$/, 'Must be a non-negative integer string of minor units');

export const ruleSetSchema = z.object({
  version: z.literal(1),
  exactReference: z.object({
    fields: z
      .array(z.enum(EXACT_REFERENCE_FIELDS))
      .min(1)
      .max(2)
      .refine((fields) => new Set(fields).size === fields.length, {
        message: 'exactReference.fields must not contain duplicates',
      }),
  }),
  amountDate: z.object({
    windowDays: z.number().int().min(0).max(30),
    sameDirection: z.boolean(),
  }),
  feeAware: z.object({
    toleranceMinor: nonNegativeMinorStringSchema,
    groupBySettlementId: z.boolean(),
  }),
  delay: z
    .object({
      expectedDays: z.number().int().min(0).max(30),
      maxDays: z.number().int().min(0).max(60),
    })
    .refine((d) => d.expectedDays <= d.maxDays, {
      message: 'delay.expectedDays must be <= delay.maxDays',
      path: ['expectedDays'],
    }),
  candidates: z.object({
    maxPerRecord: z.number().int().min(1).max(10),
    // Stored in basis points (0..10000; 6000 = 0.60) so no floats are used.
    minScore: z.number().int().min(0).max(10000),
  }),
  approval: z.object({
    reviewerRequiredAboveMinor: nonNegativeMinorStringSchema,
  }),
});

export type RuleSet = z.infer<typeof ruleSetSchema>;

export const DEFAULT_RULE_SET: RuleSet = ruleSetSchema.parse({
  version: 1,
  exactReference: {
    fields: ['reference', 'reference_alt'],
  },
  amountDate: {
    windowDays: 3,
    sameDirection: true,
  },
  feeAware: {
    toleranceMinor: '0',
    groupBySettlementId: true,
  },
  delay: {
    expectedDays: 3,
    maxDays: 7,
  },
  candidates: {
    maxPerRecord: 3,
    minScore: 6000,
  },
  approval: {
    reviewerRequiredAboveMinor: '5000000',
  },
});

export function hashRuleSet(ruleSet: RuleSet): string {
  const parsed = ruleSetSchema.parse(ruleSet);
  return sha256HexUtf8(canonicalJson(parsed));
}

