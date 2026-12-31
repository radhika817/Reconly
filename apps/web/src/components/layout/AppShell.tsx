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
  Search,
  X,
} from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../features/auth/AuthProvider';
import { formatRoleLabel } from '../../features/auth/permissions';
import { getExceptionsSummary } from '../../features/exceptions/api';
import { useOrg } from '../../features/orgs/OrgContext';
import { queryKeys } from '../../lib/queryKeys';
import { Dialog } from '../ui/Dialog';
import { DropdownMenu } from '../ui/DropdownMenu';
import { IconButton } from '../ui/IconButton';
import { Kbd } from '../ui/Kbd';

interface NavItem {
  label: string;
  section: string;
  group: 'WORKSPACE' | 'MANAGEMENT';
  icon: typeof LayoutDashboard;
  requiredAction?: Action;
}

const NAV_ITEMS: NavItem[] = [
  { label: 'Overview', section: 'overview', group: 'WORKSPACE', icon: LayoutDashboard },
  { label: 'Imports', section: 'imports', group: 'WORKSPACE', icon: FileSpreadsheet },
  { label: 'Transactions', section: 'transactions', group: 'WORKSPACE', icon: ArrowLeftRight },
  { label: 'Reconciliation', section: 'reconciliation', group: 'WORKSPACE', icon: GitCompareArrows },
  { label: 'Exceptions', section: 'exceptions', group: 'WORKSPACE', icon: AlertTriangle },
  { label: 'Reports', section: 'reports', group: 'MANAGEMENT', icon: FileDown },
  { label: 'Rules', section: 'rules', group: 'MANAGEMENT', icon: Scale },
  {
    label: 'Audit log',
    section: 'audit',
    group: 'MANAGEMENT',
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
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const { user, logout } = useAuth();
  const { orgId, orgName, role, memberships, switchOrg } = useOrg();

  const pathParts = location.pathname.split('/').filter(Boolean);
  const currentSection = pathParts[0] === 'orgs' && pathParts[2] ? pathParts[2] : 'overview';
  const pageLabel = SECTION_LABELS[currentSection] ?? 'Not found';

  const visibleNavItems = NAV_ITEMS.filter(
    (item) => !item.requiredAction || can(role, item.requiredAction),
  );
  const workspaceItems = visibleNavItems.filter((item) => item.group === 'WORKSPACE');
  const managementItems = visibleNavItems.filter((item) => item.group === 'MANAGEMENT');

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

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const hasMultipleOrgs = memberships.length > 1;
  const displayName = user?.displayName ?? 'User';
  const initials = getInitials(displayName);
  const apiHealthy = healthQuery.data?.status === 'ok';
  const dbHealthy = healthQuery.data?.checks.database === 'up';

  const handleGlobalSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = searchQuery.trim();
    setSearchOpen(false);
    setSearchQuery('');
    if (trimmed) {
      navigate(`/orgs/${orgId}/transactions?q=${encodeURIComponent(trimmed)}`);
    } else {
      navigate(`/orgs/${orgId}/transactions`);
    }
  };

  const renderNavGroup = (title: string, items: NavItem[]) => {
    if (items.length === 0) return null;
    return (
      <div className="flex flex-col gap-1">
        <div className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-sidebar-subtle">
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
                    'relative flex items-center gap-2.5 rounded-[var(--radius-md)] px-2.5 py-2 text-[13px] transition-colors duration-150 ease-out',
                    isActive
                      ? 'bg-sidebar-active font-semibold text-white'
                      : 'font-medium text-sidebar-muted hover:bg-sidebar-hover hover:text-sidebar-text',
                  )}
                >
                  <Icon
                    className={clsx(
                      'h-4 w-4 shrink-0',
                      isActive ? 'text-white' : 'text-sidebar-subtle',
                    )}
                    size={16}
                    strokeWidth={1.6}
                  />
                  <span className="truncate">{item.label}</span>
                  {item.section === 'exceptions' && openExceptionsCount > 0 && (
                    <span
                      aria-label={`${openExceptionsCount} open exceptions`}
                      className={clsx(
                        'ml-auto rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums leading-none',
                        isActive
                          ? 'bg-white/20 text-white'
                          : 'border border-sidebar-border bg-sidebar-surface text-sidebar-text',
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
        <div className="flex h-13 shrink-0 items-center justify-between border-b border-sidebar-border px-4">
          <Link
            to={`/orgs/${orgId}/overview`}
            onClick={() => setMobileNavOpen(false)}
            className="flex items-center gap-2.5 text-[15px] font-semibold tracking-[-0.01em] text-sidebar-text"
          >
            <SidebarBrandMark />
            <span>Reconly</span>
          </Link>
          <button
            type="button"
            aria-label="Close navigation menu"
            onClick={() => setMobileNavOpen(false)}
            className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-sm)] text-sidebar-muted hover:bg-sidebar-hover hover:text-white lg:hidden"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* Organization switcher */}
        <div className="shrink-0 border-b border-sidebar-border px-3 py-2.5">
          {hasMultipleOrgs ? (
            <DropdownMenu
              align="start"
              contentClassName="w-[220px]"
              trigger={
                <button
                  type="button"
                  className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-md)] border border-sidebar-border bg-sidebar-surface px-2.5 py-2 text-left transition-colors duration-150 ease-out hover:border-accent-soft"
                >
                  <span className="sr-only">Switch organization: </span>
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-medium text-sidebar-text">
                      {orgName}
                    </div>
                    <div className="truncate text-[11px] text-sidebar-subtle">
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
              <div className="truncate text-[13px] font-medium text-sidebar-text">{orgName}</div>
              <div className="truncate text-[11px] text-sidebar-subtle">{formatRoleLabel(role)}</div>
            </div>
          )}
        </div>

        {/* Grouped primary navigation */}
        <nav aria-label="Primary" className="flex flex-1 flex-col gap-4 overflow-y-auto px-3 py-3.5">
          {renderNavGroup('WORKSPACE', workspaceItems)}
          {renderNavGroup('MANAGEMENT', managementItems)}
        </nav>
      </div>

      {/* Bottom system health + user profile */}
      <div className="shrink-0 border-t border-sidebar-border">
        <div className="flex items-center justify-between border-b border-sidebar-border px-3.5 py-2 text-[11px]">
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
                className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-md)] px-2 py-1.5 text-left transition-colors duration-150 ease-out hover:bg-sidebar-hover"
              >
                <span className="sr-only">Account menu: </span>
                <div className="flex min-w-0 items-center gap-2.5">
                  <div
                    aria-hidden="true"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-sidebar-border bg-sidebar-surface text-[11px] font-semibold text-sidebar-text"
                  >
                    {initials}
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-[13px] font-medium text-sidebar-text">
                      {displayName}
                    </p>
                    <p className="truncate text-[11px] text-sidebar-subtle">{user?.email ?? ''}</p>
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
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-[var(--radius-md)] focus:bg-surface focus:px-3 focus:py-1.5 focus:text-[13px] focus:font-medium focus:text-text-primary focus:shadow-[var(--shadow-popover)]"
      >
        Skip to content
      </a>

      {/* Desktop fixed sidebar */}
      <aside className="hidden w-[244px] shrink-0 lg:block">
        <div className="sticky top-0 h-screen">{sidebarContent}</div>
      </aside>

      {/* Mobile drawer */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-40 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div
            className="fixed inset-0 bg-text-primary/35"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-50 w-[244px] max-w-[85vw] bg-sidebar-bg">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar */}
        <header className="sticky top-0 z-20 flex h-13 shrink-0 items-center justify-between gap-3 border-b border-border bg-surface px-4 lg:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <IconButton
              label="Open navigation menu"
              size="sm"
              className="lg:hidden"
              onClick={() => setMobileNavOpen(true)}
            >
              <Menu className="h-4 w-4" strokeWidth={1.5} />
            </IconButton>
            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-[13px]">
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
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="inline-flex h-8 items-center gap-2 rounded-[var(--radius-md)] border border-border bg-bg-page px-2.5 text-[13px] text-text-secondary transition-colors duration-150 ease-out hover:border-border-strong hover:text-text-primary"
            >
              <Search className="h-3.5 w-3.5 text-text-tertiary" strokeWidth={1.5} aria-hidden="true" />
              <span className="sr-only sm:hidden">Search transactions</span>
              <span className="hidden sm:inline">Search transactions…</span>
              <Kbd className="hidden sm:inline-flex">⌘K</Kbd>
            </button>

            <DropdownMenu
              align="end"
              contentClassName="w-[240px]"
              trigger={
                <button
                  type="button"
                  aria-label="Notifications"
                  className="relative inline-flex h-8 w-8 items-center justify-center rounded-[var(--radius-md)] border border-border bg-surface text-text-secondary transition-colors duration-150 ease-out hover:border-border-strong hover:text-text-primary"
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
                  className="hidden sm:inline-flex h-8 items-center gap-2 rounded-[var(--radius-md)] border border-border bg-surface px-2 text-left transition-colors duration-150 ease-out hover:border-border-strong"
                >
                  <span className="sr-only">User profile menu: </span>
                  <span
                    aria-hidden="true"
                    className="flex h-5 w-5 items-center justify-center rounded-full bg-accent-tint text-[10px] font-semibold text-accent"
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

      {/* Global Quick Search / Jump Dialog */}
      <Dialog
        open={searchOpen}
        onOpenChange={setSearchOpen}
        title="Quick search & navigation"
        description="Search transactions by reference or jump directly to a workspace section."
      >
        <form onSubmit={handleGlobalSearchSubmit} className="flex flex-col gap-4">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-tertiary"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <input
              type="text"
              autoFocus
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Enter transaction reference or ID…"
              className="h-9 w-full rounded-[var(--radius-md)] border border-border bg-surface pl-9 pr-3 text-[13px] text-text-primary placeholder:text-text-tertiary focus:border-accent"
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {visibleNavItems.map((item) => (
              <button
                key={item.section}
                type="button"
                onClick={() => {
                  setSearchOpen(false);
                  navigate(`/orgs/${orgId}/${item.section}`);
                }}
                className="rounded-[var(--radius-sm)] border border-border bg-bg-page px-2.5 py-1 text-[12px] font-medium text-text-secondary transition-colors hover:border-border-strong hover:text-text-primary"
              >
                {item.label}
              </button>
            ))}
          </div>
        </form>
      </Dialog>
    </div>
  );
}
