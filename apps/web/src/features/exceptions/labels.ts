import {
  formatMinorUnits,
  type DecisionAction,
  type DecisionKind,
  type ExceptionEvent,
  type ExceptionSeverity,
  type ExceptionStatus,
  type ExcludeReasonCode,
  type ResolveReasonCode,
  type WorkflowAction,
} from '@reconly/shared';
import type { BadgeVariant } from '../../components/ui/Badge';
import { getOutcomeMeta, type ReconciliationOutcome } from '../../lib/outcomes';

export const SEVERITY_META: Record<
  ExceptionSeverity,
  { label: string; variant: BadgeVariant }
> = {
  low: { label: 'Low', variant: 'neutral' },
  medium: { label: 'Medium', variant: 'warning' },
  high: { label: 'High', variant: 'danger' },
};

export const EXCEPTION_STATUS_META: Record<
  ExceptionStatus,
  { label: string; variant: BadgeVariant }
> = {
  open: { label: 'Open', variant: 'warning' },
  in_investigation: { label: 'In investigation', variant: 'info' },
  resolution_proposed: { label: 'Resolution proposed', variant: 'info' },
  pending_approval: { label: 'Pending approval', variant: 'warning' },
  resolved: { label: 'Resolved', variant: 'success' },
};

export const RESOLVE_REASON_LABELS: Record<ResolveReasonCode, string> = {
  fee_explained: 'Fee or tax explained',
  timing_difference_settled: 'Timing difference settled',
  bank_error_corrected: 'Bank error corrected',
  gateway_error_corrected: 'Gateway error corrected',
  duplicate_confirmed: 'Duplicate confirmed',
  refund_processed: 'Refund processed',
  other: 'Other (explain in note)',
};

export const EXCLUDE_REASON_LABELS: Record<ExcludeReasonCode, string> = {
  test_transaction: 'Test transaction',
  out_of_scope: 'Out of scope',
  known_adjustment: 'Known adjustment',
  duplicate_source_data: 'Duplicate source data',
  other: 'Other (explain in note)',
};

export function getReasonLabel(code: string): string {
  if (code in RESOLVE_REASON_LABELS) {
    return RESOLVE_REASON_LABELS[code as ResolveReasonCode];
  }
  if (code in EXCLUDE_REASON_LABELS) {
    return EXCLUDE_REASON_LABELS[code as ExcludeReasonCode];
  }
  return code;
}

export const DECISION_KIND_LABELS: Record<DecisionKind, string> = {
  proposal: 'Proposal',
  approval: 'Approval',
  rejection: 'Rejection',
  direct: 'Direct resolution',
};

export const DECISION_ACTION_LABELS: Record<DecisionAction, string> = {
  resolve: 'Resolve',
  exclude: 'Exclude',
};

export const WORKFLOW_ACTION_META: Record<
  WorkflowAction,
  { label: string; description: string; variant: 'primary' | 'secondary' | 'danger' }
> = {
  assign: {
    label: 'Assign',
    description: 'Assign this exception to an analyst or admin for investigation.',
    variant: 'secondary',
  },
  unassign: {
    label: 'Assign / Unassign',
    description: 'Reassign this exception or clear the current owner.',
    variant: 'secondary',
  },
  start: {
    label: 'Start investigation',
    description: 'Move this exception from open to in investigation.',
    variant: 'secondary',
  },
  note: {
    label: 'Add note',
    description: 'Record investigation findings on the exception timeline.',
    variant: 'secondary',
  },
  propose_resolve: {
    label: 'Propose resolution',
    description: 'Mark this discrepancy as resolved with a documented reason.',
    variant: 'primary',
  },
  propose_exclude: {
    label: 'Propose exclusion',
    description: 'Exclude this exception from reconciliation (marks outcome as excluded).',
    variant: 'secondary',
  },
  approve: {
    label: 'Approve',
    description: 'Approve the pending proposal and resolve this exception.',
    variant: 'primary',
  },
  reject: {
    label: 'Reject',
    description: 'Return this exception to investigation with a required reason.',
    variant: 'danger',
  },
  reopen: {
    label: 'Reopen',
    description: 'Reopen this human-resolved exception back to open.',
    variant: 'secondary',
  },
};

export function formatSignedMinorText(amountMinor: string, currency: string): string {
  const val = BigInt(amountMinor);
  if (val > 0n) {
    return `+${formatMinorUnits(amountMinor, currency, 'en-IN')}`;
  }
  if (val < 0n) {
    return formatMinorUnits(amountMinor, currency, 'en-IN').replace('-', '−');
  }
  return formatMinorUnits('0', currency, 'en-IN');
}

export interface TimelineStep {
  id: string;
  title: string;
  description: string;
  note?: string;
  actorId: string | null;
  createdAt: string;
  linkedExceptionIds?: string[];
}

function safeOutcomeLabel(raw: unknown): string {
  if (typeof raw !== 'string') return 'Unknown';
  const meta = getOutcomeMeta(raw as ReconciliationOutcome);
  return meta ? meta.label : raw;
}

export function buildExceptionTimeline(
  events: ExceptionEvent[],
  resolveActorName: (actorId: string | null) => string,
): TimelineStep[] {
  const steps: TimelineStep[] = [];
  const consumedIndices = new Set<number>();

  for (let i = 0; i < events.length; i++) {
    if (consumedIndices.has(i)) continue;
    const ev = events[i]!;
    const body = ev.body ?? {};
    const actor = resolveActorName(ev.actorId);

    // Merge approved + resolved/excluded sharing the same decisionId into one step.
    if (ev.type === 'approved' || ev.type === 'resolved' || ev.type === 'excluded') {
      const decisionId = typeof body.decisionId === 'string' ? body.decisionId : null;
      if (decisionId) {
        const partnerIdx = events.findIndex((other, idx) => {
          if (idx <= i || consumedIndices.has(idx)) return false;
          const otherDecisionId =
            typeof other.body?.decisionId === 'string' ? other.body.decisionId : null;
          if (otherDecisionId !== decisionId) return false;
          if (ev.type === 'approved') {
            return other.type === 'resolved' || other.type === 'excluded';
          }
          return other.type === 'approved';
        });

        if (partnerIdx !== -1) {
          consumedIndices.add(partnerIdx);
          const partner = events[partnerIdx]!;
          const approvedEv = ev.type === 'approved' ? ev : partner;
          const approvedBody = approvedEv.body ?? {};
          const action = approvedBody.action === 'exclude' ? 'excluded' : 'resolved';
          const reasonCode =
            typeof approvedBody.reasonCode === 'string'
              ? getReasonLabel(approvedBody.reasonCode)
              : '';
          const note =
            typeof approvedBody.note === 'string' && approvedBody.note.length > 0
              ? approvedBody.note
              : undefined;

          steps.push({
            id: `${ev.id}-${partner.id}`,
            title: action === 'excluded' ? 'Approved and excluded' : 'Approved and resolved',
            description: `${resolveActorName(approvedEv.actorId)} approved (${reasonCode}).`,
            note,
            actorId: approvedEv.actorId,
            createdAt: ev.createdAt,
          });
          continue;
        }
      }
    }

    switch (ev.type) {
      case 'opened':
        steps.push({
          id: ev.id,
          title: 'Exception opened',
          description: `Opened with outcome ${safeOutcomeLabel(body.outcome)} (${String(body.severity ?? 'low')} severity).`,
          actorId: ev.actorId,
          createdAt: ev.createdAt,
        });
        break;
      case 'relinked':
        steps.push({
          id: ev.id,
          title: 'Relinked to new run',
          description: 'Updated match group link from the latest reconciliation run.',
          actorId: ev.actorId,
          createdAt: ev.createdAt,
        });
        break;
      case 'outcome_changed':
        steps.push({
          id: ev.id,
          title: 'Outcome changed',
          description: `Changed from ${safeOutcomeLabel(body.oldOutcome)} to ${safeOutcomeLabel(body.newOutcome)}.`,
          actorId: ev.actorId,
          createdAt: ev.createdAt,
        });
        break;
      case 'severity_changed':
        steps.push({
          id: ev.id,
          title: 'Severity changed',
          description: `Changed from ${String(body.oldSeverity ?? 'unknown')} to ${String(body.newSeverity ?? 'unknown')}.`,
          actorId: ev.actorId,
          createdAt: ev.createdAt,
        });
        break;
      case 'auto_resolved_by_match':
        steps.push({
          id: ev.id,
          title: 'Auto-resolved by match',
          description: 'All member transactions matched in a later reconciliation run.',
          actorId: ev.actorId,
          createdAt: ev.createdAt,
        });
        break;
      case 'superseded_by_run': {
        const linked = Array.isArray(body.newExceptionIds)
          ? body.newExceptionIds.filter((id): id is string => typeof id === 'string')
          : [];
        steps.push({
          id: ev.id,
          title: 'Superseded by run',
          description: 'Transactions moved into new exception groups in a later run.',
          actorId: ev.actorId,
          createdAt: ev.createdAt,
          linkedExceptionIds: linked,
        });
        break;
      }
      case 'started':
        steps.push({
          id: ev.id,
          title: 'Investigation started',
          description: `${actor} started investigating this exception.`,
          actorId: ev.actorId,
          createdAt: ev.createdAt,
        });
        break;
      case 'assigned':
        steps.push({
          id: ev.id,
          title: 'Assigned',
          description: `${actor} assigned this exception to ${resolveActorName(typeof body.assigneeId === 'string' ? body.assigneeId : null)}.`,
          actorId: ev.actorId,
          createdAt: ev.createdAt,
        });
        break;
      case 'unassigned':
        steps.push({
          id: ev.id,
          title: 'Unassigned',
          description: `${actor} cleared the assignee.`,
          actorId: ev.actorId,
          createdAt: ev.createdAt,
        });
        break;
      case 'note_added':
        steps.push({
          id: ev.id,
          title: 'Note added',
          description: `${actor} added a note.`,
          note: typeof body.note === 'string' ? body.note : '',
          actorId: ev.actorId,
          createdAt: ev.createdAt,
        });
        break;
      case 'proposed': {
        const actionLabel = body.action === 'exclude' ? 'exclusion' : 'resolution';
        const reason =
          typeof body.reasonCode === 'string' ? getReasonLabel(body.reasonCode) : '';
        const needsApproval = body.requiresApproval === true;
        steps.push({
          id: ev.id,
          title: `Proposed ${actionLabel}`,
          description: `${actor} proposed ${actionLabel} (${reason})${needsApproval ? ' — awaiting approval' : ''}.`,
          note: typeof body.note === 'string' && body.note.length > 0 ? body.note : undefined,
          actorId: ev.actorId,
          createdAt: ev.createdAt,
        });
        break;
      }
      case 'approved':
        steps.push({
          id: ev.id,
          title: 'Approved',
          description: `${actor} approved the proposal.`,
          note: typeof body.note === 'string' && body.note.length > 0 ? body.note : undefined,
          actorId: ev.actorId,
          createdAt: ev.createdAt,
        });
        break;
      case 'rejected':
        steps.push({
          id: ev.id,
          title: 'Rejected',
          description: `${actor} rejected the proposal and returned it to investigation.`,
          note: typeof body.reason === 'string' ? body.reason : undefined,
          actorId: ev.actorId,
          createdAt: ev.createdAt,
        });
        break;
      case 'resolved':
        steps.push({
          id: ev.id,
          title: 'Resolved',
          description: `${actor} resolved this exception (${typeof body.reasonCode === 'string' ? getReasonLabel(body.reasonCode) : ''}).`,
          note: typeof body.note === 'string' && body.note.length > 0 ? body.note : undefined,
          actorId: ev.actorId,
          createdAt: ev.createdAt,
        });
        break;
      case 'excluded':
        steps.push({
          id: ev.id,
          title: 'Excluded',
          description: `${actor} excluded this exception (${typeof body.reasonCode === 'string' ? getReasonLabel(body.reasonCode) : ''}).`,
          note: typeof body.note === 'string' && body.note.length > 0 ? body.note : undefined,
          actorId: ev.actorId,
          createdAt: ev.createdAt,
        });
        break;
      case 'reopened':
        steps.push({
          id: ev.id,
          title: 'Reopened',
          description: `${actor} reopened this exception.`,
          note: typeof body.reason === 'string' ? body.reason : undefined,
          actorId: ev.actorId,
          createdAt: ev.createdAt,
        });
        break;
      default:
        steps.push({
          id: ev.id,
          title: ev.type,
          description: `Recorded by ${actor}.`,
          actorId: ev.actorId,
          createdAt: ev.createdAt,
        });
    }
  }

  return steps;
}

