import { z } from 'zod';
import { can } from './permissions.js';
import type { Role } from './tenancy.js';

export const WORKFLOW_ACTIONS = [
  'assign',
  'unassign',
  'start',
  'note',
  'propose_resolve',
  'propose_exclude',
  'approve',
  'reject',
  'reopen',
] as const;
export type WorkflowAction = (typeof WORKFLOW_ACTIONS)[number];
export const workflowActionSchema = z.enum(WORKFLOW_ACTIONS);

export const DECISION_KINDS = ['proposal', 'approval', 'rejection', 'direct'] as const;
export type DecisionKind = (typeof DECISION_KINDS)[number];
export const decisionKindSchema = z.enum(DECISION_KINDS);

export const DECISION_ACTIONS = ['resolve', 'exclude'] as const;
export type DecisionAction = (typeof DECISION_ACTIONS)[number];
export const decisionActionSchema = z.enum(DECISION_ACTIONS);

export const RESOLVE_REASON_CODES = [
  'fee_explained',
  'timing_difference_settled',
  'bank_error_corrected',
  'gateway_error_corrected',
  'duplicate_confirmed',
  'refund_processed',
  'other',
] as const;
export type ResolveReasonCode = (typeof RESOLVE_REASON_CODES)[number];

export const EXCLUDE_REASON_CODES = [
  'test_transaction',
  'out_of_scope',
  'known_adjustment',
  'duplicate_source_data',
  'other',
] as const;
export type ExcludeReasonCode = (typeof EXCLUDE_REASON_CODES)[number];

export type WorkflowStatus =
  | 'open'
  | 'in_investigation'
  | 'resolution_proposed'
  | 'pending_approval'
  | 'resolved';

export type WorkflowResolutionKind = 'auto_resolved_by_match' | 'superseded_by_run' | 'human';

/**
 * Approval is required when basis_minor is STRICTLY greater than threshold_minor.
 * (Contrast with severity 'high', which triggers at >= threshold.)
 */
export function requiresApproval(basisMinor: bigint, thresholdMinor: bigint): boolean {
  const safeBasis = basisMinor < 0n ? -basisMinor : basisMinor;
  const safeThreshold = thresholdMinor < 0n ? 0n : thresholdMinor;
  return safeBasis > safeThreshold;
}

export const EXCEPTION_TRANSITION_TABLE: Record<
  WorkflowStatus,
  Record<WorkflowAction, boolean>
> = {
  open: {
    assign: true,
    unassign: true,
    start: true,
    note: true,
    propose_resolve: true,
    propose_exclude: true,
    approve: false,
    reject: false,
    reopen: false,
  },
  in_investigation: {
    assign: true,
    unassign: true,
    start: false,
    note: true,
    propose_resolve: true,
    propose_exclude: true,
    approve: false,
    reject: false,
    reopen: false,
  },
  resolution_proposed: {
    assign: false,
    unassign: false,
    start: false,
    note: true,
    propose_resolve: false,
    propose_exclude: false,
    approve: false,
    reject: false,
    reopen: false,
  },
  pending_approval: {
    assign: false,
    unassign: false,
    start: false,
    note: true,
    propose_resolve: false,
    propose_exclude: false,
    approve: true,
    reject: true,
    reopen: false,
  },
  resolved: {
    assign: false,
    unassign: false,
    start: false,
    note: false,
    propose_resolve: false,
    propose_exclude: false,
    approve: false,
    reject: false,
    reopen: true,
  },
};

export function isTransitionAllowed(status: WorkflowStatus, action: WorkflowAction): boolean {
  return EXCEPTION_TRANSITION_TABLE[status][action];
}

export function availableActions(params: {
  status: WorkflowStatus;
  role: Role;
  userId: string;
  proposerId: string | null;
  assigneeId: string | null;
  resolutionKind: WorkflowResolutionKind | null;
}): WorkflowAction[] {
  const canWork = can(params.role, 'exceptions.work');
  const canDecide = can(params.role, 'exceptions.decide');
  const actions: WorkflowAction[] = [];

  for (const action of WORKFLOW_ACTIONS) {
    if (!isTransitionAllowed(params.status, action)) continue;

    if (action === 'approve' || action === 'reject') {
      if (canDecide && params.proposerId !== null && params.proposerId !== params.userId) {
        actions.push(action);
      }
      continue;
    }

    if (!canWork) continue;

    if (action === 'unassign' && params.assigneeId === null) continue;
    if (action === 'reopen' && params.resolutionKind !== 'human') continue;

    actions.push(action);
  }

  return actions;
}

export const assignExceptionRequestSchema = z
  .object({
    assigneeId: z.string().uuid().nullable(),
  })
  .strict();
export type AssignExceptionRequest = z.infer<typeof assignExceptionRequestSchema>;

export const addExceptionNoteRequestSchema = z
  .object({
    note: z.string().trim().min(1, 'Note cannot be empty').max(2000, 'Note max 2000 characters'),
  })
  .strict();
export type AddExceptionNoteRequest = z.infer<typeof addExceptionNoteRequestSchema>;

export const proposeDecisionRequestSchema = z
  .object({
    action: decisionActionSchema,
    reasonCode: z.string().min(1),
    note: z.string().trim().max(1000, 'Note max 1000 characters').optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const allowed: readonly string[] =
      data.action === 'resolve' ? RESOLVE_REASON_CODES : EXCLUDE_REASON_CODES;
    if (!allowed.includes(data.reasonCode)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reasonCode'],
        message: `Invalid reasonCode for ${data.action}`,
      });
    }
    if (data.reasonCode === 'other') {
      const trimmedLen = data.note?.trim().length ?? 0;
      if (trimmedLen < 3) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['note'],
          message: 'A note of at least 3 characters is required when reasonCode is other',
        });
      }
    }
  });
export type ProposeDecisionRequest = z.infer<typeof proposeDecisionRequestSchema>;

export const approveDecisionRequestSchema = z
  .object({
    note: z.string().trim().max(1000, 'Note max 1000 characters').optional(),
  })
  .strict();
export type ApproveDecisionRequest = z.infer<typeof approveDecisionRequestSchema>;

export const rejectDecisionRequestSchema = z
  .object({
    reason: z.string().trim().min(3, 'Reason min 3 characters').max(500, 'Reason max 500 characters'),
  })
  .strict();
export type RejectDecisionRequest = z.infer<typeof rejectDecisionRequestSchema>;

export const reopenExceptionRequestSchema = z
  .object({
    reason: z.string().trim().min(3, 'Reason min 3 characters').max(500, 'Reason max 500 characters'),
  })
  .strict();
export type ReopenExceptionRequest = z.infer<typeof reopenExceptionRequestSchema>;

export const assigneeOptionSchema = z.object({
  id: z.string().uuid(),
  displayName: z.string(),
  email: z.string(),
  role: z.string(),
});
export type AssigneeOption = z.infer<typeof assigneeOptionSchema>;

export const assigneesListResponseSchema = z.object({
  items: z.array(assigneeOptionSchema),
});
export type AssigneesListResponse = z.infer<typeof assigneesListResponseSchema>;

export const decisionRecordSchema = z.object({
  id: z.string().uuid(),
  kind: decisionKindSchema,
  action: decisionActionSchema,
  reasonCode: z.string(),
  note: z.string().nullable(),
  actor: z.object({
    id: z.string().uuid(),
    email: z.string(),
    displayName: z.string(),
  }),
  proposalId: z.string().uuid().nullable(),
  requiresApproval: z.boolean(),
  thresholdMinor: z
    .string()
    .regex(/^-?(0|[1-9]\d{0,17})$/)
    .nullable(),
  basisMinor: z.string().regex(/^(0|[1-9]\d{0,17})$/),
  originalOutcome: z.string(),
  createdAt: z.string(),
});
export type DecisionRecord = z.infer<typeof decisionRecordSchema>;

