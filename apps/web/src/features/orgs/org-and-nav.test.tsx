import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppShell } from '../../components/layout/AppShell';
import { TooltipProvider } from '../../components/ui';
import { queryKeys } from '../../lib/queryKeys';
import { AuthProvider } from '../auth/AuthProvider';
import { OrgProvider, useCurrentOrgMembership } from './OrgContext';

const ACME_ID = '10000000-0000-4000-8000-000000000001';
const NORTHWIND_ID = '10000000-0000-4000-8000-000000000002';

function OrgLayout({ children }: { children: React.ReactNode }) {
  const membership = useCurrentOrgMembership();
  if (!membership) {
    return <div>Not Found</div>;
  }
  return (
    <OrgProvider membership={membership}>
      <AppShell>{children}</AppShell>
    </OrgProvider>
  );
}

function PathTracker() {
  const loc = useLocation();
  return <div data-testid="current-path">{loc.pathname}</div>;
}

describe('Organization switching and permission-aware navigation', () => {
  afterEach(() => {
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('hides Audit log nav item for analyst and shows it for auditor', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          user: {
            id: '20000000-0000-4000-8000-000000000001',
            email: 'user@acme.test',
            displayName: 'Test User',
          },
          memberships: [
            { orgId: ACME_ID, orgName: 'Acme Payments Pvt Ltd', role: 'analyst' },
            { orgId: NORTHWIND_ID, orgName: 'Northwind Retail', role: 'auditor' },
          ],
          csrfToken: 'csrf-1',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <MemoryRouter initialEntries={[`/orgs/${ACME_ID}/overview`]}>
            <AuthProvider>
              <Routes>
                <Route
                  path="/orgs/:orgId/*"
                  element={
                    <OrgLayout>
                      <PathTracker />
                    </OrgLayout>
                  }
                />
              </Routes>
            </AuthProvider>
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole('link', { name: 'Overview' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('link', { name: 'Audit log' })).not.toBeInTheDocument();

    // Switch to Northwind where user is auditor
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /Switch organization/i }));
    await user.click(await screen.findByText('Northwind Retail'));

    await waitFor(() => {
      expect(screen.getByTestId('current-path')).toHaveTextContent(
        `/orgs/${NORTHWIND_ID}/overview`,
      );
      expect(screen.getByRole('link', { name: 'Audit log' })).toBeInTheDocument();
    });
  });

  it('preserves section and clears org-scoped cache when switching organizations', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          user: {
            id: '20000000-0000-4000-8000-000000000006',
            email: 'multi@reconly.test',
            displayName: 'Multi-Org User',
          },
          memberships: [
            { orgId: ACME_ID, orgName: 'Acme Payments Pvt Ltd', role: 'analyst' },
            { orgId: NORTHWIND_ID, orgName: 'Northwind Retail', role: 'reviewer' },
          ],
          csrfToken: 'csrf-1',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(queryKeys.orgDetail(ACME_ID), { cached: true });

    const user = userEvent.setup();
    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <MemoryRouter initialEntries={[`/orgs/${ACME_ID}/exceptions`]}>
            <AuthProvider>
              <Routes>
                <Route
                  path="/orgs/:orgId/*"
                  element={
                    <OrgLayout>
                      <PathTracker />
                    </OrgLayout>
                  }
                />
              </Routes>
            </AuthProvider>
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('current-path')).toHaveTextContent(`/orgs/${ACME_ID}/exceptions`);
    });

    await user.click(screen.getByRole('button', { name: /Switch organization/i }));
    await user.click(await screen.findByText('Northwind Retail'));

    await waitFor(() => {
      expect(screen.getByTestId('current-path')).toHaveTextContent(
        `/orgs/${NORTHWIND_ID}/exceptions`,
      );
    });
    expect(client.getQueryData(queryKeys.orgDetail(ACME_ID))).toBeUndefined();
    expect(window.localStorage.getItem('reconly.lastOrg')).toBe(NORTHWIND_ID);
  });
});

