import * as DialogPrimitive from '@radix-ui/react-dialog';
import { can, healthResponseSchema, type Action, type HealthResponse } from '@reconly/shared';
import { useQuery } from '@tanstack/react-query';
import { clsx } from 'clsx';
import {
  AlertTriangle,
  ArrowLeftRight,
  Bell,
  ChevronRight,
  ChevronsUpDown,
  FileDown,
  FileSpreadsheet,
  GitCompareArrows,
  LayoutDashboard,
  Menu,
  Scale,
  ScrollText,
  X,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../features/auth/AuthProvider';
import { formatRoleLabel } from '../../features/auth/permissions';
import { getExceptionsSummary } from '../../features/exceptions/api';
import { useOrg } from '../../features/orgs/OrgContext';
import { queryKeys } from '../../lib/queryKeys';
import { DropdownMenu } from '../ui/DropdownMenu';
import { IconButton } from '../ui/IconButton';

interface NavItem {
  label: string;
  section: string;
  group: 'Work' | 'Insight' | 'Administration';
  icon: typeof LayoutDashboard;
  requiredAction?: Action;
}

const NAV_ITEMS: NavItem[] = [
  { label: 'Overview', section: 'overview', group: 'Work', icon: LayoutDashboard },
  { label: 'Imports', section: 'imports', group: 'Work', icon: FileSpreadsheet },
  { label: 'Transactions', section: 'transactions', group: 'Work', icon: ArrowLeftRight },
  { label: 'Reconciliation', section: 'reconciliation', group: 'Work', icon: GitCompareArrows },
  { label: 'Exceptions', section: 'exceptions', group: 'Work', icon: AlertTriangle },
  { label: 'Reports', section: 'reports', group: 'Insight', icon: FileDown },
  { label: 'Rules', section: 'rules', group: 'Insight', icon: Scale },
  {
    label: 'Audit log',
    section: 'audit',
    group: 'Administration',
    icon: ScrollText,
    requiredAction: 'audit.view',
  },
];

const SECTION_LABELS: Record<string, string> = {
  overview: 'Overview',
  imports: 'Imports',
  transactions: 'Transactions',
  reconciliation: 'Reconciliation',
  exceptions: 'Exceptions',
  reports: 'Reports',
  rules: 'Rules',
  audit: 'Audit log',
};

function getInitials(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}

async function fetchShellHealth(): Promise<HealthResponse> {
  const res = await fetch('/api/v1/health', { headers: { Accept: 'application/json' } });
  const json: unknown = await res.json().catch(() => null);
  if (!json) throw new Error(`HTTP ${res.status}`);
  return healthResponseSchema.parse(json);
}

function SidebarBrandMark() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="shrink-0">
      <rect x="2.5" y="2.5" width="19" height="19" rx="5" stroke="#5478C5" strokeWidth="1.75" />
      <path d="M7.5 12h9M12 7.5v9" stroke="#F5F7FB" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

export interface AppShellProps {
  children: ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const { user, logout } = useAuth();
  const { orgId, orgName, role, memberships, switchOrg } = useOrg();

  const pathParts = location.pathname.split('/').filter(Boolean);
  const currentSection = pathParts[0] === 'orgs' && pathParts[2] ? pathParts[2] : 'overview';
  const pageLabel = SECTION_LABELS[currentSection] ?? 'Not found';

  const visibleNavItems = NAV_ITEMS.filter(
    (item) => !item.requiredAction || can(role, item.requiredAction),
  );
  const workItems = visibleNavItems.filter((item) => item.group === 'Work');
  const insightItems = visibleNavItems.filter((item) => item.group === 'Insight');
  const adminItems = visibleNavItems.filter((item) => item.group === 'Administration');

  const exceptionsSummaryQuery = useQuery({
    queryKey: queryKeys.exceptionsSummary(orgId),
    queryFn: () => getExceptionsSummary(orgId),
  });
  const openExceptionsCount = exceptionsSummaryQuery.data?.openTotal ?? 0;

  const healthQuery = useQuery({
    queryKey: queryKeys.health,
    queryFn: fetchShellHealth,
    retry: false,
    staleTime: 30_000,
  });

  const hasMultipleOrgs = memberships.length > 1;
  const displayName = user?.displayName ?? 'User';
  const initials = getInitials(displayName);
  const apiHealthy = healthQuery.data?.status === 'ok';
  const dbHealthy = healthQuery.data?.checks.database === 'up';

  const renderNavGroup = (title: string, items: NavItem[]) => {
    if (items.length === 0) return null;
    return (
      <div className="flex flex-col gap-1">
        <div className="px-2.5 pb-1 text-[12px] font-medium text-sidebar-subtle">
          {title}
        </div>
        <ul className="flex flex-col gap-0.5">
          {items.map((item) => {
            const Icon = item.icon;
            const to = `/orgs/${orgId}/${item.section}`;
            const isActive = currentSection === item.section;

            return (
              <li key={item.section}>
                <Link
                  to={to}
                  aria-current={isActive ? 'page' : undefined}
                  onClick={() => setMobileNavOpen(false)}
                  className={clsx(
                    'relative flex h-8 items-center gap-2.5 rounded-[var(--radius-md)] px-2.5 text-[var(--text-sm)] transition-colors duration-150 ease-out',
                    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white',
                    isActive
                      ? 'bg-sidebar-active font-medium text-white before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-[3px] before:rounded-r before:bg-white'
                      : 'font-normal text-sidebar-muted hover:bg-sidebar-hover hover:text-sidebar-text',
                  )}
                >
                  <Icon
                    className={clsx(
                      'h-4 w-4 shrink-0',
                      isActive ? 'text-white' : 'text-sidebar-subtle',
                    )}
                    size={16}
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <span className="truncate">{item.label}</span>
                  {item.section === 'exceptions' && openExceptionsCount > 0 && (
                    <span
                      aria-label={`${openExceptionsCount} open exceptions`}
                      className={clsx(
                        'ml-auto font-mono text-[12px] font-medium tabular-nums leading-none',
                        isActive ? 'text-white/95' : 'text-sidebar-subtle',
                      )}
                    >
                      {openExceptionsCount}
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    );
  };

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between bg-sidebar-bg text-sidebar-text">
      <div className="flex min-h-0 flex-1 flex-col">
        {/* Brand */}
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-sidebar-border px-4">
          <Link
            to={`/orgs/${orgId}/overview`}
            onClick={() => setMobileNavOpen(false)}
            className="flex items-center gap-2.5 text-[15px] font-semibold tracking-[-0.01em] text-sidebar-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            <SidebarBrandMark />
            <span>Reconly</span>
          </Link>
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setMobileNavOpen(false)}
            className="inline-flex h-8 w-8 items-center justify-center rounded-[var(--radius-md)] text-sidebar-muted hover:bg-sidebar-hover hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white lg:hidden"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Organization switcher */}
        <div className="shrink-0 border-b border-sidebar-border px-3 py-3">
          {hasMultipleOrgs ? (
            <DropdownMenu
              align="start"
              contentClassName="w-[220px]"
              trigger={
                <button
                  type="button"
                  className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-md)] border border-sidebar-border bg-sidebar-surface px-2.5 py-2 text-left transition-colors duration-150 ease-out hover:border-accent-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  <span className="sr-only">Switch organization: </span>
                  <div className="min-w-0">
                    <div className="truncate text-[var(--text-sm)] font-medium text-sidebar-text">
                      {orgName}
                    </div>
                    <div className="truncate text-[12px] text-sidebar-subtle">
                      {formatRoleLabel(role)}
                    </div>
                  </div>
                  <ChevronsUpDown
                    className="h-3.5 w-3.5 shrink-0 text-sidebar-subtle"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                </button>
              }
              items={memberships.map((m) => ({
                label: m.orgName,
                description: formatRoleLabel(m.role),
                checked: m.orgId === orgId,
                onSelect: () => {
                  setMobileNavOpen(false);
                  switchOrg(m.orgId);
                },
              }))}
            />
          ) : (
            <div className="rounded-[var(--radius-md)] border border-sidebar-border bg-sidebar-surface px-2.5 py-2">
              <div className="truncate text-[var(--text-sm)] font-medium text-sidebar-text">{orgName}</div>
              <div className="truncate text-[12px] text-sidebar-subtle">{formatRoleLabel(role)}</div>
            </div>
          )}
        </div>

        {/* Grouped primary navigation */}
        <nav aria-label="Primary" className="flex flex-1 flex-col gap-5 overflow-y-auto px-3 py-4">
          {renderNavGroup('Work', workItems)}
          {renderNavGroup('Insight', insightItems)}
          {renderNavGroup('Administration', adminItems)}
        </nav>
      </div>

      {/* Bottom system health + user profile */}
      <div className="shrink-0 border-t border-sidebar-border">
        <div className="flex items-center justify-between border-b border-sidebar-border px-3.5 py-2 text-[12px]">
          <span className="font-medium text-sidebar-subtle">System</span>
          <span className="inline-flex items-center gap-1.5 text-sidebar-muted">
            <span
              aria-hidden="true"
              className={clsx(
                'h-2 w-2 rounded-full',
                healthQuery.isError
                  ? 'bg-danger'
                  : apiHealthy && dbHealthy
                    ? 'bg-emerald-400'
                    : 'bg-amber-400',
              )}
            />
            <span>
              {healthQuery.isError
                ? 'Unreachable'
                : apiHealthy && dbHealthy
                  ? 'API & DB healthy'
                  : 'Checking…'}
            </span>
          </span>
        </div>

        <div className="p-2.5">
          <DropdownMenu
            align="start"
            contentClassName="w-[220px]"
            trigger={
              <button
                type="button"
                className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-md)] px-2 py-1.5 text-left transition-colors duration-150 ease-out hover:bg-sidebar-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                <span className="sr-only">Account menu: </span>
                <div className="flex min-w-0 items-center gap-2.5">
                  <div
                    aria-hidden="true"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-sidebar-border bg-sidebar-surface text-[12px] font-semibold text-sidebar-text"
                  >
                    {initials}
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-[var(--text-sm)] font-medium text-sidebar-text">
                      {displayName}
                    </p>
                    <p className="truncate text-[12px] text-sidebar-subtle">{user?.email ?? ''}</p>
                  </div>
                </div>
                <ChevronsUpDown
                  className="h-3.5 w-3.5 shrink-0 text-sidebar-subtle"
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
              </button>
            }
            items={[
              {
                label: 'Sign out',
                danger: true,
                onSelect: () => {
                  setMobileNavOpen(false);
                  void logout();
                },
              },
            ]}
          />
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-bg-page text-text-primary">
      {/* Skip to content link */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-[var(--radius-md)] focus:bg-surface focus:px-3 focus:py-1.5 focus:text-[var(--text-sm)] focus:font-medium focus:text-text-primary focus:shadow-[var(--shadow-popover)]"
      >
        Skip to content
      </a>

      {/* Desktop fixed sidebar */}
      <aside className="hidden w-[248px] shrink-0 lg:block">
        <div className="sticky top-0 h-screen">{sidebarContent}</div>
      </aside>

      {/* Mobile drawer with Radix focus trap */}
      <DialogPrimitive.Root open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-text-primary/35 lg:hidden" />
          <DialogPrimitive.Content
            aria-label="Navigation menu"
            className="fixed inset-y-0 left-0 z-50 w-[248px] max-w-[85vw] bg-sidebar-bg outline-none lg:hidden"
          >
            <DialogPrimitive.Title className="sr-only">Navigation menu</DialogPrimitive.Title>
            {sidebarContent}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>

      {/* Main column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar */}
        <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border bg-surface px-4 lg:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <IconButton
              label="Open navigation menu"
              size="sm"
              className="lg:hidden"
              onClick={() => setMobileNavOpen(true)}
            >
              <Menu className="h-4 w-4" strokeWidth={1.5} />
            </IconButton>
            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-[var(--text-sm)]">
              <Link
                to={`/orgs/${orgId}/overview`}
                className="truncate text-text-secondary transition-colors hover:text-text-primary"
              >
                {orgName}
              </Link>
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden="true" />
              <span className="truncate font-semibold text-text-primary">{pageLabel}</span>
            </nav>
          </div>

          <div className="flex items-center gap-2">
            <DropdownMenu
              align="end"
              contentClassName="w-[240px]"
              trigger={
                <button
                  type="button"
                  aria-label="Notifications"
                  className="relative inline-flex h-8 w-8 items-center justify-center rounded-[var(--radius-md)] border border-border-control bg-surface text-text-secondary transition-colors duration-150 ease-out hover:border-text-secondary hover:text-text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  <Bell className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                  {openExceptionsCount > 0 && (
                    <span
                      aria-hidden="true"
                      className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-accent"
                    />
                  )}
                </button>
              }
              items={[
                {
                  label: `Open exceptions (${openExceptionsCount})`,
                  description: 'Review active reconciliation queue',
                  onSelect: () => navigate(`/orgs/${orgId}/exceptions`),
                },
                {
                  label: 'Pending approvals',
                  description: 'Items awaiting four-eyes decision',
                  onSelect: () => navigate(`/orgs/${orgId}/exceptions?pending=approval`),
                },
              ]}
            />

            <DropdownMenu
              align="end"
              contentClassName="w-[200px]"
              trigger={
                <button
                  type="button"
                  className="hidden sm:inline-flex h-8 items-center gap-2 rounded-[var(--radius-md)] border border-border-control bg-surface px-2 text-left transition-colors duration-150 ease-out hover:border-text-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  <span className="sr-only">User profile menu: </span>
                  <span
                    aria-hidden="true"
                    className="flex h-5 w-5 items-center justify-center rounded-full bg-accent-tint text-[12px] font-semibold text-accent"
                  >
                    {initials}
                  </span>
                  <span className="max-w-[110px] truncate text-[12px] font-medium text-text-primary">
                    {displayName}
                  </span>
                </button>
              }
              items={[
                {
                  label: `${formatRoleLabel(role)} · ${orgName}`,
                  onSelect: () => navigate(`/orgs/${orgId}/overview`),
                },
                {
                  label: 'Sign out',
                  danger: true,
                  onSelect: () => void logout(),
                },
              ]}
            />
          </div>
        </header>

        {/* Main scrollable area */}
        <main id="main-content" className="flex-1 overflow-y-auto px-4 py-6 lg:px-8">
          <div className="mx-auto w-full max-w-[1280px]">{children}</div>
        </main>
      </div>
    </div>
  );
}
