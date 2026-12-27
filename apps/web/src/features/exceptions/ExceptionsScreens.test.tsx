import { DEFAULT_RULE_SET, type ExceptionDetailResponse } from '@reconly/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, TooltipProvider } from '../../components/ui';
import { ExceptionWorkspacePage } from '../../pages/ExceptionWorkspacePage';
import { ExceptionsPage } from '../../pages/ExceptionsPage';
import { useAuth } from '../auth/AuthProvider';
import { useOrg } from '../orgs/OrgContext';

vi.mock('../auth/AuthProvider', () => ({
  useAuth: vi.fn(),
  getCsrfToken: vi.fn(() => 'csrf-test-token'),
  triggerSessionExpired: vi.fn(),
}));

vi.mock('../orgs/OrgContext', () => ({
  useOrg: vi.fn(),
}));

const ORG_ID = '10000000-0000-4000-8000-000000000001';
const EX_ID = '20000000-0000-4000-8000-000000000001';
const ANALYST_ID = '30000000-0000-4000-8000-000000000001';
const REVIEWER_ID = '30000000-0000-4000-8000-000000000002';
const RULE_SET_ID = '40000000-0000-4000-8000-000000000001';
const RUN_ID = '50000000-0000-4000-8000-000000000001';
const GROUP_ID = '60000000-0000-4000-8000-000000000001';
const TX_ID = '70000000-0000-4000-8000-000000000001';
const DECISION_ID = '80000000-0000-4000-8000-000000000001';

function makeDetail(overrides: Partial<ExceptionDetailResponse> = {}): ExceptionDetailResponse {
  return {
    exception: {
      id: EX_ID,
      outcome: 'MISSING_IN_BANK',
      severity: 'medium',
      status: 'in_investigation',
      resolutionKind: null,
      assigneeId: ANALYST_ID,
      assignee: {
        id: ANALYST_ID,
        email: 'analyst@acme.test',
        displayName: 'Acme Analyst',
      },
      pendingDecisionId: null,
      resolutionAction: null,
      resolutionReason: null,
      expectedMinor: '100000',
      observedMinor: '0',
      diffMinor: '-100000',
      basisMinor: '100000',
      memberCount: 1,
      ageDays: 2,
      openedRunId: RUN_ID,
      lastRunId: RUN_ID,
      openedAsOf: '2026-03-31',
      createdAt: '2026-03-31T10:00:00.000Z',
      updatedAt: '2026-03-31T10:00:00.000Z',
      resolvedAt: null,
      fingerprint: 'a'.repeat(64),
      version: 3,
      matchGroupId: GROUP_ID,
      ...(overrides.exception ?? {}),
    },
    group: {
      id: GROUP_ID,
      groupIndex: 0,
      outcome: 'MISSING_IN_BANK',
      ruleId: 'stage5.missing_in_bank',
      stage: 5,
      confidenceClass: 'high',
      evidence: {},
      expectedMinor: '100000',
      observedMinor: '0',
      diffMinor: '-100000',
      members: [
        {
          transactionId: TX_ID,
          role: 'gateway',
          kind: 'payment',
          direction: 'credit',
          reference: 'TXN-001',
          amountMinor: '100000',
          currency: 'INR',
          valueDate: '2026-03-30',
          sourceName: 'Demo Gateway',
        },
      ],
      ...(overrides.group ?? {}),
    },
    events: overrides.events ?? [],
    pendingDecision: overrides.pendingDecision ?? null,
    decisions: overrides.decisions ?? [],
    availableActions: overrides.availableActions ?? ['assign', 'note', 'propose_resolve'],
  };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function LocationDisplay() {
  const loc = useLocation();
  return <div data-testid="location-search">{loc.search}</div>;
}

function renderWithProviders(ui: React.ReactElement, initialEntries: string[] = ['/']) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('Exceptions UI screens', () => {
  beforeEach(() => {
    vi.mocked(useAuth).mockReturnValue({
      status: 'signedIn',
      user: { id: ANALYST_ID, email: 'analyst@acme.test', displayName: 'Acme Analyst' },
      memberships: [{ orgId: ORG_ID, orgName: 'Acme Corp', role: 'analyst' }],
      csrfToken: 'csrf-test-token',
      networkError: null,
      isLoggingOut: false,
      login: vi.fn(),
      logout: vi.fn(),
      refreshMe: vi.fn(),
      retryStartup: vi.fn(),
    });
    vi.mocked(useOrg).mockReturnValue({
      orgId: ORG_ID,
      orgName: 'Acme Corp',
      role: 'analyst',
      memberships: [{ orgId: ORG_ID, orgName: 'Acme Corp', role: 'analyst' }],
      switchOrg: vi.fn(),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders controls strictly from availableActions and renders notes literally including script tags', async () => {
    const detail = makeDetail({
      availableActions: ['note', 'propose_resolve'],
      events: [
        {
          id: '90000000-0000-4000-8000-000000000001',
          type: 'approved',
          actorId: REVIEWER_ID,
          body: { decisionId: DECISION_ID, action: 'resolve', reasonCode: 'fee_explained' },
          runId: null,
          createdAt: '2026-03-31T12:00:00.000Z',
        },
        {
          id: '90000000-0000-4000-8000-000000000002',
          type: 'resolved',
          actorId: REVIEWER_ID,
          body: { decisionId: DECISION_ID, action: 'resolve', reasonCode: 'fee_explained' },
          runId: null,
          createdAt: '2026-03-31T12:00:00.000Z',
        },
        {
          id: '90000000-0000-4000-8000-000000000003',
          type: 'note_added',
          actorId: ANALYST_ID,
          body: { note: '<script>alert("xss")</script>\nSecond line' },
          runId: null,
          createdAt: '2026-03-31T11:00:00.000Z',
        },
      ],
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith(`/orgs/${ORG_ID}`)) {
        return jsonResponse({
          organization: {
            id: ORG_ID,
            name: 'Acme Corp',
            defaultCurrency: 'INR',
            timezone: 'Asia/Kolkata',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          role: 'analyst',
        });
      }
      if (url.endsWith(`/orgs/${ORG_ID}/assignees`)) {
        return jsonResponse({
          items: [
            { id: ANALYST_ID, displayName: 'Acme Analyst', email: 'analyst@acme.test', role: 'analyst' },
          ],
        });
      }
      if (url.endsWith(`/orgs/${ORG_ID}/exceptions/${EX_ID}`)) {
        return jsonResponse(detail);
      }
      return jsonResponse({}, 404);
    });

    const { container } = renderWithProviders(
      <Routes>
        <Route path="/orgs/:orgId/exceptions/:exceptionId" element={<ExceptionWorkspacePage />} />
      </Routes>,
      [`/orgs/${ORG_ID}/exceptions/${EX_ID}`],
    );

    await waitFor(() => expect(screen.getByText('Actions')).toBeInTheDocument());

    expect(screen.getByRole('button', { name: 'Add note' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Propose resolution' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Assign' })).not.toBeInTheDocument();

    // Approved + resolved sharing decisionId merged into one step
    expect(screen.getByText('Approved and resolved')).toBeInTheDocument();

    // Note rendered literally, no <script> tag injected
    expect(screen.getByText(/<script>alert\("xss"\)<\/script>/)).toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();
  });

  it('switches reason list, validates other+note, and computes strict BigInt approval boundary in propose dialog', async () => {
    const user = userEvent.setup();
    const threshold = '100000';

    let currentBasis = '100000';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith(`/orgs/${ORG_ID}`)) {
        return jsonResponse({
          organization: {
            id: ORG_ID,
            name: 'Acme Corp',
            defaultCurrency: 'INR',
            timezone: 'Asia/Kolkata',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          role: 'analyst',
        });
      }
      if (url.endsWith(`/orgs/${ORG_ID}/assignees`)) {
        return jsonResponse({ items: [] });
      }
      if (url.endsWith(`/orgs/${ORG_ID}/rule-sets/active`)) {
        return jsonResponse({
          id: RULE_SET_ID,
          version: 1,
          config: {
            ...DEFAULT_RULE_SET,
            version: 1,
            approval: { reviewerRequiredAboveMinor: threshold },
          },
          configHash: 'b'.repeat(64),
          note: null,
          createdBy: { id: ANALYST_ID, email: 'admin@acme.test', displayName: 'Admin' },
          createdAt: '2026-01-01T00:00:00.000Z',
          isActive: true,
          activatedAt: '2026-01-01T00:00:00.000Z',
        });
      }
      if (url.endsWith(`/orgs/${ORG_ID}/exceptions/${EX_ID}`)) {
        return jsonResponse(
          makeDetail({
            exception: {
              ...makeDetail().exception,
              basisMinor: currentBasis,
            },
            availableActions: ['propose_resolve', 'propose_exclude'],
          }),
        );
      }
      return jsonResponse({}, 404);
    });

    // 1. basis === threshold -> Resolves immediately
    const { unmount } = renderWithProviders(
      <Routes>
        <Route path="/orgs/:orgId/exceptions/:exceptionId" element={<ExceptionWorkspacePage />} />
      </Routes>,
      [`/orgs/${ORG_ID}/exceptions/${EX_ID}`],
    );

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Propose resolution' })).toBeInTheDocument(),
    );
    await user.click(screen.getByRole('button', { name: 'Propose resolution' }));

    await waitFor(() => expect(screen.getByText('Resolves immediately')).toBeInTheDocument());
    expect(screen.getByRole('option', { name: 'Fee or tax explained' })).toBeInTheDocument();

    // Selecting "other" requires note
    await user.selectOptions(screen.getByLabelText('Reason'), 'other');
    expect(screen.getByLabelText('Note (required)')).toBeRequired();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    // Switch to Propose exclusion -> reason list changes
    await user.click(screen.getByRole('button', { name: 'Propose exclusion' }));
    expect(screen.getByRole('option', { name: 'Test transaction' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Fee or tax explained' })).not.toBeInTheDocument();
    unmount();

    // 2. basis === threshold + 1 -> Approval needed
    currentBasis = '100001';
    renderWithProviders(
      <Routes>
        <Route path="/orgs/:orgId/exceptions/:exceptionId" element={<ExceptionWorkspacePage />} />
      </Routes>,
      [`/orgs/${ORG_ID}/exceptions/${EX_ID}`],
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Propose resolution' })).toBeInTheDocument(),
    );
    await user.click(screen.getByRole('button', { name: 'Propose resolution' }));
    await waitFor(() => expect(screen.getByText('Approval needed')).toBeInTheDocument());
  });

  it('sends If-Match and Idempotency-Key (reused on retry), handles 409 version_conflict reload keeping typed text, and shows 403 four_eyes_violation', async () => {
    const user = userEvent.setup();
    const calls: Array<{ url: string; ifMatch: string | null; idemKey: string | null }> = [];
    let attempt = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith(`/orgs/${ORG_ID}`)) {
        return jsonResponse({
          organization: {
            id: ORG_ID,
            name: 'Acme Corp',
            defaultCurrency: 'INR',
            timezone: 'Asia/Kolkata',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          role: 'analyst',
        });
      }
      if (url.endsWith(`/orgs/${ORG_ID}/assignees`)) {
        return jsonResponse({ items: [] });
      }
      if (url.endsWith(`/orgs/${ORG_ID}/exceptions/${EX_ID}`)) {
        return jsonResponse(makeDetail({ availableActions: ['note', 'approve'] }));
      }
      if (url.endsWith(`/orgs/${ORG_ID}/exceptions/${EX_ID}/notes`)) {
        const h = new Headers(init?.headers);
        calls.push({
          url,
          ifMatch: h.get('If-Match'),
          idemKey: h.get('Idempotency-Key'),
        });
        attempt++;
        if (attempt === 1) {
          return jsonResponse(
            {
              type: 'https://reconly.dev/problems/version_conflict',
              title: 'Version Conflict',
              status: 409,
              detail: 'Version mismatch',
              code: 'version_conflict',
              request_id: 'req-conflict-1',
            },
            409,
          );
        }
        return jsonResponse(makeDetail({ availableActions: ['note', 'approve'] }), 200);
      }
      if (url.endsWith(`/orgs/${ORG_ID}/exceptions/${EX_ID}/approve`)) {
        return jsonResponse(
          {
            type: 'https://reconly.dev/problems/four_eyes_violation',
            title: 'Forbidden',
            status: 403,
            detail: 'Proposer cannot approve',
            code: 'four_eyes_violation',
            request_id: 'req-4eyes-1',
          },
          403,
        );
      }
      return jsonResponse({}, 404);
    });

    renderWithProviders(
      <Routes>
        <Route path="/orgs/:orgId/exceptions/:exceptionId" element={<ExceptionWorkspacePage />} />
      </Routes>,
      [`/orgs/${ORG_ID}/exceptions/${EX_ID}`],
    );

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Add note' })).toBeInTheDocument(),
    );
    await user.click(screen.getByRole('button', { name: 'Add note' }));
    const noteBox = screen.getByLabelText('Investigation note');
    await user.type(noteBox, 'My typed investigation note');
    await user.click(screen.getByRole('button', { name: 'Add note', hidden: false }));

    await waitFor(() =>
      expect(screen.getByText('This exception changed while you were working.')).toBeInTheDocument(),
    );
    expect(screen.getByText(/req-conflict-1/)).toBeInTheDocument();

    // Click Reload -> keeps typed text in field
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    expect(screen.getByLabelText('Investigation note')).toHaveValue('My typed investigation note');

    // Retry submit -> reuses exact same Idempotency-Key
    await user.click(screen.getAllByRole('button', { name: 'Add note' }).pop()!);
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[0]!.ifMatch).toBe('3');
    expect(calls[0]!.idemKey).toBeTruthy();
    expect(calls[1]!.idemKey).toBe(calls[0]!.idemKey);

    // Check 403 four_eyes_violation message
    await user.click(screen.getByRole('button', { name: 'Approve' }));
    await user.click(screen.getAllByRole('button', { name: 'Approve' }).pop()!);
    await waitFor(() =>
      expect(
        screen.getByText('You proposed this resolution, so another reviewer must decide it.'),
      ).toBeInTheDocument(),
    );
  });

  it('syncs list filters to URL, populates assignees from /assignees, and restricts Awaiting my approval to exceptions.decide roles', async () => {
    const user = userEvent.setup();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith(`/orgs/${ORG_ID}`)) {
        return jsonResponse({
          organization: {
            id: ORG_ID,
            name: 'Acme Corp',
            defaultCurrency: 'INR',
            timezone: 'Asia/Kolkata',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          role: 'analyst',
        });
      }
      if (url.endsWith(`/orgs/${ORG_ID}/exceptions/summary`)) {
        return jsonResponse({
          openTotal: 4,
          byStatus: { open: 3, pending_approval: 1 },
          byOutcome: { MISSING_IN_BANK: 4 },
          bySeverity: { low: 1, medium: 2, high: 1 },
        });
      }
      if (url.endsWith(`/orgs/${ORG_ID}/assignees`)) {
        return jsonResponse({
          items: [
            { id: ANALYST_ID, displayName: 'Acme Analyst', email: 'analyst@acme.test', role: 'analyst' },
          ],
        });
      }
      if (url.includes(`/orgs/${ORG_ID}/exceptions`)) {
        return jsonResponse({ items: [], nextCursor: null });
      }
      return jsonResponse({}, 404);
    });

    // 1. Analyst does NOT see "Awaiting my approval"
    const { unmount } = renderWithProviders(
      <Routes>
        <Route
          path="/orgs/:orgId/exceptions"
          element={
            <>
              <ExceptionsPage />
              <LocationDisplay />
            </>
          }
        />
      </Routes>,
      [`/orgs/${ORG_ID}/exceptions`],
    );

    await waitFor(() =>
      expect(screen.getByRole('option', { name: 'Acme Analyst' })).toBeInTheDocument(),
    );
    expect(screen.queryByRole('button', { name: 'Awaiting my approval' })).not.toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Severity'), 'high');
    expect(screen.getByTestId('location-search').textContent).toContain('severity=high');
    unmount();

    // 2. Reviewer DOES see "Awaiting my approval"
    vi.mocked(useOrg).mockReturnValue({
      orgId: ORG_ID,
      orgName: 'Acme Corp',
      role: 'reviewer',
      memberships: [{ orgId: ORG_ID, orgName: 'Acme Corp', role: 'reviewer' }],
      switchOrg: vi.fn(),
    });

    renderWithProviders(
      <Routes>
        <Route
          path="/orgs/:orgId/exceptions"
          element={
            <>
              <ExceptionsPage />
              <LocationDisplay />
            </>
          }
        />
      </Routes>,
      [`/orgs/${ORG_ID}/exceptions`],
    );

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Awaiting my approval' })).toBeInTheDocument(),
    );
    await user.click(screen.getByRole('button', { name: 'Awaiting my approval' }));
    expect(screen.getByTestId('location-search').textContent).toContain('pending=approval');
  });
});
