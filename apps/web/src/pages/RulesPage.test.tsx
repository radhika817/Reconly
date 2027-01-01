import { DEFAULT_RULE_SET, type Role, type RuleSetResponse } from '@reconly/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, TooltipProvider } from '../components/ui';
import { AuthProvider } from '../features/auth/AuthProvider';
import { OrgProvider } from '../features/orgs/OrgContext';
import { RulesPage } from './RulesPage';

const ORG_ID = '10000000-0000-4000-8000-000000000001';

const V1_ACTIVE: RuleSetResponse = {
  id: '20000000-0000-4000-8000-000000000001',
  version: 1,
  config: DEFAULT_RULE_SET,
  configHash: 'a'.repeat(64),
  note: 'Initial baseline',
  createdBy: {
    id: '30000000-0000-4000-8000-000000000001',
    email: 'admin@acme.test',
    displayName: 'Acme Admin',
  },
  createdAt: '2026-03-01T10:00:00.000Z',
  isActive: true,
  activatedAt: '2026-03-01T10:05:00.000Z',
};

const V2_DRAFT: RuleSetResponse = {
  id: '20000000-0000-4000-8000-000000000002',
  version: 2,
  config: {
    ...DEFAULT_RULE_SET,
    amountDate: { ...DEFAULT_RULE_SET.amountDate, windowDays: 5 },
    candidates: { ...DEFAULT_RULE_SET.candidates, minScore: 7550 },
  },
  configHash: 'b'.repeat(64),
  note: 'Wider date window for weekend batches',
  createdBy: {
    id: '30000000-0000-4000-8000-000000000001',
    email: 'admin@acme.test',
    displayName: 'Acme Admin',
  },
  createdAt: '2026-03-10T10:00:00.000Z',
  isActive: false,
  activatedAt: null,
};

function renderRulesPage(role: Role, initialEntry = `/orgs/${ORG_ID}/rules`) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={[initialEntry]}>
            <AuthProvider>
              <OrgProvider
                membership={{
                  orgId: ORG_ID,
                  orgName: 'Acme Payments Pvt Ltd',
                  role,
                }}
              >
                <Routes>
                  <Route path="/orgs/:orgId/rules" element={<RulesPage />} />
                </Routes>
              </OrgProvider>
            </AuthProvider>
          </MemoryRouter>
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function mockStandardApi(items: RuleSetResponse[], active: RuleSetResponse | null) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.endsWith(`/api/v1/orgs/${ORG_ID}`)) {
      return new Response(
        JSON.stringify({
          organization: {
            id: ORG_ID,
            name: 'Acme Payments Pvt Ltd',
            slug: 'acme',
            timezone: 'Asia/Kolkata',
            defaultCurrency: 'INR',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          role: 'admin',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith(`/api/v1/orgs/${ORG_ID}/rule-sets/active`)) {
      if (!active) {
        return new Response(
          JSON.stringify({
            type: 'about:blank',
            title: 'Not Found',
            status: 404,
            detail: 'No active rule set',
            code: 'no_active_rule_set',
            request_id: 'req-1',
          }),
          { status: 404, headers: { 'Content-Type': 'application/problem+json' } },
        );
      }
      return new Response(JSON.stringify(active), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes(`/api/v1/orgs/${ORG_ID}/rule-sets?`)) {
      return new Response(
        JSON.stringify({ items, nextCursor: null }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        type: 'about:blank',
        title: 'Unauthorized',
        status: 401,
        detail: 'Not signed in',
        code: 'unauthorized',
        request_id: 'req-0',
      }),
      { status: 401, headers: { 'Content-Type': 'application/problem+json' } },
    );
  });
}

describe('RulesPage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders active rule set, version list, and hides write controls for analysts', async () => {
    mockStandardApi([V2_DRAFT, V1_ACTIVE], V1_ACTIVE);
    renderRulesPage('analyst', `/orgs/${ORG_ID}/rules?version=2`);

    await waitFor(() => {
      expect(screen.getByText('Version 2 details')).toBeInTheDocument();
    });

    expect(screen.getAllByText('v1').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('60.00%').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('75.50%').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole('button', { name: /New version/i })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Activate this version/i }),
    ).not.toBeInTheDocument();

    // Unchanged rows are collapsed behind Show unchanged (8)
    const toggle = screen.getByRole('button', { name: /Show unchanged \(8\)/i });
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: /Hide unchanged \(8\)/i })).toBeInTheDocument();
  });

  it('shows New version and Activate buttons for admin and computes live diff in dialog', async () => {
    mockStandardApi([V2_DRAFT, V1_ACTIVE], V1_ACTIVE);
    renderRulesPage('admin', `/orgs/${ORG_ID}/rules?version=2`);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Activate this version/i })).toBeInTheDocument();
    });

    expect(screen.getByRole('button', { name: /New version/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /New version/i }));
    const createBtn = await screen.findByRole('button', { name: 'Create version' });
    expect(createBtn).toBeDisabled();
    expect(screen.getByText(/No changes from version 2/i)).toBeInTheDocument();

    const windowInput = screen.getByLabelText(/Amount & date window \(days\)/i);
    fireEvent.change(windowInput, { target: { value: '7' } });

    expect(createBtn).toBeEnabled();
    expect(screen.getByText('5 days → 7 days')).toBeInTheDocument();
  });

  it('shows empty state when no rule sets exist', async () => {
    mockStandardApi([], null);
    renderRulesPage('admin');

    await waitFor(() => {
      expect(
        screen.getAllByText(/No rule set yet\. An administrator creates the first version\./i)
          .length,
      ).toBeGreaterThanOrEqual(1);
    });
  });
});

