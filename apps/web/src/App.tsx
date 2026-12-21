import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeftRight,
  FileSpreadsheet,
  GitCompareArrows,
  Scale,
} from 'lucide-react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { AppShell } from './components/layout/AppShell';
import { Button, Panel, Skeleton, StatusDot, ToastProvider, TooltipProvider } from './components/ui';
import { AuthProvider, hadActiveSession, useAuth } from './features/auth/AuthProvider';
import { OrgProvider, useCurrentOrgMembership } from './features/orgs/OrgContext';
import { AuditLogPage } from './pages/AuditLogPage';
import { DesignSystemPage } from './pages/DesignSystemPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { OverviewPage } from './pages/OverviewPage';
import { PhasePlaceholderPage } from './pages/PhasePlaceholderPage';
import { SelectOrganizationPage } from './pages/SelectOrganizationPage';
import { SignInPage, resolvePostLoginPath } from './pages/SignInPage';

const queryClient = new QueryClient();

function AuthLoadingSkeleton() {
  return (
    <div
      aria-label="Loading session"
      className="flex min-h-screen flex-col items-center justify-center bg-bg-page px-4"
    >
      <div className="w-full max-w-[360px] rounded-[var(--radius-lg)] border border-border bg-surface p-5">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="mt-3 h-3.5 w-48" />
        <Skeleton className="mt-4 h-8 w-full" />
      </div>
    </div>
  );
}

function RequireAuth() {
  const { status, networkError, isLoggingOut, retryStartup } = useAuth();
  const location = useLocation();

  if (networkError) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-bg-page px-4">
        <div className="w-full max-w-[400px]">
          <Panel>
            <div role="alert" className="flex flex-col gap-3">
              <div className="flex items-center gap-2">
                <StatusDot variant="danger" />
                <p className="text-[14px] font-semibold text-text-primary">
                  Cannot reach the server
                </p>
              </div>
              <p className="text-[13px] text-text-secondary">{networkError.message}</p>
              <div>
                <Button variant="secondary" size="sm" onClick={retryStartup}>
                  Retry
                </Button>
              </div>
            </div>
          </Panel>
        </div>
      </div>
    );
  }

  if (status === 'loading') {
    return <AuthLoadingSkeleton />;
  }

  if (status === 'signedOut') {
    if (isLoggingOut) {
      return <Navigate to="/sign-in" replace />;
    }
    const returnTo = `${location.pathname}${location.search}${location.hash}`;
    const state = hadActiveSession() ? { reason: 'expired', returnTo } : { returnTo };
    return <Navigate to="/sign-in" replace state={state} />;
  }

  return <Outlet />;
}

function RootRedirect() {
  const { memberships } = useAuth();
  const target = resolvePostLoginPath(memberships, null);
  return <Navigate to={target} replace />;
}

function OrgScopeLayout() {
  const membership = useCurrentOrgMembership();
  if (!membership) {
    return <NotFoundPage />;
  }

  return (
    <OrgProvider membership={membership}>
      <AppShell>
        <Outlet />
      </AppShell>
    </OrgProvider>
  );
}

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/sign-in" element={<SignInPage />} />
      <Route path="/design" element={<DesignSystemPage />} />

      <Route element={<RequireAuth />}>
        <Route path="/" element={<RootRedirect />} />
        <Route path="/select-organization" element={<SelectOrganizationPage />} />

        <Route path="/orgs/:orgId" element={<OrgScopeLayout />}>
          <Route index element={<Navigate to="overview" replace />} />
          <Route path="overview" element={<OverviewPage />} />
          <Route
            path="imports"
            element={
              <PhasePlaceholderPage
                title="Imports"
                description="Upload, preview, map, and validate gateway and bank CSV files."
                phaseLabel="Arrives in Phase 2"
                emptyDescription="Multi-source CSV ingestion, header fingerprinting, and idempotent batch commits will be available in Phase 2."
                icon={<FileSpreadsheet className="h-4 w-4" strokeWidth={1.5} />}
              />
            }
          />
          <Route
            path="transactions"
            element={
              <PhasePlaceholderPage
                title="Transactions"
                description="Search and inspect normalized gateway and bank records."
                phaseLabel="Arrives in Phase 2"
                emptyDescription="Server-side filtered transaction explorer with raw source payload inspection will be available in Phase 2."
                icon={<ArrowLeftRight className="h-4 w-4" strokeWidth={1.5} />}
              />
            }
          />
          <Route
            path="reconciliation"
            element={
              <PhasePlaceholderPage
                title="Reconciliation"
                description="Run deterministic matching and inspect match groups."
                phaseLabel="Arrives in Phase 3"
                emptyDescription="Fingerprinted reconciliation runs, stage-by-stage matching results, and group inspection will be available in Phase 3."
                icon={<GitCompareArrows className="h-4 w-4" strokeWidth={1.5} />}
              />
            }
          />
          <Route
            path="exceptions"
            element={
              <PhasePlaceholderPage
                title="Exceptions"
                description="Investigate discrepancies, assign owners, and record approvals."
                phaseLabel="Arrives in Phase 4"
                emptyDescription="Exception queues, four-eyes resolution workflows, and evidence-backed investigation will be available in Phase 4."
                icon={<AlertTriangle className="h-4 w-4" strokeWidth={1.5} />}
              />
            }
          />
          <Route
            path="rules"
            element={
              <PhasePlaceholderPage
                title="Rules"
                description="Review and activate versioned reconciliation rule sets."
                phaseLabel="Arrives in Phase 3"
                emptyDescription="Immutable rule set versioning and activation controls will be available in Phase 3."
                icon={<Scale className="h-4 w-4" strokeWidth={1.5} />}
              />
            }
          />
          <Route path="audit" element={<AuditLogPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>

      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ToastProvider>
          <BrowserRouter>
            <AuthProvider>
              <AppRoutes />
            </AuthProvider>
          </BrowserRouter>
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}
