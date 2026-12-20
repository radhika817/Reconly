import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeftRight,
  FileSpreadsheet,
  GitCompareArrows,
  Scale,
  ScrollText,
} from 'lucide-react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/layout/AppShell';
import { ToastProvider, TooltipProvider } from './components/ui';
import { DesignSystemPage } from './pages/DesignSystemPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { OverviewPage } from './pages/OverviewPage';
import { PhasePlaceholderPage } from './pages/PhasePlaceholderPage';

const queryClient = new QueryClient();

export function AppRoutes() {
  return (
    <AppShell>
      <Routes>
        <Route path="/" element={<OverviewPage />} />
        <Route
          path="/imports"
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
          path="/transactions"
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
          path="/reconciliation"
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
          path="/exceptions"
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
          path="/rules"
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
        <Route
          path="/audit"
          element={
            <PhasePlaceholderPage
              title="Audit log"
              description="Inspect append-only activity across imports, runs, and decisions."
              phaseLabel="Arrives in Phase 4"
              emptyDescription="Filterable append-only audit history and permission-checked exports will be available in Phase 4."
              icon={<ScrollText className="h-4 w-4" strokeWidth={1.5} />}
            />
          }
        />
        <Route path="/design" element={<DesignSystemPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </AppShell>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ToastProvider>
          <BrowserRouter>
            <AppRoutes />
          </BrowserRouter>
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

