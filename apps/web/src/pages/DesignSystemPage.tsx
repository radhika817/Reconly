import { Info, MoreHorizontal, Plus, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import {
  Badge,
  Button,
  Checkbox,
  DataTable,
  Dialog,
  DropdownMenu,
  EmptyState,
  IconButton,
  Input,
  Kbd,
  Money,
  PageHeader,
  Panel,
  Select,
  Textarea,
  Tabs,
  Tooltip,
  useToast,
  type DataTableColumn,
} from '../components/ui';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import {
  getOutcomeMeta,
  RECONCILIATION_OUTCOMES,
  type ReconciliationOutcome,
} from '../lib/outcomes';

interface SampleReconRow {
  id: string;
  gatewayRef: string;
  bankRef: string;
  expectedMinor: string;
  observedMinor: string;
  diffMinor: string;
  currency: string;
  outcome: ReconciliationOutcome;
}

const SAMPLE_ROWS: SampleReconRow[] = [
  {
    id: 'row-1',
    gatewayRef: 'PAY-1001',
    bankRef: 'UTR-9001',
    expectedMinor: '97000',
    observedMinor: '97000',
    diffMinor: '0',
    currency: 'INR',
    outcome: 'MATCHED',
  },
  {
    id: 'row-2',
    gatewayRef: 'PAY-1002',
    bankRef: 'UTR-9002',
    expectedMinor: '125000',
    observedMinor: '122500',
    diffMinor: '-2500',
    currency: 'INR',
    outcome: 'AMOUNT_MISMATCH',
  },
  {
    id: 'row-3',
    gatewayRef: 'PAY-1003',
    bankRef: '—',
    expectedMinor: '48000',
    observedMinor: '0',
    diffMinor: '-48000',
    currency: 'INR',
    outcome: 'MISSING_IN_BANK',
  },
  {
    id: 'row-4',
    gatewayRef: 'PAY-1004',
    bankRef: '—',
    expectedMinor: '215000',
    observedMinor: '0',
    diffMinor: '-215000',
    currency: 'INR',
    outcome: 'PENDING_OR_DELAYED',
  },
  {
    id: 'row-5',
    gatewayRef: 'PAY-1005',
    bankRef: 'UTR-9005',
    expectedMinor: '64000',
    observedMinor: '64000',
    diffMinor: '0',
    currency: 'INR',
    outcome: 'DUPLICATE',
  },
];

const COLOR_SWATCHES = [
  { name: 'Page background', hex: '#FAFAF8', className: 'bg-bg-page' },
  { name: 'Surface', hex: '#FFFFFF', className: 'bg-surface' },
  { name: 'Subtle surface', hex: '#F4F4F1', className: 'bg-surface-subtle' },
  { name: 'Border', hex: '#E6E5E0', className: 'bg-border' },
  { name: 'Strong border', hex: '#D4D2CB', className: 'bg-border-strong' },
  { name: 'Text primary', hex: '#1B1B18', className: 'bg-text-primary' },
  { name: 'Text secondary', hex: '#5F5E58', className: 'bg-text-secondary' },
  { name: 'Text tertiary', hex: '#8C8B84', className: 'bg-text-tertiary' },
  { name: 'Accent', hex: '#2B4A8B', className: 'bg-accent' },
  { name: 'Success', hex: '#2E7A57', className: 'bg-success' },
  { name: 'Warning', hex: '#A8661A', className: 'bg-warning' },
  { name: 'Danger', hex: '#B23A2E', className: 'bg-danger' },
];

export function DesignSystemPage() {
  useDocumentTitle('Design System');
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [tableState, setTableState] = useState<'data' | 'loading' | 'empty'>('data');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const columns: DataTableColumn<SampleReconRow>[] = [
    {
      key: 'gatewayRef',
      header: 'Gateway ref',
      sortable: true,
      render: (row) => <span className="font-mono text-[12px]">{row.gatewayRef}</span>,
    },
    {
      key: 'bankRef',
      header: 'Bank ref',
      render: (row) => (
        <span className="font-mono text-[12px] text-text-secondary">{row.bankRef}</span>
      ),
    },
    {
      key: 'expectedMinor',
      header: 'Expected',
      align: 'right',
      render: (row) => <Money amountMinor={row.expectedMinor} currency={row.currency} />,
    },
    {
      key: 'observedMinor',
      header: 'Observed',
      align: 'right',
      render: (row) => <Money amountMinor={row.observedMinor} currency={row.currency} />,
    },
    {
      key: 'diffMinor',
      header: 'Difference',
      align: 'right',
      render: (row) => <Money amountMinor={row.diffMinor} currency={row.currency} />,
    },
    {
      key: 'outcome',
      header: 'Outcome',
      render: (row) => {
        const meta = getOutcomeMeta(row.outcome);
        return <Badge variant={meta.variant}>{meta.label}</Badge>;
      },
    },
  ];

  const sortedRows =
    sortDir === 'asc' ? SAMPLE_ROWS : [...SAMPLE_ROWS].reverse();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Design system"
        description="Internal token, typography, and component reference for Reconly."
        actions={
          <Button variant="primary" size="sm" onClick={() => setDialogOpen(true)}>
            <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
            Open dialog
          </Button>
        }
      />

      {/* Colour swatches */}
      <Panel title="Colour tokens" description="Warm stone neutrals, deep ink-blue accent, and WCAG AA status pairs.">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
          {COLOR_SWATCHES.map((swatch) => (
            <div key={swatch.name} className="flex flex-col gap-1.5">
              <div
                className={`h-10 w-full rounded-[var(--radius-sm)] border border-border ${swatch.className}`}
              />
              <div>
                <p className="text-[12px] font-medium text-text-primary">{swatch.name}</p>
                <p className="font-mono text-[11px] text-text-tertiary">{swatch.hex}</p>
              </div>
            </div>
          ))}
        </div>
      </Panel>

      {/* Typography & spacing */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title="Type scale" description="Inter Variable for UI, JetBrains Mono Variable for identifiers.">
          <div className="flex flex-col gap-3">
            <div className="flex items-baseline justify-between border-b border-border pb-2">
              <span className="text-[20px] font-semibold leading-7">Page title</span>
              <span className="font-mono text-[11px] text-text-tertiary">20px / 600</span>
            </div>
            <div className="flex items-baseline justify-between border-b border-border pb-2">
              <span className="text-[14px] font-semibold leading-5">Section title</span>
              <span className="font-mono text-[11px] text-text-tertiary">14px / 600</span>
            </div>
            <div className="flex items-baseline justify-between border-b border-border pb-2">
              <span className="text-[14px] leading-5">UI body copy</span>
              <span className="font-mono text-[11px] text-text-tertiary">14px / 400</span>
            </div>
            <div className="flex items-baseline justify-between border-b border-border pb-2">
              <span className="text-[13px] leading-5">Dense table cell</span>
              <span className="font-mono text-[11px] text-text-tertiary">13px / 400</span>
            </div>
            <div className="flex items-baseline justify-between border-b border-border pb-2">
              <span className="text-[12px] font-medium text-text-secondary">Small label</span>
              <span className="font-mono text-[11px] text-text-tertiary">12px / 500</span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="font-mono text-[12px] tabular-nums">PAY-1001 · ₹1,000.50</span>
              <span className="font-mono text-[11px] text-text-tertiary">Mono + tabular</span>
            </div>
          </div>
        </Panel>

        <Panel title="Spacing (4px grid)" description="Consistent spacing increments used across layouts.">
          <div className="flex flex-col gap-2.5">
            {[4, 8, 12, 16, 24, 32].map((px) => (
              <div key={px} className="flex items-center gap-3">
                <span className="w-12 font-mono text-[11px] text-text-tertiary">{px}px</span>
                <div
                  className="h-3 rounded-[2px] bg-accent-tint border border-accent/30"
                  style={{ width: `${px * 4}px` }}
                />
              </div>
            ))}
          </div>
        </Panel>
      </div>

      {/* Buttons & Interactive controls */}
      <Panel title="Buttons & overlays" description="Primary, secondary, ghost, danger variants, sizes, and overlays.">
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary">Primary</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="danger">Danger</Button>
            <Button variant="primary" size="sm">
              Small
            </Button>
            <Button variant="secondary" loading>
              Loading
            </Button>
            <Tooltip content="Refresh reconciliation run">
              <IconButton label="Refresh" variant="secondary">
                <RefreshCw className="h-4 w-4" strokeWidth={1.5} />
              </IconButton>
            </Tooltip>
            <DropdownMenu
              trigger={
                <IconButton label="More actions" variant="secondary">
                  <MoreHorizontal className="h-4 w-4" strokeWidth={1.5} />
                </IconButton>
              }
              items={[
                { label: 'Inspect evidence', onSelect: () => toast({ title: 'Opened evidence view', variant: 'info' }) },
                { label: 'Export CSV', onSelect: () => toast({ title: 'Export queued', variant: 'success' }) },
                { label: 'Exclude record', danger: true, onSelect: () => toast({ title: 'Requires analyst reason', variant: 'warning' }) },
              ]}
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                toast({
                  title: 'Reconciliation run completed',
                  description: '5 synthetic records evaluated deterministically.',
                  variant: 'success',
                })
              }
            >
              Show toast
            </Button>
            <Kbd>⌘K</Kbd>
          </div>
        </div>
      </Panel>

      {/* Form controls */}
      <Panel title="Form controls" description="Accessible labels, focus rings, and validation states.">
        <div className="grid gap-4 sm:grid-cols-3">
          <Input label="Transaction reference" placeholder="e.g. PAY-1001" hint="Exact or alternate reference" />
          <Select
            label="Currency"
            defaultValue="INR"
            options={[
              { value: 'INR', label: 'INR — Indian Rupee' },
              { value: 'USD', label: 'USD — US Dollar' },
              { value: 'JPY', label: 'JPY — Japanese Yen' },
            ]}
          />
          <Input label="Amount minor units" defaultValue="invalid" error="Must be an integer string" />
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Textarea label="Investigation note" placeholder="Document observed settlement difference..." />
          <div className="flex flex-col justify-center gap-2 pt-2">
            <Checkbox label="Include settled batches" defaultChecked />
            <Checkbox label="Require reviewer approval above threshold" />
          </div>
        </div>
      </Panel>

      {/* Outcome badges */}
      <Panel title="Reconciliation outcome badges" description="Single canonical mapping for all 10 outcomes.">
        <div className="flex flex-wrap gap-2">
          {RECONCILIATION_OUTCOMES.map((outcome) => {
            const meta = getOutcomeMeta(outcome);
            return (
              <Badge key={outcome} variant={meta.variant}>
                {meta.label}
              </Badge>
            );
          })}
        </div>
      </Panel>

      {/* DataTable + states */}
      <Panel
        title="Data table"
        description="Compact 13px rows, tabular numerals, sortable headers, loading and empty states."
        actions={
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant={tableState === 'data' ? 'primary' : 'secondary'}
              onClick={() => setTableState('data')}
            >
              Data
            </Button>
            <Button
              size="sm"
              variant={tableState === 'loading' ? 'primary' : 'secondary'}
              onClick={() => setTableState('loading')}
            >
              Loading
            </Button>
            <Button
              size="sm"
              variant={tableState === 'empty' ? 'primary' : 'secondary'}
              onClick={() => setTableState('empty')}
            >
              Empty
            </Button>
          </div>
        }
      >
        <DataTable
          columns={columns}
          data={tableState === 'empty' ? [] : sortedRows}
          rowKey={(row) => row.id}
          loading={tableState === 'loading'}
          sortKey="gatewayRef"
          sortDirection={sortDir}
          onSort={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
        />
      </Panel>

      {/* Tabs & EmptyState */}
      <Panel title="Tabs & empty state">
        <Tabs
          items={[
            {
              id: 'evidence',
              label: 'Evidence',
              content: (
                <p className="text-[13px] text-text-secondary">
                  Gateway payment <span className="font-mono">PAY-1002</span> expected{' '}
                  <Money amountMinor="125000" currency="INR" /> vs observed{' '}
                  <Money amountMinor="122500" currency="INR" /> (difference{' '}
                  <Money amountMinor="-2500" currency="INR" />).
                </p>
              ),
            },
            {
              id: 'empty',
              label: 'Empty example',
              content: (
                <EmptyState
                  icon={<Info className="h-4 w-4" strokeWidth={1.5} />}
                  title="No audit events yet"
                  description="Events will appear here once reconciliation actions are recorded."
                />
              ),
            },
          ]}
        />
      </Panel>

      <Dialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title="Confirm reconciliation rule"
        description="This preview dialog demonstrates Radix Dialog with Reconly tokens."
        footer={
          <>
            <Button variant="secondary" onClick={() => setDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setDialogOpen(false);
                toast({ title: 'Dialog confirmed', variant: 'success' });
              }}
            >
              Confirm
            </Button>
          </>
        }
      >
        <p className="text-[13px] text-text-secondary">
          Rule versions are immutable. Activating a new version applies only to subsequent runs.
        </p>
      </Dialog>
    </div>
  );
}

