import type { ImportBatch, ImportPreview } from '@reconly/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, TooltipProvider } from '../components/ui';
import { AuthProvider } from '../features/auth/AuthProvider';
import { UploadImportDialog } from '../features/imports/UploadImportDialog';
import { useJob } from '../features/imports/useJob';
import { OrgProvider } from '../features/orgs/OrgContext';
import { setCsrfToken } from '../lib/api';
import { ImportDetailPage } from './ImportDetailPage';
import { ImportsPage } from './ImportsPage';

const ACME_ID = '10000000-0000-4000-8000-000000000001';
const SOURCE_ID = '20000000-0000-4000-8000-000000000001';
const BATCH_ID = '30000000-0000-4000-8000-000000000001';
const JOB_ID = '40000000-0000-4000-8000-000000000001';

function makeBatch(overrides: Partial<ImportBatch> = {}): ImportBatch {
  return {
    id: BATCH_ID,
    sourceId: SOURCE_ID,
    sourceName: 'Demo Gateway',
    kind: 'gateway',
    filename: 'gateway-transactions.csv',
    sizeBytes: 47733,
    sha256: 'a'.repeat(64),
    status: 'previewed',
    rowCount: 320,
    errorCount: 5,
    failure: null,
    mappingProfileId: null,
    mappedAt: null,
    validationReport: null,
    validatedAt: null,
    validRowCount: null,
    duplicateRowCount: null,
    committedAt: null,
    committedRowCount: null,
    skippedExistingCount: null,
    skippedRejectedCount: null,
    uploadedBy: {
      id: '50000000-0000-4000-8000-000000000001',
      email: 'analyst@acme.test',
      displayName: 'Acme Analyst',
    },
    createdAt: '2026-12-23T10:00:00.000Z',
    updatedAt: '2026-12-23T10:00:05.000Z',
    version: 2,
    ...overrides,
  };
}

function makePreview(moreRowsAvailable: boolean): ImportPreview {
  return {
    encoding: { name: 'utf-8', hasBom: false, assumed: false },
    delimiter: { name: 'comma', confidence: 'high' },
    lineEnding: 'lf',
    headerFingerprint: 'b'.repeat(64),
    columns: [
      {
        index: 0,
        name: 'txn_id',
        normalizedName: 'txn_id',
        detectedType: 'text',
        nonEmptyCount: 1,
        emptyCount: 0,
        formulaLikeCount: 0,
      },
      {
        index: 1,
        name: 'gross_amount',
        normalizedName: 'gross_amount',
        detectedType: 'decimal',
        numberFormat: 'plain',
        nonEmptyCount: 1,
        emptyCount: 0,
        formulaLikeCount: 0,
      },
    ],
    rows: [['TXN-1', '100.00']],
    previewRowCount: 1,
    moreRowsAvailable,
    truncated: false,
    warnings: [],
  };
}

function renderWithProviders(
  ui: React.ReactNode,
  role: 'analyst' | 'auditor' | 'reviewer' = 'analyst',
  initialEntries: string[] = [`/orgs/${ACME_ID}/imports`],
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={initialEntries}>
            <AuthProvider>
              <OrgProvider
                membership={{
                  orgId: ACME_ID,
                  orgName: 'Acme Payments Pvt Ltd',
                  role,
                }}
              >
                {ui}
              </OrgProvider>
            </AuthProvider>
          </MemoryRouter>
        </ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('Imports UI (Phase 2 Step 7a)', () => {
  afterEach(() => {
    setCsrfToken(null);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('UploadImportDialog sends sourceId before file, attaches X-CSRF-Token, and handles duplicate/413/415', async () => {
    const user = userEvent.setup();

    let nextOutcome: 'duplicate' | '413' | '415' = 'duplicate';
    let capturedFormOrder: string[] = [];
    let capturedCsrf: string | null = null;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/me')) {
        return new Response(
          JSON.stringify({
            user: {
              id: '50000000-0000-4000-8000-000000000001',
              email: 'analyst@acme.test',
              displayName: 'Acme Analyst',
            },
            memberships: [
              { orgId: ACME_ID, orgName: 'Acme Payments Pvt Ltd', role: 'analyst' },
            ],
            csrfToken: 'csrf-secret-token',
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(`/api/v1/orgs/${ACME_ID}/sources`)) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: SOURCE_ID,
                orgId: ACME_ID,
                kind: 'gateway',
                name: 'Demo Gateway',
                mappingProfile: null,
                createdAt: '2026-12-23T00:00:00.000Z',
                createdBy: '50000000-0000-4000-8000-000000000001',
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(`/api/v1/orgs/${ACME_ID}/imports`) && init?.method === 'POST') {
        const headers = init.headers as Record<string, string>;
        capturedCsrf = headers['X-CSRF-Token'] ?? null;
        const fd = init.body as FormData;
        capturedFormOrder = Array.from(fd.keys());

        if (nextOutcome === 'duplicate') {
          return new Response(
            JSON.stringify({
              batch: makeBatch(),
              duplicate: true,
              jobId: null,
            }),
            { status: 200 },
          );
        }
        if (nextOutcome === '413') {
          return new Response(
            JSON.stringify({
              type: 'https://reconly.dev/problems/payload_too_large',
              title: 'Payload Too Large',
              status: 413,
              detail: 'Too large',
              code: 'payload_too_large',
              request_id: 'req-413',
            }),
            { status: 413 },
          );
        }
        return new Response(
          JSON.stringify({
            type: 'https://reconly.dev/problems/unsupported_file_type',
            title: 'Unsupported Media Type',
            status: 415,
            detail: 'Binary',
            code: 'unsupported_file_type',
            request_id: 'req-415',
          }),
          { status: 415 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    renderWithProviders(
      <UploadImportDialog orgId={ACME_ID} open={true} onOpenChange={() => undefined} />,
    );

    await waitFor(() => {
      expect(screen.getByLabelText('Data source')).toBeInTheDocument();
    });

    const fileInput = screen.getByLabelText('Choose CSV file');
    const file = new File(['a,b\n1,2\n'], 'sample.csv', { type: 'text/csv' });
    await user.upload(fileInput, file);

    // 1. Duplicate response
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    await waitFor(() => {
      expect(screen.getByText('This file was already uploaded.')).toBeInTheDocument();
    });
    expect(capturedFormOrder).toEqual(['sourceId', 'file']);
    expect(capturedCsrf).toBe('csrf-secret-token');

    // 2. 413 payload_too_large
    nextOutcome = '413';
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/50 MB upload limit/i);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('req-413');

    // 3. 415 unsupported_file_type
    nextOutcome = '415';
    await user.click(screen.getByRole('button', { name: 'Upload' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Unsupported file type/i);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('req-415');
  });

  it('ImportsPage renders rows, paginates on Load more, and hides Upload button for auditor/reviewer', async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/me')) {
        return new Response(JSON.stringify({ code: 'unauthorized' }), { status: 401 });
      }
      if (url.endsWith(`/api/v1/orgs/${ACME_ID}`)) {
        return new Response(
          JSON.stringify({
            organization: {
              id: ACME_ID,
              name: 'Acme Payments Pvt Ltd',
              defaultCurrency: 'INR',
              timezone: 'Asia/Kolkata',
            },
            role: 'analyst',
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(`/api/v1/orgs/${ACME_ID}/sources`)) {
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }
      if (url.includes(`/api/v1/orgs/${ACME_ID}/imports`)) {
        const isPage2 = url.includes('cursor=cur-2');
        return new Response(
          JSON.stringify({
            items: [
              makeBatch({
                id: isPage2
                  ? '30000000-0000-4000-8000-000000000002'
                  : BATCH_ID,
                filename: isPage2 ? 'page2.csv' : 'page1.csv',
              }),
            ],
            nextCursor: isPage2 ? null : 'cur-2',
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const { unmount } = renderWithProviders(<ImportsPage />, 'analyst');
    await waitFor(() => {
      expect(screen.getByText('page1.csv')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Upload file/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Load more/i }));
    await waitFor(() => {
      expect(screen.getByText('page2.csv')).toBeInTheDocument();
    });
    unmount();

    // Auditor & Reviewer see no Upload button
    renderWithProviders(<ImportsPage />, 'auditor');
    await waitFor(() => {
      expect(screen.getByText('page1.csv')).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /Upload file/i })).not.toBeInTheDocument();

    renderWithProviders(<ImportsPage />, 'reviewer');
    expect(screen.queryByRole('button', { name: /Upload file/i })).not.toBeInTheDocument();
  });

  it('useJob polls while running and stops when succeeded', async () => {
    vi.useFakeTimers();
    let calls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/me')) {
        return new Response(JSON.stringify({ code: 'unauthorized' }), { status: 401 });
      }
      if (url.includes(`/jobs/${JOB_ID}`)) {
        calls += 1;
        return new Response(
          JSON.stringify({
            id: JOB_ID,
            type: 'imports.preview',
            status: calls >= 2 ? 'succeeded' : 'running',
            progress: { done: 0, total: null },
            error: null,
            result: calls >= 2 ? { status: 'previewed' } : null,
            createdAt: '2026-12-23T10:00:00.000Z',
            startedAt: '2026-12-23T10:00:01.000Z',
            finishedAt: calls >= 2 ? '2026-12-23T10:00:02.000Z' : null,
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    function Probe() {
      const q = useJob(ACME_ID, JOB_ID);
      return <div>{q.data?.status ?? 'loading'}</div>;
    }

    renderWithProviders(<Probe />);

    await vi.waitFor(() => {
      expect(screen.getByText('running')).toBeInTheDocument();
    });

    await vi.advanceTimersByTimeAsync(2100);
    await vi.waitFor(() => {
      expect(screen.getByText('succeeded')).toBeInTheDocument();
    });
    expect(calls).toBe(2);

    await vi.advanceTimersByTimeAsync(6000);
    expect(calls).toBe(2);
  });

  it('ImportDetailPage renders column types and shows "Showing the first 50 rows" only when moreRowsAvailable is true', async () => {
    let moreRows = true;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/api/v1/me')) {
        return new Response(JSON.stringify({ code: 'unauthorized' }), { status: 401 });
      }
      if (url.endsWith(`/api/v1/orgs/${ACME_ID}`)) {
        return new Response(
          JSON.stringify({
            organization: {
              id: ACME_ID,
              name: 'Acme Payments Pvt Ltd',
              defaultCurrency: 'INR',
              timezone: 'Asia/Kolkata',
            },
            role: 'analyst',
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(`/api/v1/orgs/${ACME_ID}/imports/${BATCH_ID}`)) {
        return new Response(JSON.stringify(makeBatch()), { status: 200 });
      }
      if (url.endsWith(`/api/v1/orgs/${ACME_ID}/imports/${BATCH_ID}/preview`)) {
        return new Response(
          JSON.stringify({
            status: 'previewed',
            preview: makePreview(moreRows),
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const { unmount } = renderWithProviders(
      <Routes>
        <Route path="/orgs/:orgId/imports/:importId" element={<ImportDetailPage />} />
      </Routes>,
      'analyst',
      [`/orgs/${ACME_ID}/imports/${BATCH_ID}`],
    );

    await waitFor(() => {
      expect(screen.getByText('gross_amount')).toBeInTheDocument();
    });
    expect(screen.getByText('decimal')).toBeInTheDocument();
    expect(screen.getByText('Showing the first 50 rows')).toBeInTheDocument();
    unmount();

    moreRows = false;
    renderWithProviders(
      <Routes>
        <Route path="/orgs/:orgId/imports/:importId" element={<ImportDetailPage />} />
      </Routes>,
      'analyst',
      [`/orgs/${ACME_ID}/imports/${BATCH_ID}`],
    );
    await waitFor(() => {
      expect(screen.getByText('gross_amount')).toBeInTheDocument();
    });
    expect(screen.queryByText('Showing the first 50 rows')).not.toBeInTheDocument();
  });
});

