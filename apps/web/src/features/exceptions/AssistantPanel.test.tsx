import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/ui';
import { useAuth } from '../auth/AuthProvider';
import { useOrg } from '../orgs/OrgContext';
import { ExceptionWorkspacePage } from '../../pages/ExceptionWorkspacePage';

vi.mock('../auth/AuthProvider', () => ({
  useAuth: vi.fn(),
  getCsrfToken: vi.fn(() => 'csrf-test'),
  triggerSessionExpired: vi.fn(),
}));

vi.mock('../orgs/OrgContext', () => ({
  useOrg: vi.fn(),
}));

const ORG_ID = '10000000-0000-4000-8000-000000000001';
const EXC_ID = 'a0000000-0000-4000-8000-000000000001';
const TX_ID = '80000000-0000-4000-8000-000000000001';
const USER_ID = '20000000-0000-4000-8000-000000000001';
const SESSION_ID = '30000000-0000-4000-8000-000000000001';

function buildExceptionDetail() {
  return {
    exception: {
      id: EXC_ID,
      outcome: 'MISSING_IN_BANK',
      severity: 'high',
      status: 'open',
      resolutionKind: null,
      resolutionAction: null,
      resolutionReason: null,
      assignee: null,
      assigneeId: null,
      expectedMinor: '10000',
      observedMinor: '0',
      diffMinor: '-10000',
      basisMinor: '10000',
      memberCount: 1,
      ageDays: 2,
      openedRunId: '60000000-0000-4000-8000-000000000001',
      lastRunId: '60000000-0000-4000-8000-000000000001',
      openedAsOf: '2026-03-31',
      fingerprint: 'a'.repeat(64),
      version: 1,
      matchGroupId: '90000000-0000-4000-8000-000000000001',
      pendingDecisionId: null,
      resolvedAt: null,
      createdAt: '2026-03-31T10:00:00.000Z',
      updatedAt: '2026-03-31T10:00:00.000Z',
    },
    group: {
      id: '90000000-0000-4000-8000-000000000001',
      groupIndex: 0,
      outcome: 'MISSING_IN_BANK',
      ruleId: 'stage5.missing_in_bank',
      stage: 5,
      confidenceClass: 'high',
      evidence: {},
      expectedMinor: '10000',
      observedMinor: '0',
      diffMinor: '-10000',
      members: [
        {
          transactionId: TX_ID,
          role: 'gateway',
          kind: 'payment',
          direction: 'credit',
          reference: 'PAY-0001',
          amountMinor: '10000',
          currency: 'INR',
          valueDate: '2026-03-20',
          sourceId: '30000000-0000-4000-8000-000000000001',
          sourceName: 'Demo Gateway',
          sourceKind: 'gateway',
        },
      ],
    },
    pendingDecision: null,
    decisions: [],
    events: [],
    availableActions: ['assign', 'note', 'propose_resolve'],
  };
}

function makeSseResponse(events: Array<{ event: string; data: unknown }>) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const ev of events) {
        controller.enqueue(
          encoder.encode(`event: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`),
        );
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function renderWorkspace(role: 'analyst' | 'reviewer' | 'auditor') {
  const memberships = [
    {
      orgId: ORG_ID,
      orgName: 'Acme Payments Pvt Ltd',
      role,
    },
  ];
  vi.mocked(useAuth).mockReturnValue({
    status: 'signedIn',
    user: { id: USER_ID, email: `${role}@acme.test`, displayName: `Acme ${role}` },
    memberships,
    csrfToken: 'csrf-test',
    networkError: null,
    isLoggingOut: false,
    login: vi.fn(),
    logout: vi.fn(),
    refreshMe: vi.fn(),
    retryStartup: vi.fn(),
  });
  vi.mocked(useOrg).mockReturnValue({
    orgId: ORG_ID,
    orgName: 'Acme Payments Pvt Ltd',
    role,
    memberships,
    switchOrg: vi.fn(),
  });

  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <MemoryRouter initialEntries={[`/orgs/${ORG_ID}/exceptions/${EXC_ID}`]}>
          <Routes>
            <Route
              path="/orgs/:orgId/exceptions/:exceptionId"
              element={<ExceptionWorkspacePage />}
            />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

describe('AssistantPanel (Phase 6 Step 6c)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('is hidden for auditor and visible for analyst and reviewer (reviewer sees no Use as note)', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith(`/orgs/${ORG_ID}`)) {
        return Response.json({
          organization: {
            id: ORG_ID,
            name: 'Acme Payments Pvt Ltd',
            defaultCurrency: 'INR',
            timezone: 'Asia/Kolkata',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          role: 'auditor',
        });
      }
      if (url.includes(`/exceptions/${EXC_ID}/ai/messages`)) {
        return Response.json({
          sessionId: SESSION_ID,
          items: [
            {
              id: '50000000-0000-4000-8000-000000000002',
              sessionId: SESSION_ID,
              role: 'assistant',
              status: 'complete',
              content: 'Summary',
              structured: {
                status: 'ok',
                answer: {
                  summary: 'Summary text',
                  findings: [
                    {
                      claim: 'Amount is 10000.',
                      evidence: [{ tool_call_id: 'tc-1', field: 'data.transactions[0].amountMinor' }],
                    },
                  ],
                  possible_causes: [],
                  next_steps: [],
                  draft_note: 'Draft note text',
                  limitations: [],
                },
                resolved_citations: [
                  {
                    finding_index: 0,
                    tool_call_id: 'tc-1',
                    field: 'data.transactions[0].amountMinor',
                    value: '10000',
                  },
                ],
                tool_calls: [{ tool: 'get_related_transactions', status: 'ok', toolCallId: 'tc-1', truncated: false }],
                usage: { input_tokens: 100, output_tokens: 50 },
                model: 'demo-scripted',
                prompt_version: 'v1',
                latency_ms: 12,
              },
              model: 'demo-scripted',
              promptVersion: 'v1',
              inputTokens: 100,
              outputTokens: 50,
              latencyMs: 12,
              failureCode: null,
              createdAt: '2026-03-31T10:00:00.000Z',
              completedAt: '2026-03-31T10:00:01.000Z',
            },
          ],
          nextCursor: null,
        });
      }
      if (url.includes(`/exceptions/${EXC_ID}`)) {
        return Response.json(buildExceptionDetail());
      }
      if (url.includes('/assignees')) {
        return Response.json({ items: [] });
      }
      return Response.json({});
    });
    vi.stubGlobal('fetch', fetchMock);

    // Auditor -> no panel
    const { unmount } = renderWorkspace('auditor');
    await screen.findByText('Expected versus observed');
    expect(screen.queryByText('AI suggestion')).not.toBeInTheDocument();
    unmount();

    // Reviewer -> panel visible, Copy visible, Use as note NOT visible
    renderWorkspace('reviewer');
    await screen.findByText('AI suggestion');
    await screen.findByText('Draft note text');
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use as note' })).not.toBeInTheDocument();
  });

  it('sends suggested question via SSE, renders limitations first, highlights member row on citation click, opens prefilled note dialog, and renders script/=cmd literally', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(`/orgs/${ORG_ID}`)) {
        return Response.json({
          organization: {
            id: ORG_ID,
            name: 'Acme Payments Pvt Ltd',
            defaultCurrency: 'INR',
            timezone: 'Asia/Kolkata',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          role: 'analyst',
        });
      }
      if (url.includes(`/exceptions/${EXC_ID}/ai/messages`) && init?.method === 'POST') {
        return makeSseResponse([
          { event: 'started', data: { messageId: '50000000-0000-4000-8000-000000000010' } },
          { event: 'working', data: { elapsedSeconds: 2 } },
          {
            event: 'answer',
            data: {
              assistantMessage: {
                id: '50000000-0000-4000-8000-000000000010',
                sessionId: SESSION_ID,
                role: 'assistant',
                status: 'complete',
                content: 'Summary',
                structured: {
                  status: 'ok',
                  answer: {
                    summary: '<script>alert(1)</script> =cmd|calc',
                    findings: [
                      {
                        claim: 'Gateway amount is 10000.',
                        evidence: [{ tool_call_id: 'tc-tx', field: 'data.transactions[0].amountMinor' }],
                      },
                    ],
                    possible_causes: [
                      { cause: 'Delayed settlement.', likelihood: 'high', supporting_findings: [0] },
                    ],
                    next_steps: ['Check statement'],
                    draft_note: 'Investigated =cmd note <script>x</script>',
                    limitations: ['Synthetic dataset limitation.'],
                  },
                  resolved_citations: [
                    {
                      finding_index: 0,
                      tool_call_id: 'tc-tx',
                      field: 'data.transactions[0].amountMinor',
                      value: '10000',
                    },
                  ],
                  tool_calls: [{ tool: 'get_related_transactions', status: 'ok', toolCallId: 'tc-tx', truncated: false }],
                  usage: { input_tokens: 150, output_tokens: 90 },
                  model: 'demo-scripted',
                  prompt_version: 'v1',
                  latency_ms: 35,
                },
                model: 'demo-scripted',
                promptVersion: 'v1',
                inputTokens: 150,
                outputTokens: 90,
                latencyMs: 35,
                failureCode: null,
                createdAt: '2026-03-31T10:00:00.000Z',
                completedAt: '2026-03-31T10:00:02.000Z',
              },
            },
          },
        ]);
      }
      if (url.includes(`/exceptions/${EXC_ID}/ai/messages`)) {
        return Response.json({ sessionId: null, items: [], nextCursor: null });
      }
      if (url.includes(`/exceptions/${EXC_ID}`)) {
        return Response.json(buildExceptionDetail());
      }
      if (url.includes('/assignees')) {
        return Response.json({ items: [] });
      }
      return Response.json({});
    });
    vi.stubGlobal('fetch', fetchMock);

    // After POST succeeds, invalidation refetches history -> return the answer
    let postDone = false;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes(`/exceptions/${EXC_ID}/ai/messages`) && init?.method === 'POST') {
        postDone = true;
        return makeSseResponse([
          { event: 'started', data: { messageId: '50000000-0000-4000-8000-000000000010' } },
          { event: 'working', data: { elapsedSeconds: 2 } },
          {
            event: 'answer',
            data: {
              assistantMessage: {
                id: '50000000-0000-4000-8000-000000000010',
                sessionId: SESSION_ID,
                role: 'assistant',
                status: 'complete',
                content: 'Summary',
                structured: {
                  status: 'ok',
                  answer: {
                    summary: '<script>alert(1)</script> =cmd|calc',
                    findings: [
                      {
                        claim: 'Gateway amount is 10000.',
                        evidence: [{ tool_call_id: 'tc-tx', field: 'data.transactions[0].amountMinor' }],
                      },
                    ],
                    possible_causes: [
                      { cause: 'Delayed settlement.', likelihood: 'high', supporting_findings: [0] },
                    ],
                    next_steps: ['Check statement'],
                    draft_note: 'Investigated =cmd note <script>x</script>',
                    limitations: ['Synthetic dataset limitation.'],
                  },
                  resolved_citations: [
                    {
                      finding_index: 0,
                      tool_call_id: 'tc-tx',
                      field: 'data.transactions[0].amountMinor',
                      value: '10000',
                    },
                  ],
                  tool_calls: [{ tool: 'get_related_transactions', status: 'ok', toolCallId: 'tc-tx', truncated: false }],
                  usage: { input_tokens: 150, output_tokens: 90 },
                  model: 'demo-scripted',
                  prompt_version: 'v1',
                  latency_ms: 35,
                },
                model: 'demo-scripted',
                promptVersion: 'v1',
                inputTokens: 150,
                outputTokens: 90,
                latencyMs: 35,
                failureCode: null,
                createdAt: '2026-03-31T10:00:00.000Z',
                completedAt: '2026-03-31T10:00:02.000Z',
              },
            },
          },
        ]);
      }
      if (url.includes(`/exceptions/${EXC_ID}/ai/messages`)) {
        if (!postDone) {
          return Response.json({ sessionId: null, items: [], nextCursor: null });
        }
        return Response.json({
          sessionId: SESSION_ID,
          items: [
            {
              id: '50000000-0000-4000-8000-000000000010',
              sessionId: SESSION_ID,
              role: 'assistant',
              status: 'complete',
              content: 'Summary',
              structured: {
                status: 'ok',
                answer: {
                  summary: '<script>alert(1)</script> =cmd|calc',
                  findings: [
                    {
                      claim: 'Gateway amount is 10000.',
                      evidence: [{ tool_call_id: 'tc-tx', field: 'data.transactions[0].amountMinor' }],
                    },
                  ],
                  possible_causes: [
                    { cause: 'Delayed settlement.', likelihood: 'high', supporting_findings: [0] },
                  ],
                  next_steps: ['Check statement'],
                  draft_note: 'Investigated =cmd note <script>x</script>',
                  limitations: ['Synthetic dataset limitation.'],
                },
                resolved_citations: [
                  {
                    finding_index: 0,
                    tool_call_id: 'tc-tx',
                    field: 'data.transactions[0].amountMinor',
                    value: '10000',
                  },
                ],
                tool_calls: [{ tool: 'get_related_transactions', status: 'ok', toolCallId: 'tc-tx', truncated: false }],
                usage: { input_tokens: 150, output_tokens: 90 },
                model: 'demo-scripted',
                prompt_version: 'v1',
                latency_ms: 35,
              },
              model: 'demo-scripted',
              promptVersion: 'v1',
              inputTokens: 150,
              outputTokens: 90,
              latencyMs: 35,
              failureCode: null,
              createdAt: '2026-03-31T10:00:00.000Z',
              completedAt: '2026-03-31T10:00:02.000Z',
            },
          ],
          nextCursor: null,
        });
      }
      if (url.endsWith(`/orgs/${ORG_ID}`)) {
        return Response.json({
          organization: {
            id: ORG_ID,
            name: 'Acme Payments Pvt Ltd',
            defaultCurrency: 'INR',
            timezone: 'Asia/Kolkata',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          role: 'analyst',
        });
      }
      if (url.includes(`/exceptions/${EXC_ID}`)) {
        return Response.json(buildExceptionDetail());
      }
      return Response.json({ items: [] });
    });

    renderWorkspace('analyst');
    const suggestedBtn = await screen.findByRole('button', { name: 'Why was this flagged?' });
    fireEvent.click(suggestedBtn);

    await screen.findByText('<script>alert(1)</script> =cmd|calc');
    // Limitations appears before Summary in DOM
    const limEl = screen.getByText('Limitations');
    const sumEl = screen.getByText('Summary');
    expect(limEl.compareDocumentPosition(sumEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Citation chip click highlights member row
    const chip = screen.getByRole('button', { name: /data\.transactions\[0\]\.amountMinor/ });
    fireEvent.click(chip);
    const row = document.querySelector(`tr[data-row-key="${TX_ID}-gateway"]`);
    expect(row?.className).toContain('bg-accent-subtle');

    // Use as note opens dialog prefilled without submitting
    fireEvent.click(screen.getByRole('button', { name: 'Use as note' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Add note');
    const noteInput = dialog.querySelector('textarea') as HTMLTextAreaElement;
    expect(noteInput.value).toBe('Investigated =cmd note <script>x</script>');
  });

  it('reuses Idempotency-Key on retry and shows 429, 503, insufficient_evidence, and Show earlier pagination', async () => {
    const sentKeys: string[] = [];
    let attempt = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(`/orgs/${ORG_ID}`)) {
        return Response.json({
          organization: {
            id: ORG_ID,
            name: 'Acme Payments Pvt Ltd',
            defaultCurrency: 'INR',
            timezone: 'Asia/Kolkata',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          role: 'analyst',
        });
      }
      if (url.includes(`/exceptions/${EXC_ID}/ai/messages`) && init?.method === 'POST') {
        attempt += 1;
        const headers = init.headers as Record<string, string>;
        sentKeys.push(headers['Idempotency-Key'] ?? '');
        if (attempt === 1) {
          return Response.json(
            {
              type: 'https://reconly.dev/problems/ai_rate_limited',
              title: 'Too Many Requests',
              status: 429,
              detail: 'AI rate limit reached.',
              code: 'ai_rate_limited',
              request_id: 'req-429',
            },
            { status: 429 },
          );
        }
        return Response.json(
          {
            type: 'https://reconly.dev/problems/ai_unavailable',
            title: 'Service Unavailable',
            status: 503,
            detail: 'Unavailable',
            code: 'ai_unavailable',
            request_id: 'req-503',
          },
          { status: 503 },
        );
      }
      if (url.includes(`/exceptions/${EXC_ID}/ai/messages`) && url.includes('cursor=c1')) {
        return Response.json({
          sessionId: SESSION_ID,
          items: [
            {
              id: '50000000-0000-4000-8000-000000000000',
              sessionId: SESSION_ID,
              role: 'user',
              status: 'complete',
              content: 'Earlier question',
              structured: null,
              model: null,
              promptVersion: null,
              inputTokens: null,
              outputTokens: null,
              latencyMs: null,
              failureCode: null,
              createdAt: '2026-03-31T09:00:00.000Z',
              completedAt: '2026-03-31T09:00:00.000Z',
            },
          ],
          nextCursor: null,
        });
      }
      if (url.includes(`/exceptions/${EXC_ID}/ai/messages`)) {
        return Response.json({
          sessionId: SESSION_ID,
          items: [
            {
              id: '50000000-0000-4000-8000-000000000005',
              sessionId: SESSION_ID,
              role: 'assistant',
              status: 'complete',
              content: 'Insufficient',
              structured: {
                status: 'insufficient_evidence',
                answer: {
                  summary: 'Insufficient.',
                  findings: [],
                  possible_causes: [],
                  next_steps: [],
                  draft_note: '',
                  limitations: ['Not enough records.'],
                },
                resolved_citations: [],
                tool_calls: [],
                usage: { input_tokens: 10, output_tokens: 10 },
                model: 'demo-scripted',
                prompt_version: 'v1',
                latency_ms: 10,
              },
              model: 'demo-scripted',
              promptVersion: 'v1',
              inputTokens: 10,
              outputTokens: 10,
              latencyMs: 10,
              failureCode: null,
              createdAt: '2026-03-31T10:00:00.000Z',
              completedAt: '2026-03-31T10:00:01.000Z',
            },
          ],
          nextCursor: 'c1',
        });
      }
      if (url.includes(`/exceptions/${EXC_ID}`)) {
        return Response.json(buildExceptionDetail());
      }
      return Response.json({ items: [] });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderWorkspace('analyst');
    await screen.findByText('The assistant could not support an answer with the evidence available.');
    expect(screen.getByText('Not enough records.')).toBeInTheDocument();

    // Load earlier page
    fireEvent.click(screen.getByRole('button', { name: 'Show earlier' }));
    await screen.findByText('Earlier question');

    // Submit a question -> 429, then retry same question -> 503 with same Idempotency-Key
    const textarea = screen.getByLabelText('Ask the assistant');
    fireEvent.change(textarea, { target: { value: 'Retry me' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText('AI rate limit reached.');
    expect(screen.getByText(/req-429/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText('The assistant is unavailable right now. Everything else keeps working.');
    expect(screen.getByText(/req-503/)).toBeInTheDocument();

    await waitFor(() => expect(sentKeys).toHaveLength(2));
    expect(sentKeys[0]).toBe(sentKeys[1]);
    expect(sentKeys[0]).not.toBe('');
  });
});
