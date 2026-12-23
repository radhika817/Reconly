import type { ImportBatch, JobResponse, ValidationReport } from '@reconly/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, TooltipProvider } from '../../components/ui';
import { ApiError } from '../../lib/api';
import { usePermission } from '../auth/permissions';
import * as importsApi from './api';
import { CommitSection } from './CommitSection';
import { ValidationSection } from './ValidationSection';

vi.mock('../auth/permissions', () => ({
  usePermission: vi.fn(),
}));

const ORG_ID = '10000000-0000-4000-8000-000000000001';
const SOURCE_ID = '20000000-0000-4000-8000-000000000001';
const BATCH_ID = '30000000-0000-4000-8000-000000000001';
const JOB_ID = '40000000-0000-4000-8000-000000000001';

function makeReport(overrides: Partial<ValidationReport> = {}): ValidationReport {
  return {
    totalRecords: 320,
    validRecords: 315,
    rejectedRecords: 5,
    warningRecords: 4,
    duplicateRecords: 2,
    issueCounts: [
      { code: 'net_mismatch', severity: 'warning', count: 4 },
      { code: 'invalid_date', severity: 'error', count: 1 },
      { code: 'invalid_amount', severity: 'error', count: 3 },
    ],
    samples: [
      {
        recordNumber: 12,
        issues: [{ code: 'invalid_amount', field: 'amount' }],
        cells: ['TXN-12', 'abc', '2026-03-01'],
      },
      {
        recordNumber: 25,
        issues: [{ code: 'invalid_date', field: 'occurredAt' }],
        cells: ['TXN-25', '100.00', '31-02-2026'],
      },
    ],
    samplesTruncated: false,
    allRecordsRejected: false,
    ...overrides,
  };
}

function makeBatch(overrides: Partial<ImportBatch> = {}): ImportBatch {
  return {
    id: BATCH_ID,
    sourceId: SOURCE_ID,
    sourceName: 'Demo Gateway',
    kind: 'gateway',
    filename: 'gateway.csv',
    sizeBytes: 2048,
    sha256: 'a'.repeat(64),
    status: 'mapped',
    rowCount: null,
    errorCount: null,
    failure: null,
    mappingProfileId: null,
    mappedAt: '2026-03-31T10:00:00.000Z',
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
      displayName: 'Asha Analyst',
    },
    createdAt: '2026-03-31T10:00:00.000Z',
    updatedAt: '2026-03-31T10:00:00.000Z',
    version: 3,
    ...overrides,
  };
}

function renderWithProviders(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <ToastProvider>{ui}</ToastProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe('ValidationSection & CommitSection', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(usePermission).mockReturnValue(true);
  });

  it('hides Validate and Commit buttons for read-only roles', () => {
    vi.mocked(usePermission).mockReturnValue(false);
    const batch = makeBatch({
      status: 'validated',
      validationReport: makeReport(),
      validRowCount: 315,
      errorCount: 5,
      duplicateRowCount: 2,
    });

    renderWithProviders(
      <>
        <ValidationSection orgId={ORG_ID} batch={batch} timeZone="Asia/Kolkata" onBatchUpdated={vi.fn()} />
        <CommitSection
          orgId={ORG_ID}
          batch={batch}
          timeZone="Asia/Kolkata"
          onBatchUpdated={vi.fn()}
          onReload={vi.fn()}
        />
      </>,
    );

    expect(screen.queryByRole('button', { name: /Validate|Run again/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Commit import/i })).not.toBeInTheDocument();
    expect(screen.getByText('Validation report')).toBeInTheDocument();
  });

  it('triggers validation, tracks job progress, and refreshes batch when succeeded', async () => {
    const user = userEvent.setup();
    const onBatchUpdated = vi.fn();

    vi.spyOn(importsApi, 'triggerImportValidation').mockResolvedValueOnce({
      jobId: JOB_ID,
    });
    const runningJob: JobResponse = {
      id: JOB_ID,
      type: 'imports.validate',
      status: 'running',
      progress: { done: 120, total: 320 },
      error: null,
      result: null,
      createdAt: '2026-03-31T10:01:00.000Z',
      startedAt: '2026-03-31T10:01:01.000Z',
      finishedAt: null,
    };
    const doneJob: JobResponse = {
      ...runningJob,
      status: 'succeeded',
      progress: { done: 320, total: 320 },
      finishedAt: '2026-03-31T10:01:05.000Z',
    };

    const getJobSpy = vi
      .spyOn(importsApi, 'getJob')
      .mockResolvedValueOnce(runningJob)
      .mockResolvedValueOnce(doneJob);

    renderWithProviders(
      <ValidationSection
        orgId={ORG_ID}
        batch={makeBatch()}
        timeZone="Asia/Kolkata"
        onBatchUpdated={onBatchUpdated}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Validate file' }));

    await waitFor(() => {
      expect(screen.getByRole('progressbar', { name: 'Validation progress' })).toBeInTheDocument();
    });

    // Wait for next poll or refetch
    await waitFor(
      () => {
        expect(getJobSpy).toHaveBeenCalledTimes(2);
        expect(onBatchUpdated).toHaveBeenCalledTimes(1);
      },
      { timeout: 4000 },
    );
  });

  it('renders validation report counts, sorts issues by severity then count, and filters samples by issue code', async () => {
    const user = userEvent.setup();
    const batch = makeBatch({
      status: 'validated',
      validationReport: makeReport(),
    });

    renderWithProviders(
      <ValidationSection
        orgId={ORG_ID}
        batch={batch}
        timeZone="Asia/Kolkata"
        onBatchUpdated={vi.fn()}
      />,
    );

    expect(screen.getByText('320')).toBeInTheDocument();
    expect(screen.getByText('315')).toBeInTheDocument();

    // Issues sorted: invalid_amount (error, 3), invalid_date (error, 1), net_mismatch (warning, 4)
    const issueRows = screen
      .getByRole('region', { name: 'Validation issues' })
      .querySelectorAll('tbody tr');
    expect(issueRows).toHaveLength(3);
    expect(issueRows[0]?.textContent).toContain('invalid_amount');
    expect(issueRows[1]?.textContent).toContain('invalid_date');
    expect(issueRows[2]?.textContent).toContain('net_mismatch');

    // Filter samples by invalid_date
    await user.selectOptions(
      screen.getByLabelText('Filter sample by issue'),
      'invalid_date',
    );
    const sampleRows = screen
      .getByRole('region', { name: 'Validation sample rows' })
      .querySelectorAll('tbody tr');
    expect(sampleRows).toHaveLength(1);
    expect(sampleRows[0]?.textContent).toContain('#25');
  });

  it('disables Commit import when allRecordsRejected is true', () => {
    const batch = makeBatch({
      status: 'validated',
      validationReport: makeReport({
        validRecords: 0,
        rejectedRecords: 320,
        allRecordsRejected: true,
      }),
    });

    renderWithProviders(
      <>
        <ValidationSection
          orgId={ORG_ID}
          batch={batch}
          timeZone="Asia/Kolkata"
          onBatchUpdated={vi.fn()}
          onJumpToMapping={vi.fn()}
        />
        <CommitSection
          orgId={ORG_ID}
          batch={batch}
          timeZone="Asia/Kolkata"
          onBatchUpdated={vi.fn()}
          onReload={vi.fn()}
        />
      </>,
    );

    expect(
      screen.getByText('Every record was rejected. Check the mapping.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Commit import' })).toBeDisabled();
  });

  it('opens confirmation dialog with counts, sends If-Match on confirm, and shows reload on 409', async () => {
    const user = userEvent.setup();
    const onReload = vi.fn();
    const commitSpy = vi
      .spyOn(importsApi, 'triggerImportCommit')
      .mockRejectedValueOnce(
        new ApiError({
          status: 409,
          code: 'version_conflict',
          title: 'Conflict',
          detail: 'Version mismatch',
          requestId: 'req-409-commit',
        }),
      );

    const batch = makeBatch({
      status: 'validated',
      version: 7,
      validationReport: makeReport(),
      validRowCount: 315,
      errorCount: 5,
      duplicateRowCount: 2,
    });

    renderWithProviders(
      <CommitSection
        orgId={ORG_ID}
        batch={batch}
        timeZone="Asia/Kolkata"
        onBatchUpdated={vi.fn()}
        onReload={onReload}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Commit import' }));

    expect(
      screen.getByText(/immutable source data and cannot be edited or deleted/i),
    ).toBeInTheDocument();
    expect(screen.getByText('Records to import')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Confirm commit' }));

    expect(commitSpy).toHaveBeenCalledWith(
      ORG_ID,
      BATCH_ID,
      expect.objectContaining({ version: 7 }),
    );

    await waitFor(() => {
      expect(
        screen.getByText(/This import changed while you were reviewing it/i),
      ).toBeInTheDocument();
    });
    expect(screen.getByText('Request ID: req-409-commit')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it('renders committed summary with all four counts', () => {
    const batch = makeBatch({
      status: 'committed',
      committedAt: '2026-03-31T10:15:00.000Z',
      committedRowCount: 305,
      skippedExistingCount: 10,
      skippedRejectedCount: 5,
      duplicateRowCount: 2,
    });

    renderWithProviders(
      <CommitSection
        orgId={ORG_ID}
        batch={batch}
        timeZone="Asia/Kolkata"
        onBatchUpdated={vi.fn()}
        onReload={vi.fn()}
      />,
    );

    expect(screen.getByText('Committed summary')).toBeInTheDocument();
    expect(screen.getByText('305')).toBeInTheDocument();
    expect(screen.getByText('10')).toBeInTheDocument();
    expect(screen.getByText('5')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to Imports' })).toBeInTheDocument();
  });
});

