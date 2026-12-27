import { describe, expect, it } from 'vitest';
import {
  EXCEPTION_TRANSITION_TABLE,
  WORKFLOW_ACTIONS,
  availableActions,
  isTransitionAllowed,
  proposeDecisionRequestSchema,
  requiresApproval,
  type WorkflowStatus,
} from './exception-workflow.js';
import { ROLES } from './tenancy.js';

const ALL_STATUSES: WorkflowStatus[] = [
  'open',
  'in_investigation',
  'resolution_proposed',
  'pending_approval',
  'resolved',
];

describe('exception-workflow pure rules', () => {
  it('enforces strict-greater boundary for requiresApproval', () => {
    const threshold = 5_000_000n;
    expect(requiresApproval(threshold - 1n, threshold)).toBe(false);
    expect(requiresApproval(threshold, threshold)).toBe(false);
    expect(requiresApproval(threshold + 1n, threshold)).toBe(true);
    expect(requiresApproval(0n, 0n)).toBe(false);
    expect(requiresApproval(1n, 0n)).toBe(true);
  });

  it('exhaustive status x action transition table', () => {
    for (const status of ALL_STATUSES) {
      for (const action of WORKFLOW_ACTIONS) {
        const expected = EXCEPTION_TRANSITION_TABLE[status][action];
        expect(isTransitionAllowed(status, action)).toBe(expected);
      }
    }
  });

  it('computes availableActions for every role, status, and four-eyes exclusion', () => {
    const analystId = '10000000-0000-4000-8000-000000000001';
    const reviewerId = '10000000-0000-4000-8000-000000000002';

    for (const role of ROLES) {
      // open (unassigned): only admin & analyst can work; unassign omitted when unassigned
      const openActions = availableActions({
        status: 'open',
        role,
        userId: analystId,
        proposerId: null,
        assigneeId: null,
        resolutionKind: null,
      });
      if (role === 'admin' || role === 'analyst') {
        expect(openActions).toEqual([
          'assign',
          'start',
          'note',
          'propose_resolve',
          'propose_exclude',
        ]);
      } else {
        expect(openActions).toEqual([]);
      }

      // pending_approval where proposerId === userId -> four-eyes excludes approve/reject!
      const pendingSelf = availableActions({
        status: 'pending_approval',
        role,
        userId: reviewerId,
        proposerId: reviewerId,
        assigneeId: reviewerId,
        resolutionKind: null,
      });
      expect(pendingSelf).not.toContain('approve');
      expect(pendingSelf).not.toContain('reject');

      // pending_approval where proposerId !== userId -> only reviewer sees approve/reject
      const pendingOther = availableActions({
        status: 'pending_approval',
        role,
        userId: reviewerId,
        proposerId: analystId,
        assigneeId: analystId,
        resolutionKind: null,
      });
      if (role === 'reviewer') {
        expect(pendingOther).toEqual(['approve', 'reject']);
      } else {
        expect(pendingOther).not.toContain('approve');
        expect(pendingOther).not.toContain('reject');
      }

      // resolved (human vs auto_resolved_by_match)
      const resolvedHuman = availableActions({
        status: 'resolved',
        role,
        userId: analystId,
        proposerId: null,
        assigneeId: analystId,
        resolutionKind: 'human',
      });
      if (role === 'admin' || role === 'analyst') {
        expect(resolvedHuman).toEqual(['reopen']);
      } else {
        expect(resolvedHuman).toEqual([]);
      }

      const resolvedAuto = availableActions({
        status: 'resolved',
        role,
        userId: analystId,
        proposerId: null,
        assigneeId: analystId,
        resolutionKind: 'auto_resolved_by_match',
      });
      expect(resolvedAuto).toEqual([]);
    }
  });

  it('validates proposeDecisionRequestSchema reason lists and other-requires-note', () => {
    expect(
      proposeDecisionRequestSchema.safeParse({
        action: 'resolve',
        reasonCode: 'fee_explained',
      }).success,
    ).toBe(true);

    expect(
      proposeDecisionRequestSchema.safeParse({
        action: 'resolve',
        reasonCode: 'test_transaction', // exclude reason, not resolve!
      }).success,
    ).toBe(false);

    expect(
      proposeDecisionRequestSchema.safeParse({
        action: 'exclude',
        reasonCode: 'other',
      }).success,
    ).toBe(false);

    expect(
      proposeDecisionRequestSchema.safeParse({
        action: 'exclude',
        reasonCode: 'other',
        note: 'Known sandbox entry',
      }).success,
    ).toBe(true);
  });
});

