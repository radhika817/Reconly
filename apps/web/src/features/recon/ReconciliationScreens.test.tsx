import type { MatchGroupResponse, ReconRunResponse } from '@reconly/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, TooltipProvider } from '../../components/ui';
import { ReconciliationPage } from '../../pages/ReconciliationPage';
import { ReconciliationRunDetailPage } from '../../pages/ReconciliationRunDetailPage';
import { useAuth } from '../auth/AuthProvider';
import { useOrg } from '../orgs/OrgContext';
import { NewRunDialog } from './NewRunDialog';

vi.mock('../auth/AuthProvider', () => ({
  useAuth: vi.fn(),
  getCsrfToken: vi.fn(() => 'csrf-test-token'),
  triggerSessionExpired: vi.fn(),
}));

vi.mock('../orgs/OrgContext', () => ({
  useOrg: vi.fn(),
}));

const ORG_ID = '10000000-0000-4000-8000-000000000001';
const RUN_ID = '20000000-0000-4000-8000-000000000001';
const USER_ID = '30000000-0000-4000-8000-000000000001';
const RULE_SET_ID = '40000000-0000-4000-8000-000000000001';

function makeRun(overrides: Partial<ReconRunResponse> = {}): ReconRunResponse {
  return {
    id: RUN_ID,
    status: 'succeeded',
    asOf: '2026-03-31',
    scope: { dateFrom: null, dateTo: null, gatewaySourceIds: null, bankSourceIds: null },
    ruleSet: { id: RULE_SET_ID, version: 1 },
    engineVersion: '1.0.0',
    transactionCount: 10,
    summary: {
      MATCHED: 3,
      FEE_OR_TAX_DIFFERENCE: 0,
      AMOUNT_MISMATCH: 1,
      AMBIGUOUS: 0,
      REQUIRES_REVIEW: 0,
      MISSING_IN_BANK: 0,
      MISSING_IN_GATEWAY: 0,
      PENDING_OR_DELAYED: 0,
      DUPLICATE: 0,
    },
    failure: null,
    createdBy: { id: USER_ID, email: 'analyst@acme.test', displayName: 'Acme Analyst' },
    createdAt: '2026-03-31T10:00:00.000Z',
    startedAt: '2026-03-31T10:00:01.000Z',
    finishedAt: '2026-03-31T10:00:02.000Z',
    fromCache: false,
    ...overrides,
  };
}

function makeGroup(overrides: Partial<MatchGroupResponse> = {}): MatchGroupResponse {
  return {
    id: '50000000-0000-4000-8000-000000000001',
    groupIndex: 0,
    outcome: 'AMOUNT_MISMATCH',
    ruleId: 'stage1.exact_reference',
    stage: 1,
    confidenceClass: 'high',
    currency: 'INR',
    evidence: { matchedField: 'reference', reference: 'PAY-1', currency: 'INR' },
    expectedMinor: '10000',
    observedMinor: '9500',
    diffMinor: '-500',
    members: [
      {
        transactionId: '60000000-0000-4000-8000-000000000001',
        role: 'gateway',
        kind: 'payment',
        direction: 'credit',
        reference: 'PAY-1',
        amountMinor: '10000',
        currency: 'INR',
        valueDate: '2026-03-10',
        sourceName: 'Demo Gateway',
      },
    ],
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function renderWithProviders(ui: React.ReactElement, initialEntries = [`/orgs/${ORG_ID}/reconciliation`]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('Reconciliation screens', () => {
  beforeEach(() => {
    vi.mocked(useOrg).mockReturnValue({
      orgId: ORG_ID,
      orgName: 'Acme Payments Pvt Ltd',
      role: 'analyst',
      memberships: [],
      switchOrg: vi.fn(),
    });
    vi.mocked(useAuth).mockReturnValue({
      status: 'signedIn',
      user: { id: USER_ID, email: 'analyst@acme.test', displayName: 'Acme Analyst' },
      memberships: [{ orgId: ORG_ID, orgName: 'Acme Payments Pvt Ltd', role: 'analyst' }],
      csrfToken: 'csrf-test-token',
      networkError: null,
      isLoggingOut: false,
      login: vi.fn(),
      logout: vi.fn(),
      refreshMe: vi.fn(),
      retryStartup: vi.fn(),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('hides New run button for reviewer and auditor, and shows it for analyst', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/recon-runs')) {
        return jsonResponse({ items: [makeRun()], nextCursor: null });
      }
      return jsonResponse({
        role: 'analyst',
        organization: {
          id: ORG_ID,
          name: 'Acme Payments Pvt Ltd',
          defaultCurrency: 'INR',
          timezone: 'Asia/Kolkata',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    // Analyst sees New run
    const { unmount } = renderWithProviders(<ReconciliationPage />);
    await waitFor(() => expect(screen.getByRole('button', { name: /new run/i })).toBeInTheDocument());
    unmount();

    // Reviewer sees no New run
    vi.mocked(useOrg).mockReturnValue({ orgId: ORG_ID, orgName: 'Acme', role: 'reviewer', memberships: [], switchOrg: vi.fn() });
    const { unmount: unmountRev } = renderWithProviders(<ReconciliationPage />);
    await waitFor(() => expect(screen.getByText('2026-03-31')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /new run/i })).not.toBeInTheDocument();
    unmountRev();

    // Auditor sees no New run
    vi.mocked(useOrg).mockReturnValue({ orgId: ORG_ID, orgName: 'Acme', role: 'auditor', memberships: [], switchOrg: vi.fn() });
    renderWithProviders(<ReconciliationPage />);
    await waitFor(() => expect(screen.getByText('2026-03-31')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /new run/i })).not.toBeInTheDocument();
  });

  it('paginates run list with Load more', async () => {
    const run2Id = '20000000-0000-4000-8000-000000000002';
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('cursor=page2')) {
        return jsonResponse({
          items: [makeRun({ id: run2Id, asOf: '2026-03-30' })],
          nextCursor: null,
        });
      }
      if (url.includes('/recon-runs')) {
        return jsonResponse({ items: [makeRun()], nextCursor: 'page2' });
      }
      return jsonResponse({
        role: 'analyst',
        organization: {
          id: ORG_ID,
          name: 'Acme',
          defaultCurrency: 'INR',
          timezone: 'Asia/Kolkata',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const user = userEvent.setup();
    renderWithProviders(<ReconciliationPage />);
    await waitFor(() => expect(screen.getByText('2026-03-31')).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /load more/i }));
    await waitFor(() => expect(screen.getByText('2026-03-30')).toBeInTheDocument());
  });

  it('NewRunDialog sends asOf and Idempotency-Key and handles 202, 200 reused, 422, and no_active_rule_set', async () => {
    const user = userEvent.setup();

    // 1. no_active_rule_set blocks submission
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            type: 'about:blank',
            title: 'Not Found',
            status: 404,
            code: 'no_active_rule_set',
            detail: 'No active rule set',
            requestId: 'req-1',
          }),
          { status: 404, headers: { 'Content-Type': 'application/problem+json' } },
        ),
      ),
    );
    const { unmount } = renderWithProviders(
      <NewRunDialog open={true} onOpenChange={vi.fn()} orgId={ORG_ID} orgTimezone="Asia/Kolkata" />,
    );
    await waitFor(() => expect(screen.getByText(/no active rule set/i)).toBeInTheDocument());
    expect(screen.getByRole('button', { name: /start run/i })).toBeDisabled();
    unmount();

    // 2. 200 reused & 422 & 202
    let postCall = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/rule-sets/active')) {
        return jsonResponse({
          id: RULE_SET_ID,
          version: 1,
          config: {
            version: 1,
            exactReference: { fields: ['reference', 'reference_alt'] },
            amountDate: { windowDays: 3, sameDirection: true },
            feeAware: { toleranceMinor: '0', groupBySettlementId: true },
            delay: { expectedDays: 3, maxDays: 7 },
            candidates: { maxPerRecord: 3, minScore: 6000 },
            approval: { reviewerRequiredAboveMinor: '5000000' },
          },
          configHash: 'a'.repeat(64),
          note: null,
          createdBy: { id: USER_ID, email: 'admin@acme.test', displayName: 'Admin' },
          createdAt: '2026-01-01T00:00:00.000Z',
          isActive: true,
          activatedAt: '2026-01-01T00:00:00.000Z',
        });
      }
      if (url.includes('/recon-runs') && init?.method === 'POST') {
        postCall += 1;
        const headers = new Headers(init.headers);
        expect(headers.get('Idempotency-Key')).toBeTruthy();
        if (postCall === 1) {
          return jsonResponse({ run: makeRun(), jobId: null, reused: true }, 200);
        }
        if (postCall === 2) {
          return new Response(
            JSON.stringify({
              type: 'about:blank',
              title: 'Validation Failed',
              status: 422,
              code: 'validation_failed',
              detail: 'Invalid asOf',
              request_id: 'req-422',
              errors: [{ field: 'asOf', code: 'invalid_date', message: 'Invalid date' }],
            }),
            { status: 422, headers: { 'Content-Type': 'application/problem+json' } },
          );
        }
        return jsonResponse({ run: makeRun({ status: 'queued' }), jobId: '70000000-0000-4000-8000-000000000001', reused: false }, 202);
      }
      return jsonResponse({});
    });
    vi.stubGlobal('fetch', fetchMock);

    const onOpenChange = vi.fn();
    renderWithProviders(
      <NewRunDialog open={true} onOpenChange={onOpenChange} orgId={ORG_ID} orgTimezone="Asia/Kolkata" />,
    );
    await waitFor(() => expect(screen.getByText(/rule set/i)).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /start run/i }));
    await waitFor(() => expect(screen.getByText(/an identical run already exists/i)).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /start run/i }));
    await waitFor(() => expect(screen.getByText(/req-422/i)).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /start run/i }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('run detail shows failed state, outcome breakdown integer percents, filtering, and signed difference minus', async () => {
    // 1. Failed run
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes(`/recon-runs/${RUN_ID}`)) {
          return jsonResponse(
            makeRun({
              status: 'failed',
              summary: null,
              transactionCount: null,
              failure: { code: 'duplicate_of_existing_run', message: 'Already succeeded' },
            }),
          );
        }
        return jsonResponse({
          role: 'analyst',
          organization: {
            id: ORG_ID,
            name: 'Acme',
            defaultCurrency: 'INR',
            timezone: 'Asia/Kolkata',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        });
      }),
    );

    const { unmount } = renderWithProviders(
      <Routes>
        <Route path="/orgs/:orgId/reconciliation/:runId" element={<ReconciliationRunDetailPage />} />
      </Routes>,
      [`/orgs/${ORG_ID}/reconciliation/${RUN_ID}`],
    );
    await waitFor(() => expect(screen.getByText('Already succeeded')).toBeInTheDocument());
    unmount();

    // 2. Succeeded run with breakdown + signed difference
    const groupQueries: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes(`/recon-runs/${RUN_ID}/groups`)) {
          groupQueries.push(url);
          return jsonResponse({ items: [makeGroup()], nextCursor: null });
        }
        if (url.includes(`/recon-runs/${RUN_ID}`)) {
          return jsonResponse(makeRun());
        }
        return jsonResponse({
          role: 'analyst',
          organization: {
            id: ORG_ID,
            name: 'Acme',
            defaultCurrency: 'INR',
            timezone: 'Asia/Kolkata',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        });
      }),
    );

    const user = userEvent.setup();
    renderWithProviders(
      <Routes>
        <Route path="/orgs/:orgId/reconciliation/:runId" element={<ReconciliationRunDetailPage />} />
      </Routes>,
      [`/orgs/${ORG_ID}/reconciliation/${RUN_ID}`],
    );

    // 3 / 4 = 75%, 1 / 4 = 25%
    await waitFor(() => expect(screen.getByText('75%')).toBeInTheDocument());
    expect(screen.getByText('25%')).toBeInTheDocument();
    // Signed minus in Difference column
    await waitFor(() => expect(screen.getByText(/−.*5\.00/)).toBeInTheDocument());

    // Clicking Amount mismatch breakdown row filters groups
    const mismatchBtn = screen.getByRole('button', { name: /amount mismatch/i });
    await user.click(mismatchBtn);
    await waitFor(() =>
      expect(groupQueries.some((q) => q.includes('outcome=AMOUNT_MISMATCH'))).toBe(true),
    );
  });
});
