import type {
  GetImportMappingResponse,
  ImportBatch,
  ImportPreview,
  MappingCheck,
} from '@reconly/shared';
import { canonicalFieldCatalogue } from '@reconly/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, TooltipProvider } from '../../../components/ui';
import { ApiError } from '../../../lib/api';
import * as importsApi from '../api';
import { MappingForm } from './MappingForm';
import { ReadOnlyMappingSummary } from './ReadOnlyMappingSummary';

const ORG_ID = '10000000-0000-4000-8000-000000000001';
const SOURCE_ID = '20000000-0000-4000-8000-000000000001';
const BATCH_ID = '30000000-0000-4000-8000-000000000001';

function makeBatch(overrides: Partial<ImportBatch> = {}): ImportBatch {
  return {
    id: BATCH_ID,
    sourceId: SOURCE_ID,
    sourceName: 'Demo Gateway',
    kind: 'gateway',
    filename: 'gateway.csv',
    sizeBytes: 1024,
    sha256: 'a'.repeat(64),
    status: 'previewed',
    rowCount: null,
    errorCount: null,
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
      displayName: 'Asha Analyst',
    },
    createdAt: '2026-03-31T10:00:00.000Z',
    updatedAt: '2026-03-31T10:00:00.000Z',
    version: 2,
    ...overrides,
  };
}

function makePreview(): ImportPreview {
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
        nonEmptyCount: 2,
        emptyCount: 0,
        formulaLikeCount: 0,
      },
      {
        index: 1,
        name: 'kind',
        normalizedName: 'kind',
        detectedType: 'text',
        nonEmptyCount: 2,
        emptyCount: 0,
        formulaLikeCount: 0,
      },
      {
        index: 2,
        name: 'reference',
        normalizedName: 'reference',
        detectedType: 'text',
        nonEmptyCount: 2,
        emptyCount: 0,
        formulaLikeCount: 0,
      },
      {
        index: 3,
        name: 'gross_amount',
        normalizedName: 'gross_amount',
        detectedType: 'decimal',
        numberFormat: 'plain',
        nonEmptyCount: 2,
        emptyCount: 0,
        formulaLikeCount: 0,
      },
      {
        index: 4,
        name: 'created_at',
        normalizedName: 'created_at',
        detectedType: 'date',
        dateFormatCandidates: ['DD/MM/YYYY', 'MM/DD/YYYY'],
        nonEmptyCount: 2,
        emptyCount: 0,
        formulaLikeCount: 0,
      },
    ],
    rows: [
      ['TXN-1', 'payment', 'REF-1', '1000.00', '05/03/2026'],
      ['TXN-2', 'refund', 'REF-2', '250.00', '06/03/2026'],
    ],
    previewRowCount: 2,
    truncated: false,
    moreRowsAvailable: false,
    warnings: [],
  };
}

function makeCheck(overrides: Partial<MappingCheck['summary']> = {}): MappingCheck {
  return {
    summary: {
      total: 2,
      ok: 2,
      withWarnings: 0,
      rejected: 0,
      topIssueCodes: [],
      ...overrides,
    },
    rows: [
      {
        recordNumber: 2,
        normalized: {
          recordNumber: 2,
          externalId: 'TXN-1',
          kind: 'payment',
          direction: 'credit',
          reference: 'REF-1',
          referenceAlt: null,
          settlementId: null,
          amountMinor: '100000',
          currency: 'INR',
          grossMinor: '100000',
          feeMinor: '0',
          taxMinor: '0',
          netMinor: '100000',
          occurredAt: '2026-03-05T00:00:00.000Z',
          occurredAtPrecision: 'date',
          valueDate: '2026-03-05',
          description: null,
          status: null,
          flags: [],
        },
        issues: [],
      },
    ],
    allPreviewRowsRejected: false,
  };
}

function makeMappingResponse(
  overrides: Partial<GetImportMappingResponse['current']> = {},
): GetImportMappingResponse {
  return {
    status: 'previewed',
    fieldCatalogue: canonicalFieldCatalogue('gateway'),
    current: {
      origin: 'suggested',
      profileVersion: null,
      profile: {
        schemaVersion: 1,
        sourceKind: 'gateway',
        fields: {
          externalId: { column: 'txn_id' },
          kind: { column: 'kind' },
          reference: { column: 'reference' },
        },
        referenceOptions: { trim: true, uppercase: true, stripPrefixes: [] },
        amount: {
          mode: 'single',
          column: 'gross_amount',
          unit: 'major_decimal',
          grouping: 'auto',
          stripSymbols: [],
        },
        currency: { fixed: 'INR' },
        direction: { source: 'kind' },
        kindMap: {
          payment: 'payment',
          refund: 'refund',
        },
        dates: {
          timezone: 'Asia/Kolkata',
          occurredAt: { column: 'created_at', format: 'DD/MM/YYYY' },
        },
      },
      needsConfirmation: ['amount.unit', 'dates.occurredAt.format'],
      fieldConfidence: {
        'fields.reference': 'low',
      },
      notes: [],
      ...overrides,
    },
    check: makeCheck(),
  };
}

function renderWithProviders(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ToastProvider>{ui}</ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('MappingForm', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('pre-fills from suggested profile, renders kind-value rows from preview, and disables Save until confirmations are resolved', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <MappingForm
        orgId={ORG_ID}
        batch={makeBatch()}
        preview={makePreview()}
        initialMapping={makeMappingResponse()}
        onSaved={vi.fn()}
        onReload={vi.fn()}
      />,
    );

    expect(screen.getByText('Suggested from file headers')).toBeInTheDocument();
    expect(screen.getByText('Low confidence')).toBeInTheDocument();
    expect(screen.getAllByText('Needs your confirmation').length).toBe(2);

    // Kind-value rows from preview
    expect(screen.getByLabelText('Canonical kind for payment')).toHaveValue('payment');
    expect(screen.getByLabelText('Canonical kind for refund')).toHaveValue('refund');

    // Ambiguous date format: offers only preview candidates and none preselected
    const formatSelect = screen.getByLabelText('Occurred at format *') as HTMLSelectElement;
    expect(formatSelect.value).toBe('');
    const optionValues = Array.from(formatSelect.options).map((o) => o.value);
    expect(optionValues).toEqual(['', 'DD/MM/YYYY', 'MM/DD/YYYY']);

    const saveBtn = screen.getByRole('button', { name: 'Save mapping' });
    expect(saveBtn).toBeDisabled();

    // Confirm amount.unit and choose ambiguous date format
    await user.click(screen.getByRole('button', { name: 'Confirm amount.unit' }));
    expect(saveBtn).toBeDisabled();

    await user.selectOptions(formatSelect, 'DD/MM/YYYY');
    expect(saveBtn).toBeEnabled();
  });

  it('changes help text when minor_integer is selected', async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <MappingForm
        orgId={ORG_ID}
        batch={makeBatch()}
        preview={makePreview()}
        initialMapping={makeMappingResponse({ needsConfirmation: [] })}
        onSaved={vi.fn()}
        onReload={vi.fn()}
      />,
    );

    expect(
      screen.getByText(/Values are in major units such as rupees/i),
    ).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Amount unit'), 'minor_integer');
    expect(
      screen.getByText(/Values are already in minor integer units such as paise/i),
    ).toBeInTheDocument();
  });

  it('debounces live check by 400ms and ignores stale responses', async () => {
    vi.useFakeTimers();

    let resolveFirst!: (val: MappingCheck) => void;
    let resolveSecond!: (val: MappingCheck) => void;
    const firstPromise = new Promise<MappingCheck>((r) => {
      resolveFirst = r;
    });
    const secondPromise = new Promise<MappingCheck>((r) => {
      resolveSecond = r;
    });

    const checkSpy = vi
      .spyOn(importsApi, 'checkImportMapping')
      .mockReturnValueOnce(firstPromise)
      .mockReturnValueOnce(secondPromise);

    renderWithProviders(
      <MappingForm
        orgId={ORG_ID}
        batch={makeBatch()}
        preview={makePreview()}
        initialMapping={makeMappingResponse({ needsConfirmation: [] })}
        onSaved={vi.fn()}
        onReload={vi.fn()}
      />,
    );

    // Edit 1
    fireEvent.change(screen.getByLabelText('Amount unit'), {
      target: { value: 'minor_integer' },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(410);
    });
    expect(checkSpy).toHaveBeenCalledTimes(1);

    // Edit 2 before first resolves
    fireEvent.change(screen.getByLabelText('Thousands grouping'), {
      target: { value: 'indian' },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(410);
    });
    expect(checkSpy).toHaveBeenCalledTimes(2);

    // Second resolves first with ok=1, rejected=1
    await act(async () => {
      resolveSecond(makeCheck({ total: 2, ok: 1, rejected: 1 }));
      await Promise.resolve();
    });
    expect(screen.getByText('1/2 valid')).toBeInTheDocument();

    // First (stale) resolves later with ok=2, rejected=0 — must be ignored!
    await act(async () => {
      resolveFirst(makeCheck({ total: 2, ok: 2, rejected: 0 }));
      await Promise.resolve();
    });
    expect(screen.getByText('1/2 valid')).toBeInTheDocument();
  });

  it('maps 422 field errors inline and focuses the first invalid control', async () => {
    const user = userEvent.setup();
    vi.spyOn(importsApi, 'putImportMapping').mockRejectedValueOnce(
      new ApiError({
        status: 422,
        code: 'validation_failed',
        title: 'Validation Failed',
        detail: 'Invalid mapping',
        requestId: 'req-422',
        errors: [
          { field: 'currency.fixed', message: 'Unsupported currency code' },
        ],
      }),
    );

    renderWithProviders(
      <MappingForm
        orgId={ORG_ID}
        batch={makeBatch()}
        preview={makePreview()}
        initialMapping={makeMappingResponse({ needsConfirmation: [] })}
        onSaved={vi.fn()}
        onReload={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Save mapping' }));

    await waitFor(() => {
      expect(screen.getByText('Unsupported currency code')).toBeInTheDocument();
    });
    const currencyInput = screen.getByLabelText('Currency code (3-letter ISO) *');
    expect(currencyInput).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(currencyInput);
  });

  it('shows 409 version conflict banner and calls onReload when Reload is clicked', async () => {
    const user = userEvent.setup();
    const onReload = vi.fn();
    vi.spyOn(importsApi, 'putImportMapping').mockRejectedValueOnce(
      new ApiError({
        status: 409,
        code: 'version_conflict',
        title: 'Conflict',
        detail: 'Version mismatch',
        requestId: 'req-409',
      }),
    );

    renderWithProviders(
      <MappingForm
        orgId={ORG_ID}
        batch={makeBatch()}
        preview={makePreview()}
        initialMapping={makeMappingResponse({ needsConfirmation: [] })}
        onSaved={vi.fn()}
        onReload={onReload}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Save mapping' }));

    await waitFor(() => {
      expect(
        screen.getByText('This import changed while you were editing.'),
      ).toBeInTheDocument();
    });
    expect(screen.getByText('Request ID: req-409')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it('renders ReadOnlyMappingSummary for reviewer and auditor', () => {
    renderWithProviders(
      <ReadOnlyMappingSummary mapping={makeMappingResponse({ origin: 'saved', profileVersion: 3 })} />,
    );

    expect(screen.getByText('Saved profile v3')).toBeInTheDocument();
    expect(screen.getByText('single (major_decimal)')).toBeInTheDocument();
    expect(screen.getByText('Fixed: INR')).toBeInTheDocument();
    expect(screen.getByText('Asia/Kolkata')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save mapping' })).not.toBeInTheDocument();
  });
});

