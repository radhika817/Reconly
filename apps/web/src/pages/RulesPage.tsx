import { orgCurrentResponseSchema, type RuleSetResponse } from '@reconly/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Check, Copy, Plus, RefreshCw, Scale } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  PageHeader,
  Panel,
  Select,
  Skeleton,
  Tooltip,
  type DataTableColumn,
} from '../components/ui';
import { Can } from '../features/auth/permissions';
import { formatTimestamp } from '../features/imports/formatters';
import { useOrg } from '../features/orgs/OrgContext';
import { ActivateRuleSetDialog } from '../features/rules/ActivateRuleSetDialog';
import { getActiveRuleSet, listRuleSets } from '../features/rules/api';
import { shortenHash } from '../features/rules/formatters';
import { NewVersionDialog } from '../features/rules/NewVersionDialog';
import { RuleSetDiffTable, RuleSetParameters } from '../features/rules/RuleSetDetails';
import { ApiError, apiFetch } from '../lib/api';
import { queryKeys } from '../lib/queryKeys';

function CopyHashButton({ hash }: { hash: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(hash);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in some environments; ignore silently.
    }
  };

  const short = shortenHash(hash);

  return (
    <span className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-border bg-surface-subtle px-1.5 py-0.5 font-mono text-[11px] text-text-secondary">
      <span>{short}</span>
      <Tooltip content={copied ? 'Copied full hash' : `Copy full hash (${hash})`}>
        <button
          type="button"
          onClick={handleCopy}
          aria-label={copied ? `Copied config hash ${short}` : `Copy config hash ${short}`}
          className="inline-flex items-center rounded-[var(--radius-sm)] p-0.5 text-text-secondary transition-colors hover:text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
        >
          {copied ? (
            <Check className="h-3 w-3 text-success" strokeWidth={1.5} />
          ) : (
            <Copy className="h-3 w-3" strokeWidth={1.5} />
          )}
        </button>
      </Tooltip>
    </span>
  );
}

function PanelErrorState({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] border border-danger/35 bg-danger-subtle px-3.5 py-2.5 text-[13px] text-danger"
    >
      <span>{message}</span>
      <Button type="button" variant="secondary" size="sm" onClick={onRetry}>
        <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
        Retry
      </Button>
    </div>
  );
}

export function RulesPage() {
  const { orgId } = useOrg();
  const [searchParams, setSearchParams] = useSearchParams();

  const [newVersionOpen, setNewVersionOpen] = useState(false);
  const [activateOpen, setActivateOpen] = useState(false);

  const orgDetailQuery = useQuery({
    queryKey: queryKeys.orgDetail(orgId),
    queryFn: () =>
      apiFetch(`/orgs/${orgId}`, { schema: orgCurrentResponseSchema }),
  });

  const timezone = orgDetailQuery.data?.organization.timezone ?? 'UTC';
  const currency = orgDetailQuery.data?.organization.defaultCurrency ?? 'INR';

  const activeQuery = useQuery({
    queryKey: queryKeys.activeRuleSet(orgId),
    queryFn: () => getActiveRuleSet(orgId),
    retry: (failureCount, err) => {
      if (err instanceof ApiError && err.status === 404) return false;
      return failureCount < 2;
    },
  });

  const listQuery = useInfiniteQuery({
    queryKey: queryKeys.ruleSets(orgId),
    queryFn: ({ pageParam }) =>
      listRuleSets(orgId, { limit: 25, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });

  const versions = useMemo(
    () => listQuery.data?.pages.flatMap((p) => p.items) ?? [],
    [listQuery.data],
  );

  const isNoActiveRuleSet =
    activeQuery.error instanceof ApiError && activeQuery.error.status === 404;

  const activeRuleSet = activeQuery.data ?? null;

  const versionParam = searchParams.get('version');
  const compareParam = searchParams.get('compare');

  const selectedRuleSet = useMemo(() => {
    if (versions.length === 0) return activeRuleSet;
    if (versionParam) {
      const parsed = Number(versionParam);
      const found = versions.find((v) => v.version === parsed);
      if (found) return found;
    }
    if (activeRuleSet) {
      return versions.find((v) => v.id === activeRuleSet.id) ?? activeRuleSet;
    }
    return versions[0] ?? null;
  }, [versions, versionParam, activeRuleSet]);

  const compareOptions = useMemo(() => {
    if (!selectedRuleSet) return [];
    return versions.filter((v) => v.id !== selectedRuleSet.id);
  }, [versions, selectedRuleSet]);

  const compareRuleSet = useMemo(() => {
    if (compareOptions.length === 0) return null;
    if (compareParam) {
      const parsed = Number(compareParam);
      const found = compareOptions.find((v) => v.version === parsed);
      if (found) return found;
    }
    if (activeRuleSet && activeRuleSet.id !== selectedRuleSet?.id) {
      return (
        compareOptions.find((v) => v.id === activeRuleSet.id) ?? compareOptions[0] ?? null
      );
    }
    return compareOptions[0] ?? null;
  }, [compareOptions, compareParam, activeRuleSet, selectedRuleSet?.id]);

  const selectVersion = (version: number) => {
    const next = new URLSearchParams(searchParams);
    next.set('version', String(version));
    setSearchParams(next, { replace: true });
  };

  const selectCompareVersion = (version: number) => {
    const next = new URLSearchParams(searchParams);
    next.set('compare', String(version));
    setSearchParams(next, { replace: true });
  };

  const columns: DataTableColumn<RuleSetResponse>[] = [
    {
      key: 'version',
      header: 'Version',
      render: (row) => (
        <span className="font-medium text-text-primary tabular-nums">v{row.version}</span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) =>
        row.isActive ? (
          <Badge variant="success">Active</Badge>
        ) : (
          <span className="text-[12px] text-text-tertiary">—</span>
        ),
    },
    {
      key: 'createdAt',
      header: 'Created',
      render: (row) => (
        <Tooltip content={row.createdAt}>
          <span className="text-text-secondary tabular-nums">
            {formatTimestamp(row.createdAt, timezone)}
          </span>
        </Tooltip>
      ),
    },
    {
      key: 'createdBy',
      header: 'Created by',
      render: (row) => (
        <span className="text-text-secondary">
          {row.createdBy.displayName || row.createdBy.email}
        </span>
      ),
    },
    {
      key: 'note',
      header: 'Note',
      render: (row) => (
        <span className="max-w-[260px] truncate text-text-secondary">
          {row.note ?? '—'}
        </span>
      ),
    },
    {
      key: 'hash',
      header: 'Hash',
      render: (row) => (
        <span className="font-mono text-[12px] text-text-secondary">
          {shortenHash(row.configHash)}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Rules"
        description="Rule sets define how Reconly matches records. Each change creates a new version; existing runs keep the version they used."
        actions={
          <Can action="rules.manage">
            <Button type="button" onClick={() => setNewVersionOpen(true)}>
              <Plus className="h-4 w-4" strokeWidth={1.5} />
              New version
            </Button>
          </Can>
        }
      />

      <Panel
        title="Active rule set"
        description="Used by all newly started reconciliation runs."
        actions={
          activeRuleSet ? (
            <div className="flex items-center gap-2">
              <span className="text-[13px] font-semibold text-text-primary tabular-nums">
                v{activeRuleSet.version}
              </span>
              <Badge variant="success">Active</Badge>
            </div>
          ) : undefined
        }
      >
        {activeQuery.isLoading ? (
          <div className="space-y-3" aria-label="Loading active rule set">
            <Skeleton className="h-4 w-64" />
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-28 w-full" />
            </div>
          </div>
        ) : activeQuery.isError && !isNoActiveRuleSet ? (
          <PanelErrorState
            message="Could not load the active rule set."
            onRetry={() => void activeQuery.refetch()}
          />
        ) : !activeRuleSet ? (
          <EmptyState
            icon={<Scale className="h-4 w-4" strokeWidth={1.5} />}
            title="No active rule set"
            description="No rule set yet. An administrator creates the first version."
          />
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-border pb-3 text-[12px] text-text-secondary">
              <div>
                <span className="text-text-tertiary">Version: </span>
                <span className="font-medium text-text-primary tabular-nums">
                  v{activeRuleSet.version}
                </span>
              </div>
              {activeRuleSet.activatedAt && (
                <div>
                  <span className="text-text-tertiary">Activated: </span>
                  <Tooltip content={activeRuleSet.activatedAt}>
                    <span className="font-medium text-text-primary tabular-nums">
                      {formatTimestamp(activeRuleSet.activatedAt, timezone)}
                    </span>
                  </Tooltip>
                </div>
              )}
              <div>
                <span className="text-text-tertiary">Created by: </span>
                <span className="font-medium text-text-primary">
                  {activeRuleSet.createdBy.displayName || activeRuleSet.createdBy.email}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-text-tertiary">Config hash: </span>
                <CopyHashButton hash={activeRuleSet.configHash} />
              </div>
            </div>

            <RuleSetParameters config={activeRuleSet.config} currency={currency} />
          </div>
        )}
      </Panel>

      <Panel
        title="Rule set versions"
        description="Immutable version history. Select any version to inspect its parameters or compare changes."
      >
        {listQuery.isError ? (
          <PanelErrorState
            message="Could not load rule set versions."
            onRetry={() => void listQuery.refetch()}
          />
        ) : !listQuery.isLoading && versions.length === 0 ? (
          <EmptyState
            icon={<Scale className="h-4 w-4" strokeWidth={1.5} />}
            title="No rule set versions"
            description="No rule set yet. An administrator creates the first version."
          />
        ) : (
          <div className="space-y-3">
            <DataTable
              columns={columns}
              data={versions}
              rowKey={(row) => row.id}
              loading={listQuery.isLoading}
              loadingRows={4}
              ariaLabel="Rule set versions"
              onRowClick={(row) => selectVersion(row.version)}
              rowClassName={(row) =>
                selectedRuleSet && row.id === selectedRuleSet.id
                  ? 'bg-info-subtle/40'
                  : undefined
              }
            />
            {listQuery.hasNextPage && (
              <div className="flex justify-center">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={listQuery.isFetchingNextPage}
                  onClick={() => void listQuery.fetchNextPage()}
                >
                  Load more
                </Button>
              </div>
            )}
          </div>
        )}
      </Panel>

      {selectedRuleSet && (
        <Panel
          title={`Version ${selectedRuleSet.version} details`}
          description={
            selectedRuleSet.note
              ? selectedRuleSet.note
              : 'Inspect parameters and compare against another version.'
          }
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {selectedRuleSet.isActive ? (
                <Badge variant="success">Active</Badge>
              ) : (
                <Can action="rules.manage">
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setActivateOpen(true)}
                  >
                    Activate this version
                  </Button>
                </Can>
              )}
            </div>
          }
        >
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-border pb-3 text-[12px] text-text-secondary">
              <div>
                <span className="text-text-tertiary">Created: </span>
                <Tooltip content={selectedRuleSet.createdAt}>
                  <span className="font-medium text-text-primary tabular-nums">
                    {formatTimestamp(selectedRuleSet.createdAt, timezone)}
                  </span>
                </Tooltip>
              </div>
              <div>
                <span className="text-text-tertiary">Created by: </span>
                <span className="font-medium text-text-primary">
                  {selectedRuleSet.createdBy.displayName || selectedRuleSet.createdBy.email}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-text-tertiary">Config hash: </span>
                <CopyHashButton hash={selectedRuleSet.configHash} />
              </div>
            </div>

            <RuleSetParameters config={selectedRuleSet.config} currency={currency} />

            {compareOptions.length > 0 && compareRuleSet && (
              <div className="space-y-3 border-t border-border pt-4">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <h3 className="text-[14px] font-semibold text-text-primary">
                      Compare versions
                    </h3>
                    <p className="text-[12px] text-text-secondary">
                      Read-only diff between v{selectedRuleSet.version} and v
                      {compareRuleSet.version}.
                    </p>
                  </div>
                  <div className="w-full sm:w-56">
                    <Select
                      label="Compare with"
                      value={String(compareRuleSet.version)}
                      onChange={(e) => selectCompareVersion(Number(e.target.value))}
                      options={compareOptions.map((v) => ({
                        value: String(v.version),
                        label: `v${v.version}${v.isActive ? ' (Active)' : ''}`,
                      }))}
                    />
                  </div>
                </div>

                <RuleSetDiffTable
                  configA={selectedRuleSet.config}
                  labelA={`v${selectedRuleSet.version}`}
                  configB={compareRuleSet.config}
                  labelB={`v${compareRuleSet.version}${compareRuleSet.isActive ? ' (Active)' : ''}`}
                  currency={currency}
                />
              </div>
            )}
          </div>
        </Panel>
      )}

      <p className="text-[12px] text-text-tertiary">
        Default values are placeholders taken from the design document and should be tuned
        with your own data before relying on them.
      </p>

      <NewVersionDialog
        open={newVersionOpen}
        onOpenChange={setNewVersionOpen}
        orgId={orgId}
        currency={currency}
        baseRuleSet={selectedRuleSet ?? activeRuleSet}
        onCreated={(version) => selectVersion(version)}
        onSelectExisting={(version) => selectVersion(version)}
      />

      <ActivateRuleSetDialog
        open={activateOpen}
        onOpenChange={setActivateOpen}
        orgId={orgId}
        currency={currency}
        targetRuleSet={selectedRuleSet}
        activeRuleSet={activeRuleSet}
      />
    </div>
  );
}

