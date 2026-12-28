import { z } from 'zod';

export const RECON_RUN_STATUSES = ['queued', 'running', 'succeeded', 'failed'] as const;
export type ReconRunStatus = (typeof RECON_RUN_STATUSES)[number];
export const reconRunStatusSchema = z.enum(RECON_RUN_STATUSES);

export const MATCH_GROUP_OUTCOMES = [
  'MATCHED',
  'FEE_OR_TAX_DIFFERENCE',
  'AMOUNT_MISMATCH',
  'AMBIGUOUS',
  'REQUIRES_REVIEW',
  'MISSING_IN_BANK',
  'MISSING_IN_GATEWAY',
  'PENDING_OR_DELAYED',
  'DUPLICATE',
  'IGNORED',
  'IGNORED_OR_EXCLUDED',
] as const;
export type MatchGroupOutcomeSchema = (typeof MATCH_GROUP_OUTCOMES)[number];
export const matchGroupOutcomeSchema = z.enum(MATCH_GROUP_OUTCOMES);

export const MATCH_MEMBER_ROLES = ['gateway', 'bank', 'fee', 'tax', 'candidate'] as const;
export type MatchMemberRoleSchema = (typeof MATCH_MEMBER_ROLES)[number];
export const matchMemberRoleSchema = z.enum(MATCH_MEMBER_ROLES);

const integerMinorStringSchema = z
  .string()
  .regex(/^-?(0|[1-9]\d{0,17})$/, 'Must be a signed integer string of minor units');

function isValidIsoCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [yStr, mStr, dStr] = value.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD')
  .refine(isValidIsoCalendarDate, { message: 'Must be a valid calendar date' });

export const createReconRunRequestSchema = z
  .object({
    asOf: isoDateSchema,
    dateFrom: isoDateSchema.optional(),
    dateTo: isoDateSchema.optional(),
    gatewaySourceIds: z.array(z.string().uuid()).min(1).max(100).optional(),
    bankSourceIds: z.array(z.string().uuid()).min(1).max(100).optional(),
    ruleSetId: z.string().uuid().optional(),
  })
  .strict()
  .refine((d) => !d.dateFrom || !d.dateTo || d.dateFrom <= d.dateTo, {
    message: 'dateFrom must be <= dateTo',
    path: ['dateFrom'],
  });

export type CreateReconRunRequest = z.infer<typeof createReconRunRequestSchema>;

export const reconRunScopeSchema = z.object({
  dateFrom: isoDateSchema.nullable(),
  dateTo: isoDateSchema.nullable(),
  gatewaySourceIds: z.array(z.string().uuid()).nullable(),
  bankSourceIds: z.array(z.string().uuid()).nullable(),
});

export type ReconRunScope = z.infer<typeof reconRunScopeSchema>;

export const reconRunExceptionCountsSchema = z.object({
  opened: z.number().int().nonnegative(),
  reappeared: z.number().int().nonnegative(),
  autoResolved: z.number().int().nonnegative(),
  superseded: z.number().int().nonnegative(),
  openTotal: z.number().int().nonnegative(),
});

export type ReconRunExceptionCounts = z.infer<typeof reconRunExceptionCountsSchema>;

export const reconRunSummarySchema = z.object({
  MATCHED: z.number().int().nonnegative(),
  FEE_OR_TAX_DIFFERENCE: z.number().int().nonnegative(),
  AMOUNT_MISMATCH: z.number().int().nonnegative(),
  AMBIGUOUS: z.number().int().nonnegative(),
  REQUIRES_REVIEW: z.number().int().nonnegative(),
  MISSING_IN_BANK: z.number().int().nonnegative(),
  MISSING_IN_GATEWAY: z.number().int().nonnegative(),
  PENDING_OR_DELAYED: z.number().int().nonnegative(),
  DUPLICATE: z.number().int().nonnegative(),
  IGNORED: z.number().int().nonnegative().optional(),
  exceptions: reconRunExceptionCountsSchema.optional(),
});

export type ReconRunSummary = z.infer<typeof reconRunSummarySchema>;

export const reconRunFailureSchema = z.object({
  code: z.string(),
  message: z.string(),
});

export const reconRunResponseSchema = z.object({
  id: z.string().uuid(),
  status: reconRunStatusSchema,
  asOf: isoDateSchema,
  scope: reconRunScopeSchema,
  ruleSet: z.object({
    id: z.string().uuid(),
    version: z.number().int().positive(),
  }),
  engineVersion: z.string(),
  transactionCount: z.number().int().nonnegative().nullable(),
  summary: reconRunSummarySchema.nullable(),
  failure: reconRunFailureSchema.nullable(),
  createdBy: z.object({
    id: z.string().uuid(),
    email: z.string(),
    displayName: z.string(),
  }),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  fromCache: z.boolean(),
});

export type ReconRunResponse = z.infer<typeof reconRunResponseSchema>;

export const createReconRunResponseSchema = z.object({
  run: reconRunResponseSchema,
  jobId: z.string().uuid().nullable(),
  reused: z.boolean(),
});

export type CreateReconRunResponse = z.infer<typeof createReconRunResponseSchema>;

export const reconRunsListResponseSchema = z.object({
  items: z.array(reconRunResponseSchema),
  nextCursor: z.string().nullable(),
});

export type ReconRunsListResponse = z.infer<typeof reconRunsListResponseSchema>;

export const matchGroupMemberResponseSchema = z.object({
  transactionId: z.string().uuid(),
  role: matchMemberRoleSchema,
  kind: z.string(),
  direction: z.enum(['credit', 'debit']),
  reference: z.string().nullable(),
  amountMinor: integerMinorStringSchema,
  currency: z.string(),
  valueDate: isoDateSchema,
  sourceName: z.string(),
});

export type MatchGroupMemberResponse = z.infer<typeof matchGroupMemberResponseSchema>;

export const matchGroupResponseSchema = z.object({
  id: z.string().uuid(),
  groupIndex: z.number().int().nonnegative(),
  outcome: matchGroupOutcomeSchema,
  ruleId: z.string(),
  stage: z.number().int().min(1).max(5),
  confidenceClass: z.string(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  evidence: z.record(z.unknown()),
  expectedMinor: integerMinorStringSchema,
  observedMinor: integerMinorStringSchema,
  diffMinor: integerMinorStringSchema,
  members: z.array(matchGroupMemberResponseSchema),
});

export type MatchGroupResponse = z.infer<typeof matchGroupResponseSchema>;

export const matchGroupsListResponseSchema = z.object({
  items: z.array(matchGroupResponseSchema),
  nextCursor: z.string().nullable(),
});

export type MatchGroupsListResponse = z.infer<typeof matchGroupsListResponseSchema>;

