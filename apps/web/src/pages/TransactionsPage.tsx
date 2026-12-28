import {
  orgCurrentResponseSchema,
  type TransactionListItem,
} from '@reconly/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Download, Search, X } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Badge,
  Button,
  DataTable,
  Input,
  Money,
  PageHeader,
  Panel,
  Select,
  StatusDot,
  Tooltip,
  type DataTableColumn,
} from '../components/ui';
import { Can } from '../features/auth/permissions';
import { ExportDialog } from '../features/exports/ExportDialog';
import { listSources } from '../features/imports/api';
import { formatTimestamp } from '../features/imports/formatters';
import { useOrg } from '../features/orgs/OrgContext';
import { TransactionDetailDrawer } from '../features/transactions/TransactionDetailDrawer';
import { parseDecimalToMinor } from '../features/transactions/amount';
import { listTransactions } from '../features/transactions/api';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { ApiError, apiFetch } from '../lib/api';
import { queryKeys } from '../lib/queryKeys';

const TX_KINDS = [
  'payment',
  'refund',
  'chargeback',
  'settlement',
  'bank_credit',
  'bank_debit',
] as const;

export function TransactionsPage() {
  const { orgId, orgName } = useOrg();
  const [searchParams, setSearchParams] = useSearchParams();
  useDocumentTitle('Transactions', orgName);

  const orgDetailQuery = useQuery({
    queryKey: queryKeys.orgDetail(orgId),
    queryFn: () => apiFetch(`/orgs/${orgId}`, { schema: orgCurrentResponseSchema }),
    staleTime: 60_000,
  });
  const timezone = orgDetailQuery.data?.organization.timezone ?? 'Asia/Kolkata';

  const sourcesQuery = useQuery({
    queryKey: queryKeys.sources(orgId),
    queryFn: () => listSources(orgId),
    staleTime: 60_000,
  });

  const sourceId = searchParams.get('sourceId') ?? '';
  const sourceKind = searchParams.get('sourceKind') ?? '';
  const kind = searchParams.get('kind') ?? '';
  const direction = searchParams.get('direction') ?? '';
  const currency = searchParams.get('currency') ?? '';
  const reference = searchParams.get('reference') ?? '';
  const amountFromText = searchParams.get('amountFrom') ?? '';
  const amountToText = searchParams.get('amountTo') ?? '';
  const valueDateFrom = searchParams.get('valueDateFrom') ?? '';
  const valueDateTo = searchParams.get('valueDateTo') ?? '';
  const statusFilter = searchParams.get('status') ?? '';
  const selectedTxId = searchParams.get('tx');

  const [refInput, setRefInput] = useState(reference);
  const [amtFromInput, setAmtFromInput] = useState(amountFromText);
  const [amtToInput, setAmtToInput] = useState(amountToText);
  const [amtFromError, setAmtFromError] = useState<string | undefined>();
  const [amtToError, setAmtToError] = useState<string | undefined>();
  const [currencyInput, setCurrencyInput] = useState(currency);
  const [currencyError, setCurrencyError] = useState<string | undefined>();
  const [statusInput, setStatusInput] = useState(statusFilter);
  const [exportOpen, setExportOpen] = useState(false);

  const parsedAmtFrom = useMemo(() => {
    if (!amountFromText) return undefined;
    const p = parseDecimalToMinor(amountFromText, currency || undefined);
    return p.ok ? p.minor : undefined;
  }, [amountFromText, currency]);

  const parsedAmtTo = useMemo(() => {
    if (!amountToText) return undefined;
    const p = parseDecimalToMinor(amountToText, currency || undefined);
    return p.ok ? p.minor : undefined;
  }, [amountToText, currency]);

  const filterParams = {
    sourceId: sourceId || undefined,
    sourceKind: sourceKind || undefined,
    kind: kind || undefined,
    direction: direction || undefined,
    currency: currency || undefined,
    reference: reference || undefined,
    amountMinorFrom: parsedAmtFrom,
    amountMinorTo: parsedAmtTo,
    valueDateFrom: valueDateFrom || undefined,
    valueDateTo: valueDateTo || undefined,
    status: statusFilter || undefined,
  };

  const txQuery = useInfiniteQuery({
    queryKey: queryKeys.transactions(orgId, filterParams),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      listTransactions(orgId, {
        limit: 50,
        cursor: pageParam,
        ...filterParams,
      }),
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  const rows = useMemo(
    () => txQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [txQuery.data],
  );

  const updateParam = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    setSearchParams(next, { replace: true });
  };

  const clearFilters = () => {
    const next = new URLSearchParams();
    if (selectedTxId) next.set('tx', selectedTxId);
    setSearchParams(next, { replace: true });
    setRefInput('');
    setAmtFromInput('');
    setAmtToInput('');
    setAmtFromError(undefined);
    setAmtToError(undefined);
    setCurrencyInput('');
    setCurrencyError(undefined);
    setStatusInput('');
  };

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    setAmtFromError(undefined);
    setAmtToError(undefined);
    setCurrencyError(undefined);

    const next = new URLSearchParams(searchParams);
    const trimmedCurr = currencyInput.trim().toUpperCase();
    if (trimmedCurr) {
      if (!/^[A-Z]{3}$/.test(trimmedCurr)) {
        setCurrencyError('Must be 3 letters (e.g. INR)');
        return;
      }
      next.set('currency', trimmedCurr);
    } else {
      next.delete('currency');
    }

    if (amtFromInput.trim()) {
      const p = parseDecimalToMinor(amtFromInput, trimmedCurr || undefined);
      if (!p.ok) {
        setAmtFromError(p.error);
        return;
      }
      next.set('amountFrom', amtFromInput.trim());
    } else {
      next.delete('amountFrom');
    }

    if (amtToInput.trim()) {
      const p = parseDecimalToMinor(amtToInput, trimmedCurr || undefined);
      if (!p.ok) {
        setAmtToError(p.error);
        return;
      }
      next.set('amountTo', amtToInput.trim());
    } else {
      next.delete('amountTo');
    }

    if (refInput.trim()) next.set('reference', refInput.trim());
    else next.delete('reference');

    if (statusInput.trim()) next.set('status', statusInput.trim());
    else next.delete('status');

    setSearchParams(next, { replace: true });
  };

  const activeChips: Array<{ key: string; label: string; onRemove: () => void }> = [];
  if (sourceId) {
    const srcName = sourcesQuery.data?.items.find((s) => s.id === sourceId)?.name ?? sourceId;
    activeChips.push({
      key: 'sourceId',
      label: `Source: ${srcName}`,
      onRemove: () => updateParam('sourceId', ''),
    });
  }
  if (sourceKind) {
    activeChips.push({
      key: 'sourceKind',
      label: `Source kind: ${sourceKind}`,
      onRemove: () => updateParam('sourceKind', ''),
    });
  }
  if (kind) {
    activeChips.push({
      key: 'kind',
      label: `Kind: ${kind}`,
      onRemove: () => updateParam('kind', ''),
    });
  }
  if (direction) {
    activeChips.push({
      key: 'direction',
      label: `Direction: ${direction}`,
      onRemove: () => updateParam('direction', ''),
    });
  }
  if (currency) {
    activeChips.push({
      key: 'currency',
      label: `Currency: ${currency}`,
      onRemove: () => {
        setCurrencyInput('');
        updateParam('currency', '');
      },
    });
  }
  if (reference) {
    activeChips.push({
      key: 'reference',
      label: `Ref: ${reference}`,
      onRemove: () => {
        setRefInput('');
        updateParam('reference', '');
      },
    });
  }
  if (amountFromText) {
    activeChips.push({
      key: 'amountFrom',
      label: `Min: ${amountFromText}`,
      onRemove: () => {
        setAmtFromInput('');
        updateParam('amountFrom', '');
      },
    });
  }
  if (amountToText) {
    activeChips.push({
      key: 'amountTo',
      label: `Max: ${amountToText}`,
      onRemove: () => {
        setAmtToInput('');
        updateParam('amountTo', '');
      },
    });
  }
  if (valueDateFrom) {
    activeChips.push({
      key: 'valueDateFrom',
      label: `From: ${valueDateFrom}`,
      onRemove: () => updateParam('valueDateFrom', ''),
    });
  }
  if (valueDateTo) {
    activeChips.push({
      key: 'valueDateTo',
      label: `To: ${valueDateTo}`,
      onRemove: () => updateParam('valueDateTo', ''),
    });
  }
  if (statusFilter) {
    activeChips.push({
      key: 'status',
      label: `Status: ${statusFilter}`,
      onRemove: () => {
        setStatusInput('');
        updateParam('status', '');
      },
    });
  }

  const hasFilters = activeChips.length > 0;

  const columns: DataTableColumn<TransactionListItem>[] = [
    {
      key: 'occurred',
      header: 'Occurred',
      render: (r) =>
        r.occurredAt ? (
          <Tooltip content={r.occurredAt}>
            <span className="tabular-nums text-text-secondary">
              {formatTimestamp(r.occurredAt, timezone)}
            </span>
          </Tooltip>
        ) : (
          <span className="text-text-tertiary">—</span>
        ),
    },
    {
      key: 'source',
      header: 'Source',
      render: (r) => (
        <div>
          <div className="text-text-primary">{r.source.name}</div>
          <div className="text-[11px] text-text-tertiary">{r.source.kind}</div>
        </div>
      ),
    },
    {
      key: 'kind',
      header: 'Kind',
      render: (r) => <span className="text-text-secondary">{r.kind}</span>,
    },
    {
      key: 'direction',
      header: 'Direction',
      render: (r) => <span className="capitalize text-text-secondary">{r.direction}</span>,
    },
    {
      key: 'reference',
      header: 'Reference',
      render: (r) => {
        const nextParams = new URLSearchParams(searchParams);
        nextParams.set('tx', r.id);
        return (
          <Link
            to={`/orgs/${orgId}/transactions?${nextParams.toString()}`}
            onClick={(e) => e.stopPropagation()}
            className="font-mono text-[12px] text-text-primary hover:underline"
          >
            {r.reference ?? '—'}
          </Link>
        );
      },
    },
    {
      key: 'settlement',
      header: 'Settlement id',
      render: (r) => (
        <span className="font-mono text-[12px] text-text-secondary">
          {r.settlementId ?? '—'}
        </span>
      ),
    },
    {
      key: 'amount',
      header: 'Amount',
      align: 'right',
      render: (r) => (
        <span className="whitespace-nowrap">
          <Money amountMinor={r.amountMinor} currency={r.currency} />{' '}
          <span className="font-mono text-[11px] text-text-tertiary">{r.currency}</span>
        </span>
      ),
    },
    {
      key: 'valueDate',
      header: 'Value date',
      render: (r) => <span className="tabular-nums text-text-secondary">{r.valueDate}</span>,
    },
    {
      key: 'flags',
      header: 'Flags',
      render: (r) =>
        r.flags.length > 0 ? (
          <div className="flex flex-wrap gap-1">
            {r.flags.map((f) => (
              <Badge key={f} variant="warning">
                {f}
              </Badge>
            ))}
          </div>
        ) : (
          <span className="text-text-tertiary">—</span>
        ),
    },
  ];

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Transactions"
        description="Search normalized gateway and bank records and inspect original source payloads."
        actions={
          <Can action="exports.create">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setExportOpen(true)}
            >
              <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
              Export these results
            </Button>
          </Can>
        }
      />

      <Panel>
        <form onSubmit={handleSearchSubmit} className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Select
              label="Source"
              value={sourceId}
              onChange={(e) => updateParam('sourceId', e.target.value)}
              options={[
                { value: '', label: 'All sources' },
                ...(sourcesQuery.data?.items ?? []).map((s) => ({
                  value: s.id,
                  label: `${s.name} (${s.kind})`,
                })),
              ]}
            />

            <Select
              label="Source kind"
              value={sourceKind}
              onChange={(e) => updateParam('sourceKind', e.target.value)}
              options={[
                { value: '', label: 'All source kinds' },
                { value: 'gateway', label: 'Gateway' },
                { value: 'bank', label: 'Bank' },
              ]}
            />

            <Select
              label="Kind"
              value={kind}
              onChange={(e) => updateParam('kind', e.target.value)}
              options={[
                { value: '', label: 'All kinds' },
                ...TX_KINDS.map((k) => ({ value: k, label: k })),
              ]}
            />

            <Select
              label="Direction"
              value={direction}
              onChange={(e) => updateParam('direction', e.target.value)}
              options={[
                { value: '', label: 'All directions' },
                { value: 'credit', label: 'Credit' },
                { value: 'debit', label: 'Debit' },
              ]}
            />

            <div className="flex items-end gap-1.5">
              <div className="flex-1">
                <Input
                  label="Reference"
                  value={refInput}
                  onChange={(e) => setRefInput(e.target.value)}
                  placeholder="Exact reference..."
                />
              </div>
              <Button type="submit" variant="secondary" size="sm" aria-label="Search reference">
                <Search className="h-3.5 w-3.5" strokeWidth={1.5} />
              </Button>
            </div>

            <Input
              label="Currency"
              value={currencyInput}
              onChange={(e) => setCurrencyInput(e.target.value.toUpperCase())}
              maxLength={3}
              placeholder="e.g. INR"
              error={currencyError}
            />

            <Input
              label="Amount from"
              value={amtFromInput}
              onChange={(e) => setAmtFromInput(e.target.value)}
              placeholder="e.g. 1,000.50"
              error={amtFromError}
            />

            <Input
              label="Amount to"
              value={amtToInput}
              onChange={(e) => setAmtToInput(e.target.value)}
              placeholder="e.g. 50,000.00"
              error={amtToError}
            />

            <Input
              label="Value date from"
              type="date"
              value={valueDateFrom}
              onChange={(e) => updateParam('valueDateFrom', e.target.value)}
            />

            <Input
              label="Value date to"
              type="date"
              value={valueDateTo}
              onChange={(e) => updateParam('valueDateTo', e.target.value)}
            />

            <Input
              label="Status"
              value={statusInput}
              onChange={(e) => setStatusInput(e.target.value)}
              placeholder="e.g. captured"
            />

            <div className="flex items-end gap-2">
              <Button type="submit" variant="primary" size="sm">
                Apply
              </Button>
              {hasFilters && (
                <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
                  Clear filters
                </Button>
              )}
            </div>
          </div>

          {activeChips.length > 0 && (
            <div className="flex flex-wrap gap-1.5 border-t border-border pt-2.5">
              {activeChips.map((chip) => (
                <span
                  key={chip.key}
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-subtle px-2.5 py-0.5 text-[12px] text-text-primary"
                >
                  <span>{chip.label}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${chip.label}`}
                    onClick={chip.onRemove}
                    className="rounded-full p-0.5 text-text-secondary hover:text-text-primary"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </form>
      </Panel>

      {txQuery.isError && (
        <Panel>
          <div role="alert" className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <StatusDot variant="danger" />
              <span className="text-[13px] font-medium text-text-primary">
                Could not load transactions
              </span>
            </div>
            <p className="text-[12px] text-text-secondary">
              {txQuery.error instanceof ApiError
                ? `${txQuery.error.detail} (request_id: ${txQuery.error.requestId})`
                : txQuery.error instanceof Error
                  ? txQuery.error.message
                  : 'Unexpected error'}
            </p>
            <div>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void txQuery.refetch()}
              >
                Retry
              </Button>
            </div>
          </div>
        </Panel>
      )}

      {!txQuery.isError && (
        <DataTable
          columns={columns}
          data={rows}
          rowKey={(r) => r.id}
          loading={txQuery.isLoading}
          loadingRows={6}
          ariaLabel="Transactions table"
          onRowClick={(r) => updateParam('tx', r.id)}
          emptyTitle={hasFilters ? 'No transactions match these filters' : 'No transactions yet'}
          emptyDescription={
            hasFilters
              ? 'Try clearing or widening one of the active filters above.'
              : 'Commit an import batch to explore normalized gateway and bank transactions.'
          }
        />
      )}

      {txQuery.hasNextPage && (
        <div className="flex justify-center">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={txQuery.isFetchingNextPage}
            onClick={() => void txQuery.fetchNextPage()}
          >
            Load more
          </Button>
        </div>
      )}

      <TransactionDetailDrawer
        orgId={orgId}
        timezone={timezone}
        txId={selectedTxId}
        onClose={() => updateParam('tx', '')}
      />

      <ExportDialog
        orgId={orgId}
        open={exportOpen}
        onOpenChange={setExportOpen}
        initialKind="transactions"
        initialTransactionFilters={filterParams}
      />
    </div>
  );
}

