import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../features/auth/AuthProvider';
import { OrgProvider } from '../features/orgs/OrgContext';
import { OverviewPage } from './OverviewPage';

function renderOverview() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AuthProvider>
          <OrgProvider
            membership={{
              orgId: '10000000-0000-4000-8000-000000000001',
              orgName: 'Acme Payments Pvt Ltd',
              role: 'analyst',
            }}
          >
            <OverviewPage />
          </OrgProvider>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('OverviewPage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders API and database status when health endpoint succeeds', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/health')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            service: 'api',
            version: '0.1.0',
            checks: { database: 'up' },
          }),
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
          request_id: 'req-1',
        }),
        { status: 401, headers: { 'Content-Type': 'application/problem+json' } },
      );
    });

    renderOverview();

    await waitFor(() => {
      expect(screen.getByText('Operational')).toBeInTheDocument();
      expect(screen.getByText('Connected')).toBeInTheDocument();
      expect(screen.getByText('Your access')).toBeInTheDocument();
    });
  });

  it('renders clear error state when API is unreachable', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Network error'));

    renderOverview();

    await waitFor(() => {
      expect(screen.getAllByRole('alert').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText('API is unreachable')).toBeInTheDocument();
    });
  });
});
