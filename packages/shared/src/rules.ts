import { z } from 'zod';
import { canonicalJson } from './canonical-json.js';
import { sha256HexUtf8 } from './header-fingerprint.js';

export const EXACT_REFERENCE_FIELDS = ['reference', 'reference_alt'] as const;
export type ExactReferenceField = (typeof EXACT_REFERENCE_FIELDS)[number];

const nonNegativeMinorStringSchema = z
  .string()
  .regex(/^(0|[1-9]\d{0,17})$/, 'Must be a non-negative integer string of minor units');

const ruleSetBodyShape = {
  exactReference: z
    .object({
      fields: z
        .array(z.enum(EXACT_REFERENCE_FIELDS))
        .min(1)
        .max(2)
        .refine((fields) => new Set(fields).size === fields.length, {
          message: 'exactReference.fields must not contain duplicates',
        }),
    })
    .strict(),
  amountDate: z
    .object({
      windowDays: z.number().int().min(0).max(30),
      sameDirection: z.boolean(),
    })
    .strict(),
  feeAware: z
    .object({
      toleranceMinor: nonNegativeMinorStringSchema,
      groupBySettlementId: z.boolean(),
    })
    .strict(),
  delay: z
    .object({
      expectedDays: z.number().int().min(0).max(30),
      maxDays: z.number().int().min(0).max(60),
    })
    .strict()
    .refine((d) => d.expectedDays <= d.maxDays, {
      message: 'delay.expectedDays must be <= delay.maxDays',
      path: ['expectedDays'],
    }),
  candidates: z
    .object({
      maxPerRecord: z.number().int().min(1).max(10),
      // Stored in basis points (0..10000; 6000 = 0.60) so no floats are used.
      minScore: z.number().int().min(0).max(10000),
    })
    .strict(),
  approval: z
    .object({
      reviewerRequiredAboveMinor: nonNegativeMinorStringSchema,
    })
    .strict(),
};

export const ruleSetConfigSchema = z.object(ruleSetBodyShape).strict();
export type RuleSetConfig = z.infer<typeof ruleSetConfigSchema>;

export const ruleSetSchema = z
  .object({
    version: z.number().int().min(1),
    ...ruleSetBodyShape,
  })
  .strict();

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

/**
 * Computes SHA-256 hex of the canonicalized rule set configuration WITHOUT `version`,
 * so identical settings produce the same hash regardless of assigned version number.
 */
export function hashRuleSet(ruleSet: RuleSet | RuleSetConfig): string {
  const withoutVersion: Record<string, unknown> = {
    ...(ruleSet as Record<string, unknown>),
  };
  delete withoutVersion.version;
  const parsed = ruleSetConfigSchema.parse(withoutVersion);
  return sha256HexUtf8(canonicalJson(parsed));
}

export const createRuleSetRequestSchema = z
  .object({
    config: ruleSetConfigSchema,
    note: z.string().trim().min(1).max(300).optional(),
  })
  .strict();

export type CreateRuleSetRequest = z.infer<typeof createRuleSetRequestSchema>;

export const activateRuleSetRequestSchema = z
  .object({
    reason: z.string().trim().min(1).max(300).optional(),
  })
  .strict();

export type ActivateRuleSetRequest = z.infer<typeof activateRuleSetRequestSchema>;

export const ruleSetResponseSchema = z.object({
  id: z.string().uuid(),
  version: z.number().int().min(1),
  config: ruleSetSchema,
  configHash: z.string().length(64),
  note: z.string().nullable(),
  createdBy: z.object({
    id: z.string().uuid(),
    email: z.string().email(),
    displayName: z.string(),
  }),
  createdAt: z.string(),
  isActive: z.boolean(),
  activatedAt: z.string().nullable(),
});

export type RuleSetResponse = z.infer<typeof ruleSetResponseSchema>;

export const createRuleSetResponseSchema = z.object({
  ruleSet: ruleSetResponseSchema,
  duplicate: z.boolean(),
});

export type CreateRuleSetResponse = z.infer<typeof createRuleSetResponseSchema>;

export const ruleSetsListResponseSchema = z.object({
  items: z.array(ruleSetResponseSchema),
  nextCursor: z.string().nullable(),
});

export type RuleSetsListResponse = z.infer<typeof ruleSetsListResponseSchema>;
