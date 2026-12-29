import type {
  AiInvestigateResponse,
  AiMessageItem,
  AiResolvedCitation,
  MatchGroupMemberResponse,
} from '@reconly/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  Button,
  Panel,
  Skeleton,
  StatusDot,
  Textarea,
  useToast,
} from '../../components/ui';
import { ApiError, NetworkError } from '../../lib/api';
import { queryKeys } from '../../lib/queryKeys';
import { Can } from '../auth/permissions';
import { listAiMessages, sendAiMessage } from './aiApi';

const SUGGESTED_QUESTIONS = [
  'Why was this flagged?',
  'What should I check next?',
  'Draft an investigation note',
] as const;

const TOOL_LABELS: Record<string, string> = {
  get_exception_details: 'Exception',
  get_related_transactions: 'Transactions',
  get_matching_rule_explanation: 'Rules',
  get_reconciliation_run_summary: 'Run',
  search_transactions: 'Search',
  get_source_import_summary: 'Import',
};

const LIKELIHOOD_DOT: Record<'low' | 'medium' | 'high', 'neutral' | 'warning' | 'danger'> = {
  low: 'neutral',
  medium: 'warning',
  high: 'danger',
};

function formatResolvedValue(val: unknown): string {
  if (val === null || val === undefined) return '—';
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return String(val);
  }
  return JSON.stringify(val);
}

function findMatchingTransactionId(
  citation: AiResolvedCitation,
  structured: AiInvestigateResponse,
  members: MatchGroupMemberResponse[],
): string | null {
  const match = /^data\.transactions\[(\d+)\](?:\.|$)/.exec(citation.field);
  if (!match) return null;
  const txIndex = Number(match[1]);
  // Check if another resolved citation on the same tool_call_id gives the id, or fallback to member by index
  const idCitation = structured.resolved_citations.find(
    (c) =>
      c.tool_call_id === citation.tool_call_id &&
      c.field === `data.transactions[${txIndex}].id` &&
      typeof c.value === 'string',
  );
  if (idCitation && typeof idCitation.value === 'string') {
    return idCitation.value;
  }
  return members[txIndex]?.transactionId ?? null;
}

export interface AssistantPanelProps {
  orgId: string;
  exceptionId: string;
  members: MatchGroupMemberResponse[];
  onHighlightTransaction: (transactionId: string) => void;
  onUseDraftNote: (noteText: string) => void;
}

export function AssistantPanel({
  orgId,
  exceptionId,
  members,
  onHighlightTransaction,
  onUseDraftNote,
}: AssistantPanelProps) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [question, setQuestion] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [lastSubmittedQuestion, setLastSubmittedQuestion] = useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const [earlierItems, setEarlierItems] = useState<AiMessageItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [sendError, setSendError] = useState<{
    message: string;
    requestId?: string;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const historyQuery = useQuery({
    queryKey: queryKeys.aiMessages(orgId, exceptionId),
    queryFn: () => listAiMessages(orgId, exceptionId, { limit: 50 }),
    enabled: Boolean(orgId && exceptionId),
  });

  useEffect(() => {
    setEarlierItems([]);
    setNextCursor(historyQuery.data?.nextCursor ?? null);
  }, [historyQuery.data]);

  const allMessages = useMemo(() => {
    const base = historyQuery.data?.items ?? [];
    if (earlierItems.length === 0) return base;
    const seen = new Set(base.map((m) => m.id));
    return [...earlierItems.filter((m) => !seen.has(m.id)), ...base];
  }, [earlierItems, historyQuery.data]);

  const askMutation = useMutation({
    mutationFn: async (vars: { q: string; key: string }) => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      setElapsedSeconds(0);
      setSendError(null);
      return sendAiMessage(
        orgId,
        exceptionId,
        {
          question: vars.q,
          sessionId: historyQuery.data?.sessionId ?? undefined,
        },
        {
          idempotencyKey: vars.key,
          signal: ac.signal,
          onWorking: (sec) => setElapsedSeconds(sec),
        },
      );
    },
    onSuccess: async () => {
      setQuestion('');
      setLastSubmittedQuestion(null);
      setIdempotencyKey(crypto.randomUUID());
      await queryClient.invalidateQueries({
        queryKey: queryKeys.aiMessages(orgId, exceptionId),
      });
    },
    onError: (err) => {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      if (err instanceof ApiError) {
        if (err.status === 503 || err.code === 'ai_unavailable') {
          setSendError({
            message: 'The assistant is unavailable right now. Everything else keeps working.',
            requestId: err.requestId,
          });
        } else {
          setSendError({
            message: err.detail || err.title,
            requestId: err.requestId,
          });
        }
      } else if (err instanceof NetworkError) {
        setSendError({ message: err.message });
      } else {
        setSendError({ message: 'Could not reach the assistant.' });
      }
      void queryClient.invalidateQueries({
        queryKey: queryKeys.aiMessages(orgId, exceptionId),
      });
    },
  });

  const handleSubmit = (rawText?: string) => {
    const trimmed = (rawText ?? question).trim();
    if (!trimmed || askMutation.isPending) return;

    let key = idempotencyKey;
    if (lastSubmittedQuestion !== trimmed) {
      key = crypto.randomUUID();
      setIdempotencyKey(key);
      setLastSubmittedQuestion(trimmed);
    }
    if (rawText !== undefined) {
      setQuestion(rawText);
    }
    askMutation.mutate({ q: trimmed, key });
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handleLoadEarlier = async () => {
    if (!nextCursor || loadingEarlier) return;
    setLoadingEarlier(true);
    try {
      const page = await listAiMessages(orgId, exceptionId, {
        cursor: nextCursor,
        limit: 50,
      });
      setEarlierItems((prev) => [...prev, ...page.items]);
      setNextCursor(page.nextCursor);
    } finally {
      setLoadingEarlier(false);
    }
  };

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      toast({ title: `${label} copied`, variant: 'info' });
    } catch {
      toast({ title: 'Copy failed', variant: 'danger' });
    }
  };

  return (
    <Panel
      title="AI suggestion"
      description="Suggestions only. A person decides."
    >
      <div className="flex flex-col gap-4">
        {/* History / Empty state */}
        {historyQuery.isLoading ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-20 w-full" />
          </div>
        ) : historyQuery.isError ? (
          <div role="alert" className="rounded-[var(--radius-md)] border border-border p-3 text-[12px]">
            <div className="flex items-center gap-1.5 font-medium text-text-primary">
              <StatusDot variant="danger" />
              <span>Could not load assistant history</span>
            </div>
            {historyQuery.error instanceof ApiError && (
              <p className="mt-1 font-mono text-[11px] text-text-secondary">
                request_id: {historyQuery.error.requestId}
              </p>
            )}
          </div>
        ) : allMessages.length === 0 && !askMutation.isPending ? (
          <div className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-border bg-surface-subtle p-3">
            <p className="text-[12px] text-text-secondary">
              Ask a question about this exception. Answers cite stored records and rule evidence only.
            </p>
            <div className="flex flex-wrap gap-1.5">
              {SUGGESTED_QUESTIONS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => handleSubmit(q)}
                  className="rounded-[var(--radius-sm)] border border-border bg-surface px-2.5 py-1 text-left text-[12px] text-text-primary transition-colors duration-150 hover:border-border-strong hover:bg-surface-subtle"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {nextCursor && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void handleLoadEarlier()}
                disabled={loadingEarlier}
              >
                {loadingEarlier ? 'Loading…' : 'Show earlier'}
              </Button>
            )}

            {allMessages.map((msg) => {
              if (msg.role === 'user') {
                return (
                  <div
                    key={msg.id}
                    className="rounded-[var(--radius-md)] border border-border bg-surface-subtle px-3 py-2 text-[13px] whitespace-pre-wrap text-text-primary"
                  >
                    <div className="mb-0.5 text-[11px] font-medium uppercase tracking-wider text-text-tertiary">
                      Question
                    </div>
                    {msg.content}
                  </div>
                );
              }

              const s = msg.structured;
              const isInsufficient =
                msg.status === 'failed' || !s || s.status === 'insufficient_evidence';
              const limitations = s?.answer.limitations ?? [];

              if (isInsufficient) {
                return (
                  <div
                    key={msg.id}
                    className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-border p-3 text-[13px]"
                  >
                    <div className="flex items-center gap-2 font-medium text-text-primary">
                      <StatusDot variant="warning" />
                      <span>
                        The assistant could not support an answer with the evidence available.
                      </span>
                    </div>
                    {limitations.length > 0 && (
                      <ul className="list-disc pl-4 text-[12px] text-text-secondary">
                        {limitations.map((lim, i) => (
                          <li key={i} className="whitespace-pre-wrap">
                            {lim}
                          </li>
                        ))}
                      </ul>
                    )}
                    {msg.model && (
                      <div className="text-[11px] tabular-nums text-text-tertiary">
                        {msg.model}
                        {msg.promptVersion ? ` · ${msg.promptVersion}` : ''}
                      </div>
                    )}
                  </div>
                );
              }

              const ans = s.answer;
              const totalTokens =
                (msg.inputTokens ?? s.usage.input_tokens) +
                (msg.outputTokens ?? s.usage.output_tokens);
              const latency = msg.latencyMs ?? s.latency_ms;
              const toolNameByCallId = new Map(
                s.tool_calls.filter((t) => t.toolCallId).map((t) => [t.toolCallId!, t.tool]),
              );

              return (
                <div
                  key={msg.id}
                  className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-border p-3 text-[13px]"
                >
                  {/* 1. Limitations first when present */}
                  {limitations.length > 0 && (
                    <div className="rounded-[var(--radius-sm)] border border-border bg-surface-subtle p-2.5">
                      <div className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                        Limitations
                      </div>
                      <ul className="mt-1 list-disc pl-4 text-[12px] text-text-secondary">
                        {limitations.map((lim, i) => (
                          <li key={i} className="whitespace-pre-wrap">
                            {lim}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* 2. Summary */}
                  <div>
                    <div className="text-[11px] font-medium uppercase tracking-wider text-text-tertiary">
                      Summary
                    </div>
                    <p className="mt-1 whitespace-pre-wrap text-text-primary">{ans.summary}</p>
                  </div>

                  {/* 3. Findings + citation chips */}
                  {ans.findings.length > 0 && (
                    <div className="flex flex-col gap-2">
                      <div className="text-[11px] font-medium uppercase tracking-wider text-text-tertiary">
                        Findings
                      </div>
                      <ol className="flex flex-col gap-2">
                        {ans.findings.map((finding, fIdx) => {
                          const resolvedForFinding = s.resolved_citations.filter(
                            (rc) => rc.finding_index === fIdx,
                          );
                          return (
                            <li key={fIdx} className="flex flex-col gap-1.5">
                              <div className="whitespace-pre-wrap text-text-primary">
                                <span className="mr-1.5 font-mono text-[11px] text-text-tertiary">
                                  [{fIdx + 1}]
                                </span>
                                {finding.claim}
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {resolvedForFinding.map((rc, cIdx) => {
                                  const rawTool = toolNameByCallId.get(rc.tool_call_id) ?? 'tool';
                                  const toolLabel = TOOL_LABELS[rawTool] ?? rawTool;
                                  const txId = findMatchingTransactionId(rc, s, members);
                                  return (
                                    <button
                                      key={`${rc.tool_call_id}-${rc.field}-${cIdx}`}
                                      type="button"
                                      onClick={() => {
                                        if (txId) {
                                          onHighlightTransaction(txId);
                                        } else {
                                          void copyText(rc.field, 'Citation path');
                                        }
                                      }}
                                      className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-[var(--radius-sm)] border border-border bg-surface-subtle px-2 py-0.5 text-left text-[11px] transition-colors duration-150 hover:border-border-strong"
                                    >
                                      <span className="font-medium text-text-secondary">
                                        {toolLabel}
                                      </span>
                                      <span className="font-mono text-text-tertiary">
                                        {rc.field}
                                      </span>
                                      <span className="font-mono font-medium text-text-primary">
                                        = {formatResolvedValue(rc.value)}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            </li>
                          );
                        })}
                      </ol>
                    </div>
                  )}

                  {/* 4. Possible causes */}
                  {ans.possible_causes.length > 0 && (
                    <div className="flex flex-col gap-1.5">
                      <div className="text-[11px] font-medium uppercase tracking-wider text-text-tertiary">
                        Possible causes
                      </div>
                      <ul className="flex flex-col gap-1.5">
                        {ans.possible_causes.map((pc, i) => (
                          <li key={i} className="flex items-start gap-2 text-[12px]">
                            <StatusDot
                              variant={LIKELIHOOD_DOT[pc.likelihood]}
                              className="mt-1.5 shrink-0"
                            />
                            <div className="min-w-0">
                              <span className="font-medium capitalize text-text-secondary">
                                {pc.likelihood}
                              </span>
                              {': '}
                              <span className="whitespace-pre-wrap text-text-primary">
                                {pc.cause}
                              </span>
                              {pc.supporting_findings.length > 0 && (
                                <span className="ml-1.5 font-mono text-[11px] text-text-tertiary">
                                  ({pc.supporting_findings.map((n) => `[${n + 1}]`).join(', ')})
                                </span>
                              )}
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* 5. Next steps */}
                  {ans.next_steps.length > 0 && (
                    <div className="flex flex-col gap-1">
                      <div className="text-[11px] font-medium uppercase tracking-wider text-text-tertiary">
                        Next steps
                      </div>
                      <ul className="list-disc pl-4 text-[12px] text-text-primary">
                        {ans.next_steps.map((step, i) => (
                          <li key={i} className="whitespace-pre-wrap">
                            {step}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* 6. Draft note */}
                  {ans.draft_note && (
                    <div className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-border bg-surface-subtle p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                          Draft note
                        </span>
                        <div className="flex items-center gap-1.5">
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => void copyText(ans.draft_note, 'Draft note')}
                          >
                            Copy
                          </Button>
                          <Can action="exceptions.work">
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => onUseDraftNote(ans.draft_note)}
                            >
                              Use as note
                            </Button>
                          </Can>
                        </div>
                      </div>
                      <p className="whitespace-pre-wrap text-[12px] text-text-primary">
                        {ans.draft_note}
                      </p>
                    </div>
                  )}

                  {/* 7. Footer */}
                  <div className="border-t border-border pt-2 text-[11px] tabular-nums text-text-tertiary">
                    {s.model} · {s.prompt_version} · {totalTokens} tokens · {latency} ms
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Waiting / SSE progress */}
        {askMutation.isPending && (
          <div
            role="status"
            className="flex items-center justify-between gap-2 rounded-[var(--radius-md)] border border-border bg-surface-subtle px-3 py-2 text-[12px]"
          >
            <span className="tabular-nums text-text-secondary">
              Looking up the records… ({elapsedSeconds}s)
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                abortRef.current?.abort();
                askMutation.reset();
              }}
            >
              Cancel
            </Button>
          </div>
        )}

        {/* Error banner */}
        {sendError && (
          <div
            role="alert"
            className="rounded-[var(--radius-md)] border border-border bg-danger-bg p-3 text-[12px]"
          >
            <div className="flex items-center gap-1.5 font-medium text-danger">
              <StatusDot variant="danger" />
              <span>{sendError.message}</span>
            </div>
            {sendError.requestId && (
              <p className="mt-1 font-mono text-[11px] text-text-secondary">
                request_id: {sendError.requestId}
              </p>
            )}
          </div>
        )}

        {/* Question input */}
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            handleSubmit();
          }}
        >
          <Textarea
            label="Ask the assistant"
            value={question}
            maxLength={1000}
            rows={3}
            placeholder="Ask about amounts, matching rules, or draft a note…"
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={handleKeyDown}
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] tabular-nums text-text-tertiary">
              {question.length}/1000
            </span>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={askMutation.isPending || question.trim().length === 0}
            >
              {askMutation.isPending ? 'Sending…' : 'Send'}
            </Button>
          </div>
        </form>
      </div>
    </Panel>
  );
}
