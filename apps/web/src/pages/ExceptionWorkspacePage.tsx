import {
  orgCurrentResponseSchema,
  type MatchGroupMemberResponse,
  type WorkflowAction,
} from '@reconly/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Badge,
  Button,
  DataTable,
  Money,
  PageHeader,
  Panel,
  Skeleton,
  StatusDot,
  type DataTableColumn,
} from '../components/ui';
import { useAuth } from '../features/auth/AuthProvider';
import { Can } from '../features/auth/permissions';
import { formatTimestamp } from '../features/imports/formatters';
import { AssistantPanel } from '../features/exceptions/AssistantPanel';
import { ExceptionActionDialogs } from '../features/exceptions/ExceptionActionDialogs';
import { getExceptionDetail, listAssignees } from '../features/exceptions/api';
import {
  DECISION_ACTION_LABELS,
  DECISION_KIND_LABELS,
  EXCEPTION_STATUS_META,
  SEVERITY_META,
  WORKFLOW_ACTION_META,
  buildExceptionTimeline,
  formatSignedMinorText,
  getReasonLabel,
} from '../features/exceptions/labels';
import { useOrg } from '../features/orgs/OrgContext';
import {
  explainMatchGroupEvidence,
  extractCandidateScores,
  formatBasisPointsPercent,
  getRuleLabel,
} from '../features/recon/evidence';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { ApiError, apiFetch } from '../lib/api';
import { getOutcomeMeta, type ReconciliationOutcome } from '../lib/outcomes';
import { queryKeys } from '../lib/queryKeys';

export function ExceptionWorkspacePage() {
  const { exceptionId = '' } = useParams<{ exceptionId: string }>();
  const { orgId, orgName } = useOrg();
  const { user } = useAuth();
  const [activeAction, setActiveAction] = useState<WorkflowAction | null>(null);
  const [initialNote, setInitialNote] = useState<string | undefined>(undefined);
  const [highlightedTxId, setHighlightedTxId] = useState<string | null>(null);
  const relatedRecordsRef = useRef<HTMLDivElement | null>(null);
  useDocumentTitle('Exception workspace', orgName);

  const handleHighlightTransaction = (transactionId: string) => {
    setHighlightedTxId(transactionId);
    const container = relatedRecordsRef.current;
    if (container && typeof container.scrollIntoView === 'function') {
      const reduced =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      container.scrollIntoView({
        behavior: reduced ? 'auto' : 'smooth',
        block: 'nearest',
      });
    }
  };

  const orgDetailQuery = useQuery({
    queryKey: queryKeys.orgDetail(orgId),
    queryFn: () => apiFetch(`/orgs/${orgId}`, { schema: orgCurrentResponseSchema }),
    staleTime: 60_000,
  });
  const defaultCurrency = orgDetailQuery.data?.organization.defaultCurrency ?? 'INR';
  const timezone = orgDetailQuery.data?.organization.timezone ?? 'Asia/Kolkata';

  const detailQuery = useQuery({
    queryKey: queryKeys.exceptionDetail(orgId, exceptionId),
    queryFn: () => getExceptionDetail(orgId, exceptionId),
    enabled: Boolean(exceptionId),
  });

  const assigneesQuery = useQuery({
    queryKey: queryKeys.assignees(orgId),
    queryFn: () => listAssignees(orgId),
  });

  const actorNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of assigneesQuery.data?.items ?? []) {
      map.set(m.id, m.displayName);
    }
    if (detailQuery.data?.exception.assignee) {
      map.set(
        detailQuery.data.exception.assignee.id,
        detailQuery.data.exception.assignee.displayName,
      );
    }
    for (const d of detailQuery.data?.decisions ?? []) {
      map.set(d.actor.id, d.actor.displayName);
    }
    if (user) {
      map.set(user.id, user.displayName);
    }
    return map;
  }, [assigneesQuery.data, detailQuery.data, user]);

  const resolveActorName = (actorId: string | null) => {
    if (!actorId) return 'System';
    return actorNameMap.get(actorId) ?? actorId.slice(0, 8);
  };

  if (detailQuery.isLoading) {
    return (
      <div className="flex flex-col gap-5">
        <Skeleton className="h-8 w-64" />
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <div className="flex flex-col gap-4 lg:col-span-2">
            <Skeleton className="h-36 w-full rounded-[var(--radius-lg)]" />
            <Skeleton className="h-64 w-full rounded-[var(--radius-lg)]" />
          </div>
          <Skeleton className="h-96 w-full rounded-[var(--radius-lg)]" />
        </div>
      </div>
    );
  }

  if (detailQuery.isError || !detailQuery.data) {
    const err = detailQuery.error;
    return (
      <div className="flex flex-col gap-4">
        <Link
          to={`/orgs/${orgId}/exceptions`}
          className="inline-flex items-center gap-1.5 text-[13px] font-medium text-text-secondary hover:text-text-primary"
        >
          <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
          Back to exceptions
        </Link>
        <Panel>
          <div role="alert" className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <StatusDot variant="danger" />
              <span className="text-[14px] font-semibold text-text-primary">
                {err instanceof ApiError && err.status === 404
                  ? 'Exception not found'
                  : 'Could not load exception'}
              </span>
            </div>
            {err instanceof ApiError && (
              <p className="font-mono text-[12px] text-text-secondary">
                {err.code} · request_id: {err.requestId}
              </p>
            )}
            <div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void detailQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          </div>
        </Panel>
      </div>
    );
  }

  const detail = detailQuery.data;
  const ex = detail.exception;
  const group = detail.group;
  const available = detail.availableActions ?? [];
  const pendingDecision = detail.pendingDecision ?? null;
  const decisions = detail.decisions ?? [];
  const primaryCurrency = group.members[0]?.currency ?? defaultCurrency;

  const outcomeMeta = getOutcomeMeta(ex.outcome as ReconciliationOutcome);
  const severityMeta = SEVERITY_META[ex.severity];
  const statusMeta = EXCEPTION_STATUS_META[ex.status];

  const scoreMap = extractCandidateScores(group.evidence);
  const hasCandidateScores = scoreMap.size > 0;
  const evidenceLines = explainMatchGroupEvidence(group);
  const timeline = buildExceptionTimeline(detail.events, resolveActorName);

  const memberColumns: DataTableColumn<MatchGroupMemberResponse>[] = [
    {
      key: 'role',
      header: 'Role',
      render: (m) => <span className="capitalize text-text-primary">{m.role}</span>,
    },
    {
      key: 'source',
      header: 'Source',
      render: (m) => <span className="text-text-primary">{m.sourceName}</span>,
    },
    {
      key: 'kind',
      header: 'Kind',
      render: (m) => <span className="text-text-secondary">{m.kind}</span>,
    },
    {
      key: 'direction',
      header: 'Direction',
      render: (m) => <span className="capitalize text-text-secondary">{m.direction}</span>,
    },
    {
      key: 'reference',
      header: 'Reference',
      render: (m) => (
        <span className="font-mono text-[12px] text-text-primary">
          {m.reference ?? '—'}
        </span>
      ),
    },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right',
      render: (m) => <Money amountMinor={m.amountMinor} currency={m.currency} />,
    },
    {
      key: 'valueDate',
      header: 'Value date',
      render: (m) => <span className="tabular-nums text-text-secondary">{m.valueDate}</span>,
    },
    ...(hasCandidateScores
      ? [
        {
          key: 'score',
          header: 'Candidate score',
          align: 'right' as const,
          render: (m: MatchGroupMemberResponse) => {
            const info = scoreMap.get(m.transactionId);
            if (!info) return <span className="text-text-tertiary">—</span>;
            return (
              <span className="tabular-nums text-[12px] text-text-secondary">
                {formatBasisPointsPercent(info.totalScore)} (amt{' '}
                {formatBasisPointsPercent(info.amountScore)}, date{' '}
                {formatBasisPointsPercent(info.dateScore)}
                {info.referenceScore !== undefined
                  ? `, ref ${formatBasisPointsPercent(info.referenceScore)}`
                  : ''}
                )
              </span>
            );
          },
        },
      ]
      : []),
  ];

  // Collapse assign/unassign into one button if both are present.
  const actionButtons = available.filter((action, idx, arr) => {
    if (action === 'unassign' && arr.includes('assign')) return false;
    return true;
  });

  const isProposerViewingPending =
    ex.status === 'pending_approval' &&
    pendingDecision !== null &&
    user !== null &&
    pendingDecision.actor.id === user.id;

  const latestResolutionDecision = decisions.find(
    (d) => d.kind === 'approval' || d.kind === 'direct',
  );

  return (
    <div className="flex flex-col gap-5">
      <div>
        <Link
          to={`/orgs/${orgId}/exceptions`}
          className="inline-flex items-center gap-1.5 text-[13px] font-medium text-text-secondary hover:text-text-primary"
        >
          <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
          Exceptions
        </Link>
      </div>

      <PageHeader
        title={`Exception ${ex.id.slice(0, 8)}`}
        description={`Opened ${ex.openedAsOf} · Age ${ex.ageDays} ${ex.ageDays === 1 ? 'day' : 'days'} · Version v${ex.version}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={severityMeta.variant} dot>
              {severityMeta.label}
            </Badge>
            <Badge variant={outcomeMeta.variant} dot>
              {outcomeMeta.label}
            </Badge>
            <Badge variant={statusMeta.variant} dot>
              {statusMeta.label}
            </Badge>
            <span className="text-[12px] text-text-secondary">
              Assignee:{' '}
              <span className="font-medium text-text-primary">
                {ex.assignee ? ex.assignee.displayName : 'Unassigned'}
              </span>
            </span>
          </div>
        }
      />

      {/* Resolved banner */}
      {ex.status === 'resolved' && (
        <Panel>
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <StatusDot variant="success" />
              <span className="text-[13px] font-semibold text-text-primary">
                {ex.resolutionKind === 'human'
                  ? `Resolved by ${latestResolutionDecision?.actor.displayName ?? 'analyst'}`
                  : ex.resolutionKind === 'auto_resolved_by_match'
                    ? 'Auto-resolved by match'
                    : 'Superseded by a later reconciliation run'}
              </span>
            </div>
            <p className="text-[13px] text-text-secondary">
              {ex.resolutionAction && (
                <span className="font-medium text-text-primary">
                  {DECISION_ACTION_LABELS[ex.resolutionAction]}
                </span>
              )}
              {ex.resolutionReason && <> — {getReasonLabel(ex.resolutionReason)}</>}
              {ex.resolvedAt && <> · {formatTimestamp(ex.resolvedAt, timezone)}</>}
            </p>
          </div>
        </Panel>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {/* Left column */}
        <div className="flex flex-col gap-5 lg:col-span-2">
          <Panel title="Expected versus observed">
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <div>
                <div className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                  Expected
                </div>
                <div className="mt-1 text-[15px] font-semibold">
                  <Money amountMinor={group.expectedMinor} currency={primaryCurrency} />
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                  Observed
                </div>
                <div className="mt-1 text-[15px] font-semibold">
                  <Money amountMinor={group.observedMinor} currency={primaryCurrency} />
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                  Difference
                </div>
                <div
                  className={
                    group.diffMinor.startsWith('-')
                      ? 'mt-1 text-[15px] font-semibold tabular-nums text-danger'
                      : 'mt-1 text-[15px] font-semibold tabular-nums text-text-primary'
                  }
                >
                  {formatSignedMinorText(group.diffMinor, primaryCurrency)}
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                  Currency
                </div>
                <div className="mt-1 font-mono text-[14px] text-text-primary">
                  {primaryCurrency}
                </div>
              </div>
            </div>
          </Panel>

          <div ref={relatedRecordsRef}>
            <Panel title={`Related records (${group.members.length})`}>
              <DataTable
                columns={memberColumns}
                data={group.members}
                rowKey={(m) => `${m.transactionId}-${m.role}`}
                rowClassName={(m) =>
                  m.transactionId === highlightedTxId
                    ? 'bg-accent-subtle ring-1 ring-inset ring-accent'
                    : undefined
                }
                ariaLabel="Related records"
              />
            </Panel>
          </div>

          <Panel title="Rule explanation">
            <div className="flex flex-col gap-3">
              <div className="text-[12px] text-text-secondary">
                Stage {group.stage} ·{' '}
                <span className="font-medium text-text-primary">
                  {getRuleLabel(group.ruleId)}
                </span>
              </div>
              <ul className="flex list-disc flex-col gap-1 pl-4 text-[13px] text-text-primary">
                {evidenceLines.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
              <details className="rounded-[var(--radius-md)] border border-border bg-surface-subtle px-3 py-2">
                <summary className="cursor-pointer text-[12px] font-medium text-text-secondary">
                  Raw evidence
                </summary>
                <pre className="mt-2 overflow-x-auto font-mono text-[11px] text-text-secondary">
                  {JSON.stringify(group.evidence, null, 2)}
                </pre>
              </details>
            </div>
          </Panel>
        </div>

        {/* Right column */}
        <div className="flex flex-col gap-5">
          {ex.status === 'pending_approval' && pendingDecision && (
            <Panel title="Pending decision">
              <div className="flex flex-col gap-2 text-[13px]">
                <div className="flex items-center justify-between">
                  <span className="text-text-secondary">Proposed by</span>
                  <span className="font-medium text-text-primary">
                    {pendingDecision.actor.displayName}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-text-secondary">Action</span>
                  <span className="font-medium text-text-primary">
                    {DECISION_ACTION_LABELS[pendingDecision.action]}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-text-secondary">Reason</span>
                  <span className="text-text-primary">
                    {getReasonLabel(pendingDecision.reasonCode)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-text-secondary">Basis vs threshold</span>
                  <span className="tabular-nums text-text-primary">
                    <Money amountMinor={pendingDecision.basisMinor} currency={primaryCurrency} />{' '}
                    /{' '}
                    {pendingDecision.thresholdMinor !== null ? (
                      <Money
                        amountMinor={pendingDecision.thresholdMinor}
                        currency={primaryCurrency}
                      />
                    ) : (
                      '—'
                    )}
                  </span>
                </div>
                {pendingDecision.note && (
                  <div className="mt-1 rounded-[var(--radius-md)] border border-border bg-surface-subtle p-2.5 text-[12px] whitespace-pre-wrap text-text-primary">
                    {pendingDecision.note}
                  </div>
                )}
                <p className="mt-1 text-[12px] text-text-secondary">
                  A different user must approve or reject this proposal.
                </p>
              </div>
            </Panel>
          )}

          <Panel title="Actions">
            {actionButtons.length > 0 ? (
              <div className="flex flex-col gap-2.5">
                {actionButtons.map((action) => {
                  const meta = WORKFLOW_ACTION_META[action];
                  return (
                    <div
                      key={action}
                      className="flex items-start justify-between gap-3 rounded-[var(--radius-md)] border border-border px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-text-primary">
                          {meta.label}
                        </div>
                        <div className="text-[12px] text-text-secondary">
                          {meta.description}
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant={meta.variant}
                        size="sm"
                        className="shrink-0"
                        onClick={() => setActiveAction(action)}
                      >
                        {meta.label}
                      </Button>
                    </div>
                  );
                })}
                {isProposerViewingPending && (
                  <p className="text-[12px] text-text-secondary">
                    You proposed this resolution, so another reviewer must decide it.
                  </p>
                )}
              </div>
            ) : (
              <p className="text-[13px] text-text-secondary">
                {isProposerViewingPending
                  ? 'You proposed this resolution, so another reviewer must decide it.'
                  : 'No workflow actions are available for your role in the current state.'}
              </p>
            )}
          </Panel>

          <Can action="ai.use">
            <AssistantPanel
              orgId={orgId}
              exceptionId={ex.id}
              members={group.members}
              onHighlightTransaction={handleHighlightTransaction}
              onUseDraftNote={(noteText) => {
                setInitialNote(noteText);
                setActiveAction('note');
              }}
            />
          </Can>

          <Panel title={`Decisions history (${decisions.length})`}>
            {decisions.length === 0 ? (
              <p className="text-[13px] text-text-tertiary">No decisions recorded yet.</p>
            ) : (
              <ul className="flex flex-col gap-3">
                {decisions.map((d) => (
                  <li
                    key={d.id}
                    className="border-b border-border pb-2.5 last:border-b-0 last:pb-0"
                  >
                    <div className="flex items-center justify-between gap-2 text-[12px]">
                      <span className="font-semibold text-text-primary">
                        {DECISION_KIND_LABELS[d.kind]} · {DECISION_ACTION_LABELS[d.action]}
                      </span>
                      <span className="tabular-nums text-text-tertiary">
                        {formatTimestamp(d.createdAt, timezone)}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[12px] text-text-secondary">
                      {getReasonLabel(d.reasonCode)} · {d.actor.displayName}
                    </div>
                    {d.note && (
                      <p className="mt-1 rounded-[var(--radius-sm)] bg-surface-subtle px-2 py-1 text-[12px] whitespace-pre-wrap text-text-primary">
                        {d.note}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title={`Timeline (${timeline.length})`}>
            {timeline.length === 0 ? (
              <p className="text-[13px] text-text-tertiary">No events recorded yet.</p>
            ) : (
              <ol className="flex flex-col gap-3">
                {timeline.map((step) => (
                  <li
                    key={step.id}
                    className="border-b border-border pb-2.5 last:border-b-0 last:pb-0"
                  >
                    <div className="flex items-center justify-between gap-2 text-[12px]">
                      <span className="font-semibold text-text-primary">{step.title}</span>
                      <span className="tabular-nums text-text-tertiary">
                        {formatTimestamp(step.createdAt, timezone)}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[12px] text-text-secondary">{step.description}</p>
                    {step.note && (
                      <p className="mt-1 rounded-[var(--radius-sm)] bg-surface-subtle px-2 py-1 text-[12px] whitespace-pre-wrap text-text-primary">
                        {step.note}
                      </p>
                    )}
                    {step.linkedExceptionIds && step.linkedExceptionIds.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-2 text-[12px]">
                        {step.linkedExceptionIds.map((linkedId) => (
                          <Link
                            key={linkedId}
                            to={`/orgs/${orgId}/exceptions/${linkedId}`}
                            className="font-mono text-accent hover:underline"
                          >
                            {linkedId.slice(0, 8)}
                          </Link>
                        ))}
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </Panel>
        </div>
      </div>

      <ExceptionActionDialogs
        orgId={orgId}
        currency={primaryCurrency}
        detail={detail}
        activeAction={activeAction}
        initialNote={initialNote}
        onClose={() => {
          setActiveAction(null);
          setInitialNote(undefined);
        }}
      />
    </div>
  );
}
