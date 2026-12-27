import { z } from 'zod';
import {
  decisionRecordSchema,
  workflowActionSchema,
} from './exception-workflow.js';
import {
  isoDateSchema,
  matchGroupMemberResponseSchema,
  matchGroupOutcomeSchema,
  type MatchGroupOutcomeSchema,
} from './recon.js';

/**
 * Placeholder severity policy constants.
 * Will be moved into per-org rule set configuration in a later phase.
 */
export const SEVERITY_POLICY_VERSION = 1 as const;
export const SEVERITY_MEDIUM_DENOMINATOR = 10n;
export const SEVERITY_AGE_BUMP_DAYS = 14;

export const EXCEPTION_SEVERITIES = ['low', 'medium', 'high'] as const;
export type ExceptionSeverity = (typeof EXCEPTION_SEVERITIES)[number];
export const exceptionSeveritySchema = z.enum(EXCEPTION_SEVERITIES);

export const EXCEPTION_STATUSES = [
  'open',
  'in_investigation',
  'resolution_proposed',
  'pending_approval',
  'resolved',
] as const;
export type ExceptionStatus = (typeof EXCEPTION_STATUSES)[number];
export const exceptionStatusSchema = z.enum(EXCEPTION_STATUSES);

export const EXCEPTION_RESOLUTION_KINDS = [
  'auto_resolved_by_match',
  'superseded_by_run',
  'human',
] as const;
export type ExceptionResolutionKind = (typeof EXCEPTION_RESOLUTION_KINDS)[number];
export const exceptionResolutionKindSchema = z.enum(EXCEPTION_RESOLUTION_KINDS);

export const EXCEPTION_EVENT_TYPES = [
  'opened',
  'relinked',
  'outcome_changed',
  'severity_changed',
  'auto_resolved_by_match',
  'superseded_by_run',
  'started',
  'assigned',
  'unassigned',
  'note_added',
  'proposed',
  'approved',
  'rejected',
  'resolved',
  'excluded',
  'reopened',
] as const;
export type ExceptionEventType = (typeof EXCEPTION_EVENT_TYPES)[number];
export const exceptionEventTypeSchema = z.enum(EXCEPTION_EVENT_TYPES);

function absBigInt(value: bigint): bigint {
  return value < 0n ? -value : value;
}

export function computeExceptionBasisMinor(params: {
  outcome: MatchGroupOutcomeSchema | string;
  expectedMinor: bigint;
  observedMinor: bigint;
  diffMinor: bigint;
}): bigint {
  if (
    params.outcome === 'AMOUNT_MISMATCH' ||
    params.outcome === 'FEE_OR_TAX_DIFFERENCE'
  ) {
    return absBigInt(params.diffMinor);
  }
  const exp = absBigInt(params.expectedMinor);
  const obs = absBigInt(params.observedMinor);
  return exp >= obs ? exp : obs;
}

export function deriveSeverity(params: {
  outcome: MatchGroupOutcomeSchema | string;
  expectedMinor: bigint;
  observedMinor: bigint;
  diffMinor: bigint;
  approvalThresholdMinor: bigint;
  ageDays: number;
}): { severity: ExceptionSeverity; basisMinor: bigint } {
  const basisMinor = computeExceptionBasisMinor(params);
  const threshold = params.approvalThresholdMinor < 0n ? 0n : params.approvalThresholdMinor;
  const mediumThreshold = threshold / SEVERITY_MEDIUM_DENOMINATOR;

  let severity: ExceptionSeverity;
  if (basisMinor >= threshold) {
    severity = 'high';
  } else if (basisMinor >= mediumThreshold) {
    severity = 'medium';
  } else {
    severity = 'low';
  }

  if (params.ageDays > SEVERITY_AGE_BUMP_DAYS) {
    if (severity === 'low') severity = 'medium';
    else if (severity === 'medium') severity = 'high';
  }

  return { severity, basisMinor };
}

const integerMinorStringSchema = z
  .string()
  .regex(/^-?(0|[1-9]\d{0,17})$/, 'Must be a signed integer string of minor units');

export const exceptionListItemSchema = z.object({
  id: z.string().uuid(),
  outcome: matchGroupOutcomeSchema,
  severity: exceptionSeveritySchema,
  status: exceptionStatusSchema,
  resolutionKind: exceptionResolutionKindSchema.nullable(),
  assigneeId: z.string().uuid().nullable(),
  expectedMinor: integerMinorStringSchema,
  observedMinor: integerMinorStringSchema,
  diffMinor: integerMinorStringSchema,
  basisMinor: integerMinorStringSchema,
  memberCount: z.number().int().nonnegative(),
  ageDays: z.number().int().nonnegative(),
  openedRunId: z.string().uuid(),
  lastRunId: z.string().uuid(),
  openedAsOf: isoDateSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  resolvedAt: z.string().nullable(),
});

export type ExceptionListItem = z.infer<typeof exceptionListItemSchema>;

export const exceptionsListResponseSchema = z.object({
  items: z.array(exceptionListItemSchema),
  nextCursor: z.string().nullable(),
});

export type ExceptionsListResponse = z.infer<typeof exceptionsListResponseSchema>;

export const exceptionEventSchema = z.object({
  id: z.string().uuid(),
  type: exceptionEventTypeSchema,
  actorId: z.string().uuid().nullable(),
  body: z.record(z.unknown()),
  runId: z.string().uuid().nullable(),
  createdAt: z.string(),
});

export type ExceptionEvent = z.infer<typeof exceptionEventSchema>;

export const exceptionDetailResponseSchema = z.object({
  exception: exceptionListItemSchema.extend({
    fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    version: z.number().int().positive(),
    matchGroupId: z.string().uuid(),
    assignee: z
      .object({
        id: z.string().uuid(),
        email: z.string(),
        displayName: z.string(),
      })
      .nullable()
      .optional(),
    pendingDecisionId: z.string().uuid().nullable().optional(),
    resolutionAction: z.enum(['resolve', 'exclude']).nullable().optional(),
    resolutionReason: z.string().nullable().optional(),
  }),
  group: z.object({
    id: z.string().uuid(),
    groupIndex: z.number().int().nonnegative(),
    outcome: matchGroupOutcomeSchema,
    ruleId: z.string(),
    stage: z.number().int().min(1).max(5),
    confidenceClass: z.string(),
    evidence: z.record(z.unknown()),
    expectedMinor: integerMinorStringSchema,
    observedMinor: integerMinorStringSchema,
    diffMinor: integerMinorStringSchema,
    members: z.array(matchGroupMemberResponseSchema),
  }),
  events: z.array(exceptionEventSchema),
  pendingDecision: decisionRecordSchema.nullable().optional(),
  decisions: z.array(decisionRecordSchema).optional(),
  availableActions: z.array(workflowActionSchema).optional(),
});

export type ExceptionDetailResponse = z.infer<typeof exceptionDetailResponseSchema>;

export const exceptionsSummaryResponseSchema = z.object({
  openTotal: z.number().int().nonnegative(),
  byStatus: z.record(exceptionStatusSchema, z.number().int().nonnegative()),
  byOutcome: z.record(matchGroupOutcomeSchema, z.number().int().nonnegative()),
  bySeverity: z.object({
    low: z.number().int().nonnegative(),
    medium: z.number().int().nonnegative(),
    high: z.number().int().nonnegative(),
  }),
});

export type ExceptionsSummaryResponse = z.infer<typeof exceptionsSummaryResponseSchema>;

