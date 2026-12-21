import { ACTIONS, ROLES, can } from '@reconly/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiFetch, setCsrfToken } from '../../lib/api';
import { SignInPage } from '../../pages/SignInPage';
import { OrgProvider } from '../orgs/OrgContext';
import { AuthProvider, useAuth } from './AuthProvider';
import { usePermission } from './permissions';
import { sanitizeReturnTo } from './returnTo';

const ACME_ID = '10000000-0000-4000-8000-000000000001';

function LocationDisplay() {
  const location = useLocation();
  const state = location.state as { reason?: string; returnTo?: string } | null;
  return (
    <div>
      <span data-testid="path">{location.pathname}</span>
      <span data-testid="reason">{state?.reason ?? ''}</span>
      <span data-testid="returnTo">{state?.returnTo ?? ''}</span>
    </div>
  );
}

function renderWithAuth(initialEntry = '/sign-in') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <AuthProvider>
          <Routes>
            <Route path="/sign-in" element={<SignInPage />} />
            <Route path="/orgs/:orgId/overview" element={<LocationDisplay />} />
            <Route path="*" element={<LocationDisplay />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Auth, SignInPage, returnTo, and usePermission', () => {
  afterEach(() => {
    setCsrfToken(null);
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('sanitizeReturnTo accepts /orgs/... paths and rejects external or protocol-relative URLs', () => {
    expect(sanitizeReturnTo('/orgs/10000000-0000-4000-8000-000000000001/audit')).toBe(
      '/orgs/10000000-0000-4000-8000-000000000001/audit',
    );
    expect(sanitizeReturnTo('https://evil.test')).toBeNull();
    expect(sanitizeReturnTo('//evil.test')).toBeNull();
    expect(sanitizeReturnTo('javascript:alert(1)')).toBeNull();
  });

  it('handles login success path and navigates to org overview', async () => {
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
            request_id: 'req-me-1',
          }),
          { status: 401, headers: { 'Content-Type': 'application/problem+json' } },
        );
      }
      if (url.endsWith('/api/v1/auth/login')) {
        return new Response(
          JSON.stringify({
            user: {
              id: '20000000-0000-4000-8000-000000000001',
              email: 'analyst@acme.test',
              displayName: 'Acme Analyst',
            },
            memberships: [
              { orgId: ACME_ID, orgName: 'Acme Payments Pvt Ltd', role: 'analyst' },
            ],
            csrfToken: 'csrf-tok-1',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(null, { status: 404 });
    });

    renderWithAuth('/sign-in');

    await user.type(screen.getByLabelText('Email'), 'analyst@acme.test');
    await user.type(screen.getByLabelText('Password'), 'Password123!');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => {
      expect(screen.getByTestId('path')).toHaveTextContent(`/orgs/${ACME_ID}/overview`);
    });
  });

  it('shows generic error message on invalid credentials (401)', async () => {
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
            request_id: 'req-me-1',
          }),
          { status: 401, headers: { 'Content-Type': 'application/problem+json' } },
        );
      }
      return new Response(
        JSON.stringify({
          type: 'about:blank',
          title: 'Unauthorized',
          status: 401,
          detail: 'Invalid email or password',
          code: 'invalid_credentials',
          request_id: 'req-login-401',
        }),
        { status: 401, headers: { 'Content-Type': 'application/problem+json' } },
      );
    });

    renderWithAuth('/sign-in');

    await user.type(screen.getByLabelText('Email'), 'analyst@acme.test');
    await user.type(screen.getByLabelText('Password'), 'wrong');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Email or password is incorrect.');
    });
  });

  it('shows wait time from Retry-After on 429 too_many_attempts', async () => {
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
            request_id: 'req-me-1',
          }),
          { status: 401, headers: { 'Content-Type': 'application/problem+json' } },
        );
      }
      return new Response(
        JSON.stringify({
          type: 'about:blank',
          title: 'Too Many Requests',
          status: 429,
          detail: 'Too many attempts',
          code: 'too_many_attempts',
          request_id: 'req-login-429',
        }),
        {
          status: 429,
          headers: {
            'Content-Type': 'application/problem+json',
            'Retry-After': '900',
          },
        },
      );
    });

    renderWithAuth('/sign-in');

    await user.type(screen.getByLabelText('Email'), 'analyst@acme.test');
    await user.type(screen.getByLabelText('Password'), 'wrong');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Too many attempts. Try again in 15 minutes.',
      );
    });
  });

  it('redirects to /sign-in with reason expired when an authenticated call returns 401', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/me')) {
        return new Response(
          JSON.stringify({
            user: {
              id: '20000000-0000-4000-8000-000000000001',
              email: 'auditor@acme.test',
              displayName: 'Acme Auditor',
            },
            memberships: [{ orgId: ACME_ID, orgName: 'Acme Payments Pvt Ltd', role: 'auditor' }],
            csrfToken: 'csrf-tok-1',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          type: 'about:blank',
          title: 'Unauthorized',
          status: 401,
          detail: 'Session expired',
          code: 'unauthorized',
          request_id: 'req-expired',
        }),
        { status: 401, headers: { 'Content-Type': 'application/problem+json' } },
      );
    });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    function Trigger401() {
      const { status } = useAuth();
      if (status !== 'signedIn') {
        return <div>Loading...</div>;
      }
      return (
        <button
          type="button"
          onClick={() => {
            void apiFetch(`/orgs/${ACME_ID}/audit-events`).catch(() => undefined);
          }}
        >
          Trigger
        </button>
      );
    }

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/orgs/${ACME_ID}/audit`]}>
          <AuthProvider>
            <Routes>
              <Route
                path="/sign-in"
                element={
                  <>
                    <SignInPage />
                    <LocationDisplay />
                  </>
                }
              />
              <Route path="/orgs/:orgId/audit" element={<Trigger401 />} />
            </Routes>
          </AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByText('Trigger')).toBeInTheDocument());
    fireEvent.click(screen.getByText('Trigger'));

    await waitFor(
      () => {
        expect(screen.getByTestId('path')).toHaveTextContent('/sign-in');
        expect(
          screen.getByText('Your session expired. Sign in again to continue.'),
        ).toBeInTheDocument();
      },
      { timeout: 3000 },
    );
  });

  it('usePermission matches the shared permission matrix for all four roles', () => {
    const client = new QueryClient();
    for (const role of ROLES) {
      const wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <AuthProvider>
              <OrgProvider
                membership={{
                  orgId: ACME_ID,
                  orgName: 'Acme Payments Pvt Ltd',
                  role,
                }}
              >
                {children}
              </OrgProvider>
            </AuthProvider>
          </MemoryRouter>
        </QueryClientProvider>
      );

      for (const action of ACTIONS) {
        const { result } = renderHook(() => usePermission(action), { wrapper });
        expect(result.current).toBe(can(role, action));
      }
    }
  });
});

