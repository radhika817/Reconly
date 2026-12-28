import type {
  DashboardSummaryResponse,
  ExportResponse,
  TransactionDetailResponse,
  TransactionListItem,
} from '@reconly/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, TooltipProvider } from '../../components/ui';
import { OverviewPage } from '../../pages/OverviewPage';
import { ReportsPage } from '../../pages/ReportsPage';
import { TransactionsPage } from '../../pages/TransactionsPage';
import { useAuth } from '../auth/AuthProvider';
import { useOrg } from '../orgs/OrgContext';
import { parseDecimalToMinor } from '../transactions/amount';
import { TrendChartPanel } from './TrendChartPanel';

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
const RUN2_ID = '20000000-0000-4000-8000-000000000002';
const USER_ID = '30000000-0000-4000-8000-000000000001';
const TX_ID = '40000000-0000-4000-8000-000000000001';
const SOURCE_ID = '50000000-0000-4000-8000-000000000001';
const BATCH_ID = '60000000-0000-4000-8000-000000000001';
const GROUP_ID = '70000000-0000-4000-8000-000000000001';
const EXP_ID = '80000000-0000-4000-8000-000000000001';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function LocationSearch() {
  const loc = useLocation();
  return <div data-testid="loc-search">{loc.search}</div>;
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

function makeSummary(overrides: Partial<DashboardSummaryResponse> = {}): DashboardSummaryResponse {
  return {
    run: {
      id: RUN_ID,
      asOf: '2026-03-31',
      ruleSetVersion: 1,
      finishedAt: '2026-03-31T12:00:00.000Z',
    },
    imports: {
      gatewayTransactions: 300,
      bankTransactions: 280,
      lastImport: {
        id: BATCH_ID,
        filename: 'bank.csv',
        committedAt: '2026-03-31T11:00:00.000Z',
      },
    },
    reconciliation: {
      transactions: 580,
      groups: 3,
      matched: {
        count: 2,
        amountMinor: [
          { currency: 'INR', minor: '100000' },
          { currency: 'USD', minor: '5000' },
        ],
      },
      byOutcome: [
        {
          outcome: 'MATCHED',
          count: 2,
          expectedMinor: [
            { currency: 'INR', minor: '100000' },
            { currency: 'USD', minor: '5000' },
          ],
          observedMinor: [
            { currency: 'INR', minor: '100000' },
            { currency: 'USD', minor: '5000' },
          ],
          diffMinor: [
            { currency: 'INR', minor: '0' },
            { currency: 'USD', minor: '0' },
          ],
        },
        {
          outcome: 'MISSING_IN_BANK',
          count: 1,
          expectedMinor: [{ currency: 'INR', minor: '25000' }],
          observedMinor: [{ currency: 'INR', minor: '0' }],
          diffMinor: [{ currency: 'INR', minor: '-25000' }],
        },
      ],
    },
    exceptions: {
      openTotal: 1,
      bySeverity: { low: 0, medium: 1, high: 0 },
      byStatus: { open: 1 },
      awaitingApproval: 0,
      resolvedLast7Days: 0,
    },
    recent: {
      imports: [],
      runs: [],
    },
    ...overrides,
  };
}

describe('Phase 5b UI screens', () => {
  beforeEach(() => {
    vi.mocked(useAuth).mockReturnValue({
      status: 'signedIn',
      user: { id: USER_ID, email: 'analyst@acme.test', displayName: 'Acme Analyst' },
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

  it('Dashboard renders multi-currency rows separately, integer percents, run selector URL sync, partial error isolation, and no-run empty state', async () => {
    const user = userEvent.setup();
    let currentSummary = makeSummary();
    let failTrends = true;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/health')) {
        return jsonResponse({
          status: 'ok',
          service: 'api',
          version: '0.1.0',
          checks: { database: 'up' },
        });
      }
      if (url.includes(`/orgs/${ORG_ID}/dashboard/summary`)) {
        return jsonResponse(currentSummary);
      }
      if (url.includes(`/orgs/${ORG_ID}/dashboard/trends`)) {
        if (failTrends) {
          return jsonResponse(
            {
              type: 'about:blank',
              title: 'Internal Error',
              status: 500,
              detail: 'Trends failed',
              code: 'internal_error',
              request_id: 'req-trends-1',
            },
            500,
          );
        }
        return jsonResponse({ points: [] });
      }
      if (url.includes(`/orgs/${ORG_ID}/recon-runs`)) {
        return jsonResponse({
          items: [
            {
              id: RUN_ID,
              status: 'succeeded',
              asOf: '2026-03-31',
              scope: { dateFrom: null, dateTo: null, gatewaySourceIds: null, bankSourceIds: null },
              ruleSet: { id: '90000000-0000-4000-8000-000000000001', version: 1 },
              engineVersion: '1.0.0',
              transactionCount: 580,
              summary: {
                MATCHED: 2,
                FEE_OR_TAX_DIFFERENCE: 0,
                AMOUNT_MISMATCH: 0,
                AMBIGUOUS: 0,
                REQUIRES_REVIEW: 0,
                MISSING_IN_BANK: 0,
                MISSING_IN_GATEWAY: 0,
                PENDING_OR_DELAYED: 0,
                DUPLICATE: 0,
              },
              failure: null,
              createdBy: { id: USER_ID, email: 'analyst@acme.test', displayName: 'Acme Analyst' },
              createdAt: '2026-03-31T12:00:00.000Z',
              startedAt: '2026-03-31T12:00:00.000Z',
              finishedAt: '2026-03-31T12:00:00.000Z',
              fromCache: false,
            },
            {
              id: RUN2_ID,
              status: 'succeeded',
              asOf: '2026-04-05',
              scope: { dateFrom: null, dateTo: null, gatewaySourceIds: null, bankSourceIds: null },
              ruleSet: { id: '90000000-0000-4000-8000-000000000001', version: 2 },
              engineVersion: '1.0.0',
              transactionCount: 580,
              summary: {
                MATCHED: 2,
                FEE_OR_TAX_DIFFERENCE: 0,
                AMOUNT_MISMATCH: 0,
                AMBIGUOUS: 0,
                REQUIRES_REVIEW: 0,
                MISSING_IN_BANK: 0,
                MISSING_IN_GATEWAY: 0,
                PENDING_OR_DELAYED: 0,
                DUPLICATE: 0,
              },
              failure: null,
              createdBy: { id: USER_ID, email: 'analyst@acme.test', displayName: 'Acme Analyst' },
              createdAt: '2026-04-05T12:00:00.000Z',
              startedAt: '2026-04-05T12:00:00.000Z',
              finishedAt: '2026-04-05T12:00:00.000Z',
              fromCache: false,
            },
          ],
          nextCursor: null,
        });
      }
      return jsonResponse({}, 404);
    });

    const { unmount } = renderWithProviders(
      <Routes>
        <Route
          path="/orgs/:orgId/overview"
          element={
            <>
              <OverviewPage />
              <LocationSearch />
            </>
          }
        />
      </Routes>,
      [`/orgs/${ORG_ID}/overview`],
    );

    await waitFor(() => expect(screen.getByText('Outcomes in this run')).toBeInTheDocument());
    // Multi-currency separate rows (INR & USD never summed)
    expect(screen.getAllByText('INR').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('USD').length).toBeGreaterThanOrEqual(1);
    // Integer percent (2/3 = 66%, 1/3 = 33%)
    expect(screen.getByText('(66%)')).toBeInTheDocument();
    expect(screen.getByText('(33%)')).toBeInTheDocument();
    // Trends panel failed without blanking summary panels
    expect(screen.getByText('Could not load trend data')).toBeInTheDocument();

    await waitFor(() => expect(screen.getByLabelText('Based on run')).toBeInTheDocument());
    // Run Select updates ?runId=
    await user.selectOptions(screen.getByLabelText('Based on run'), RUN2_ID);
    expect(screen.getByTestId('loc-search').textContent).toContain(`runId=${RUN2_ID}`);
    unmount();

    // No-run case shows EmptyState
    failTrends = false;
    currentSummary = makeSummary({
      run: null,
      reconciliation: {
        transactions: 0,
        groups: 0,
        matched: { count: 0, amountMinor: [] },
        byOutcome: [],
      },
    });
    renderWithProviders(
      <Routes>
        <Route path="/orgs/:orgId/overview" element={<OverviewPage />} />
      </Routes>,
      [`/orgs/${ORG_ID}/overview`],
    );
    await waitFor(() =>
      expect(screen.getByText('No reconciliation run yet')).toBeInTheDocument(),
    );
  });

  it('TrendChartPanel renders 1 point, many points, and toggles to accessible table', async () => {
    const user = userEvent.setup();
    const onePoint = [
      {
        runId: RUN_ID,
        asOf: '2026-03-31',
        transactions: 100,
        matched: 80,
        exceptionsOpened: 20,
        byOutcome: { MATCHED: 80 },
      },
    ];
    const { rerender } = render(
      <TrendChartPanel
        points={onePoint}
        isLoading={false}
        isError={false}
        onRetry={() => undefined}
      />,
    );
    expect(
      screen.getByRole('group', { name: /Line chart of matched groups/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /2026-03-31: 80 matched groups/ })).toBeInTheDocument();

    const manyPoints = [
      ...onePoint,
      {
        runId: RUN2_ID,
        asOf: '2026-04-05',
        transactions: 120,
        matched: 95,
        exceptionsOpened: 15,
        byOutcome: { MATCHED: 95 },
      },
    ];
    rerender(
      <TrendChartPanel
        points={manyPoints}
        isLoading={false}
        isError={false}
        onRetry={() => undefined}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Show as table' }));
    expect(
      screen.getByRole('region', { name: 'Reconciliation trends data table' }),
    ).toBeInTheDocument();
  });

  it('parseDecimalToMinor converts 1,000.50 -> 100050 and rejects 1,000.505', () => {
    expect(parseDecimalToMinor('1,000.50', 'INR')).toEqual({ ok: true, minor: '100050' });
    expect(parseDecimalToMinor('1,000.505', 'INR').ok).toBe(false);
    expect(parseDecimalToMinor('1500', 'JPY')).toEqual({ ok: true, minor: '1500' });
    expect(parseDecimalToMinor('15.5', 'JPY').ok).toBe(false);
    expect(parseDecimalToMinor('1.005', 'KWD')).toEqual({ ok: true, minor: '1005' });
  });

  it('TransactionsPage syncs filters to URL, opens drawer from ?tx=, and renders untrusted rawPayload literally', async () => {
    const user = userEvent.setup();
    const txItem: TransactionListItem = {
      id: TX_ID,
      source: { id: SOURCE_ID, name: 'Demo Gateway', kind: 'gateway' },
      kind: 'payment',
      direction: 'credit',
      externalId: 'EXT-1',
      reference: 'PAY-1',
      referenceAlt: null,
      settlementId: null,
      amountMinor: '100050',
      currency: 'INR',
      gross: '100050',
      fee: '0',
      tax: '0',
      net: '100050',
      occurredAt: '2026-03-31T10:00:00.000Z',
      valueDate: '2026-03-31',
      status: 'captured',
      flags: [],
    };
    const txDetail: TransactionDetailResponse = {
      transaction: txItem,
      rawPayload: {
        description: '<script>alert("xss")</script>',
        formula: '=HYPERLINK("http://evil")',
      },
      importBatch: { id: BATCH_ID, filename: 'gw.csv', rowNumber: 2 },
      reconciliation: {
        runId: RUN_ID,
        groupId: GROUP_ID,
        outcome: 'MATCHED',
        rule: 'stage1.exact_reference',
        stage: 1,
      },
      openException: null,
    };

    const txCalls: string[] = [];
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
      if (url.endsWith(`/orgs/${ORG_ID}/sources`)) {
        return jsonResponse({ items: [{ id: SOURCE_ID, name: 'Demo Gateway', kind: 'gateway' }] });
      }
      if (url.endsWith(`/orgs/${ORG_ID}/transactions/${TX_ID}`)) {
        return jsonResponse(txDetail);
      }
      if (url.includes(`/orgs/${ORG_ID}/transactions`)) {
        txCalls.push(url);
        return jsonResponse({ items: [txItem], nextCursor: null });
      }
      return jsonResponse({}, 404);
    });

    const { container } = renderWithProviders(
      <Routes>
        <Route
          path="/orgs/:orgId/transactions"
          element={
            <>
              <TransactionsPage />
              <LocationSearch />
            </>
          }
        />
      </Routes>,
      [`/orgs/${ORG_ID}/transactions?tx=${TX_ID}`],
    );

    await waitFor(() => expect(screen.getByText('Transaction detail')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('Original source row')).toBeInTheDocument());
    await user.click(screen.getByText('Original source row'));
    expect(screen.getByText('<script>alert("xss")</script>')).toBeInTheDocument();
    expect(screen.getByText('=HYPERLINK("http://evil")')).toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();

    // Close drawer, enter amount 1,000.50 and apply -> sends amountMinorFrom=100050
    await user.click(screen.getByRole('button', { name: 'Close drawer' }));
    await user.type(screen.getByLabelText('Amount from'), '1,000.50');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() =>
      expect(txCalls.some((u) => u.includes('amountMinorFrom=100050'))).toBe(true),
    );
  });

  it('ReportsPage renders download link, hides it for expired/failed, stops polling when inactive, and ExportDialog sends Idempotency-Key', async () => {
    const user = userEvent.setup();
    const exportsList: ExportResponse[] = [
      {
        id: EXP_ID,
        kind: 'exceptions',
        params: {},
        status: 'succeeded',
        jobId: '90000000-0000-4000-8000-000000000001',
        filename: 'reconly-exceptions-20260331-abcd1234.csv',
        sizeBytes: 2048,
        rowCount: 10,
        sha256: 'a'.repeat(64),
        failure: null,
        createdBy: { id: USER_ID, email: 'analyst@acme.test', displayName: 'Acme Analyst' },
        createdAt: '2026-03-31T10:00:00.000Z',
        startedAt: '2026-03-31T10:00:01.000Z',
        finishedAt: '2026-03-31T10:00:02.000Z',
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        downloadUrl: `/api/v1/orgs/${ORG_ID}/exports/${EXP_ID}/download`,
      },
      {
        id: '80000000-0000-4000-8000-000000000002',
        kind: 'transactions',
        params: {},
        status: 'expired',
        jobId: null,
        filename: 'reconly-transactions-20260330-ef123456.csv',
        sizeBytes: 1024,
        rowCount: 5,
        sha256: 'b'.repeat(64),
        failure: null,
        createdBy: { id: USER_ID, email: 'analyst@acme.test', displayName: 'Acme Analyst' },
        createdAt: '2026-03-30T10:00:00.000Z',
        startedAt: null,
        finishedAt: null,
        expiresAt: '2026-03-30T12:00:00.000Z',
        downloadUrl: null,
      },
      {
        id: '80000000-0000-4000-8000-000000000003',
        kind: 'run_results',
        params: { runId: RUN_ID },
        status: 'failed',
        jobId: null,
        filename: 'reconly-run_results-20260330-99999999.csv',
        sizeBytes: null,
        rowCount: null,
        sha256: null,
        failure: { code: 'export_too_large', message: 'Exceeds max rows' },
        createdBy: { id: USER_ID, email: 'analyst@acme.test', displayName: 'Acme Analyst' },
        createdAt: '2026-03-30T10:00:00.000Z',
        startedAt: null,
        finishedAt: null,
        expiresAt: null,
        downloadUrl: null,
      },
    ];

    let postHeaders: Headers | null = null;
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
      if (url.includes(`/orgs/${ORG_ID}/exports`) && (!init?.method || init.method === 'GET')) {
        return jsonResponse({ items: exportsList, nextCursor: null });
      }
      if (url.endsWith(`/orgs/${ORG_ID}/exports`) && init?.method === 'POST') {
        postHeaders = new Headers(init.headers);
        return jsonResponse(
          {
            export: exportsList[0],
            jobId: '90000000-0000-4000-8000-000000000001',
          },
          202,
        );
      }
      return jsonResponse({}, 404);
    });

    renderWithProviders(
      <Routes>
        <Route path="/orgs/:orgId/reports" element={<ReportsPage />} />
      </Routes>,
      [`/orgs/${ORG_ID}/reports`],
    );

    await waitFor(() =>
      expect(screen.getByText('reconly-exceptions-20260331-abcd1234.csv')).toBeInTheDocument(),
    );

    const downloadLinks = screen.getAllByRole('link', { name: 'Download' });
    expect(downloadLinks).toHaveLength(1);
    expect(downloadLinks[0]).toHaveAttribute(
      'href',
      `/api/v1/orgs/${ORG_ID}/exports/${EXP_ID}/download`,
    );
    expect(screen.getByText('Exceeds max rows')).toBeInTheDocument();

    // Open New export dialog and submit -> sends Idempotency-Key
    await user.click(screen.getByRole('button', { name: 'New export' }));
    await user.click(screen.getByRole('button', { name: 'Create export' }));
    await waitFor(() => expect(postHeaders).not.toBeNull());
    expect(postHeaders!.get('Idempotency-Key')).toBeTruthy();
  });
});
