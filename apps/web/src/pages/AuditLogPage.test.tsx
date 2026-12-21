import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, TooltipProvider } from '../components/ui';
import { AuthProvider } from '../features/auth/AuthProvider';
import { OrgProvider } from '../features/orgs/OrgContext';
import { AuditLogPage } from './AuditLogPage';

const ACME_ID = '10000000-0000-4000-8000-000000000001';

function renderAuditPage(role: 'analyst' | 'auditor') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ToastProvider>
          <MemoryRouter>
            <AuthProvider>
              <OrgProvider
                membership={{
                  orgId: ACME_ID,
                  orgName: 'Acme Payments Pvt Ltd',
                  role,
                }}
              >
                <AuditLogPage />
              </OrgProvider>
            </AuthProvider>
          </MemoryRouter>
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('AuditLogPage', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders no-access state for analyst without calling audit-events endpoint', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          type: 'about:blank',
          title: 'Unauthorized',
          status: 401,
          detail: 'Not signed in',
          code: 'unauthorized',
          request_id: 'req-1',
        }),
        { status: 401, headers: { 'Content-Type': 'application/problem+json' } },
      ),
    );

    renderAuditPage('analyst');

    expect(screen.getByText("You don't have access to this page")).toBeInTheDocument();
    expect(screen.getByText(/Analyst/i)).toBeInTheDocument();

    const calledUrls = fetchSpy.mock.calls.map((c) => String(c[0]));
    expect(calledUrls.some((u) => u.includes('audit-events'))).toBe(false);
  });

  it('renders audit rows and paginates with cursor on Load more', async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/me')) {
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
      }
      if (url.endsWith(`/api/v1/orgs/${ACME_ID}`)) {
        return new Response(
          JSON.stringify({
            organization: {
              id: ACME_ID,
              name: 'Acme Payments Pvt Ltd',
              defaultCurrency: 'INR',
              timezone: 'Asia/Kolkata',
              createdAt: '2026-12-20T00:00:00.000Z',
            },
            role: 'auditor',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes(`/api/v1/orgs/${ACME_ID}/audit-events`) && !url.includes('cursor=')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: '30000000-0000-4000-8000-000000000001',
                orgId: ACME_ID,
                actorId: null,
                actorEmail: null,
                actorDisplayName: null,
                action: 'membership.granted',
                entityType: 'membership',
                entityId: '40000000-0000-4000-8000-000000000001',
                before: null,
                after: { role: 'analyst' },
                requestId: 'req-page-1',
                createdAt: '2026-12-21T10:00:00.000Z',
              },
            ],
            nextCursor: 'cursor-page-2',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('cursor=cursor-page-2')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: '30000000-0000-4000-8000-000000000002',
                orgId: ACME_ID,
                actorId: '20000000-0000-4000-8000-000000000001',
                actorEmail: 'admin@acme.test',
                actorDisplayName: 'Acme Admin',
                action: 'rule_set.activated',
                entityType: 'rule_set',
                entityId: '40000000-0000-4000-8000-000000000002',
                before: { version: 1 },
                after: { version: 2 },
                requestId: 'req-page-2',
                createdAt: '2026-12-21T09:00:00.000Z',
              },
            ],
            nextCursor: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(null, { status: 404 });
    });

    renderAuditPage('auditor');

    await waitFor(() => {
      expect(screen.getByText('membership.granted')).toBeInTheDocument();
      expect(screen.getByText('System')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Load more' }));

    await waitFor(() => {
      expect(screen.getByText('rule_set.activated')).toBeInTheDocument();
      expect(screen.getByText('admin@acme.test')).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });
});

