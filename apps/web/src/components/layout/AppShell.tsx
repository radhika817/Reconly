import { can, type Action } from '@reconly/shared';
import { clsx } from 'clsx';
import {
  AlertTriangle,
  ArrowLeftRight,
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
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../../features/auth/AuthProvider';
import { formatRoleLabel } from '../../features/auth/permissions';
import { getExceptionsSummary } from '../../features/exceptions/api';
import { useOrg } from '../../features/orgs/OrgContext';
import { queryKeys } from '../../lib/queryKeys';
import { DropdownMenu } from '../ui/DropdownMenu';
import { IconButton } from '../ui/IconButton';
import { Kbd } from '../ui/Kbd';
import { ReconlyMark } from './ReconlyMark';

interface NavItem {
  label: string;
  section: string;
  icon: typeof LayoutDashboard;
  requiredAction?: Action;
}

const NAV_ITEMS: NavItem[] = [
  { label: 'Overview', section: 'overview', icon: LayoutDashboard },
  { label: 'Imports', section: 'imports', icon: FileSpreadsheet },
  { label: 'Transactions', section: 'transactions', icon: ArrowLeftRight },
  { label: 'Reconciliation', section: 'reconciliation', icon: GitCompareArrows },
  { label: 'Exceptions', section: 'exceptions', icon: AlertTriangle },
  { label: 'Reports', section: 'reports', icon: FileDown },
  { label: 'Rules', section: 'rules', icon: Scale },
  { label: 'Audit log', section: 'audit', icon: ScrollText, requiredAction: 'audit.view' },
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
  if (parts.length === 0) {
    return '?';
  }
  if (parts.length === 1) {
    return parts[0]!.slice(0, 2).toUpperCase();
  }
  return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
}

export interface AppShellProps {
  children: ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const location = useLocation();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const { user, logout } = useAuth();
  const { orgId, orgName, role, memberships, switchOrg } = useOrg();

  const pathParts = location.pathname.split('/').filter(Boolean);
  const currentSection = pathParts[0] === 'orgs' && pathParts[2] ? pathParts[2] : 'overview';
  const pageLabel = SECTION_LABELS[currentSection] ?? 'Not found';

  const visibleNavItems = NAV_ITEMS.filter(
    (item) => !item.requiredAction || can(role, item.requiredAction),
  );

  const exceptionsSummaryQuery = useQuery({
    queryKey: queryKeys.exceptionsSummary(orgId),
    queryFn: () => getExceptionsSummary(orgId),
  });
  const openExceptionsCount = exceptionsSummaryQuery.data?.openTotal ?? 0;

  const hasMultipleOrgs = memberships.length > 1;
  const displayName = user?.displayName ?? 'User';
  const initials = getInitials(displayName);

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between bg-surface">
      <div>
        {/* Brand */}
        <div className="flex h-12 items-center justify-between border-b border-border px-4">
          <Link
            to={`/orgs/${orgId}/overview`}
            onClick={() => setMobileNavOpen(false)}
            className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.01em] text-text-primary"
          >
            <ReconlyMark />
            <span>Reconly</span>
          </Link>
          <IconButton
            label="Close navigation menu"
            size="sm"
            className="lg:hidden"
            onClick={() => setMobileNavOpen(false)}
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </IconButton>
        </div>

        {/* Organization switcher */}
        <div className="border-b border-border px-3 py-2.5">
          {hasMultipleOrgs ? (
            <DropdownMenu
              align="start"
              contentClassName="w-[208px]"
              trigger={
                <button
                  type="button"
                  className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-md)] border border-border bg-surface-subtle px-2.5 py-1.5 text-left transition-colors duration-150 ease-out hover:border-border-strong"
                >
                  <span className="sr-only">Switch organization: </span>
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-medium text-text-primary">
                      {orgName}
                    </div>
                    <div className="truncate text-[11px] text-text-secondary">
                      {formatRoleLabel(role)}
                    </div>
                  </div>
                  <ChevronsUpDown
                    className="h-3.5 w-3.5 shrink-0 text-text-secondary"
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
            <div className="rounded-[var(--radius-md)] border border-border bg-surface-subtle px-2.5 py-1.5">
              <div className="truncate text-[13px] font-medium text-text-primary">{orgName}</div>
              <div className="truncate text-[11px] text-text-secondary">{formatRoleLabel(role)}</div>
            </div>
          )}
        </div>

        {/* Primary navigation */}
        <nav aria-label="Primary" className="px-2 py-3">
          <ul className="flex flex-col gap-0.5">
            {visibleNavItems.map((item) => {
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
                      'relative flex items-center gap-2.5 rounded-[var(--radius-md)] px-2.5 py-1.5 text-[13px] transition-colors duration-150 ease-out',
                      isActive
                        ? 'font-semibold text-text-primary'
                        : 'font-medium text-text-secondary hover:bg-surface-subtle hover:text-text-primary',
                    )}
                  >
                    {isActive && (
                      <span
                        aria-hidden="true"
                        className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-accent"
                      />
                    )}
                    <Icon
                      className={clsx(
                        'h-4 w-4 shrink-0',
                        isActive ? 'text-accent' : 'text-text-tertiary',
                      )}
                      size={16}
                      strokeWidth={1.5}
                    />
                    <span className="truncate">{item.label}</span>
                    {item.section === 'exceptions' && openExceptionsCount > 0 && (
                      <span
                        aria-label={`${openExceptionsCount} open exceptions`}
                        className="ml-auto rounded-full border border-border bg-surface-subtle px-1.5 py-0.5 text-[11px] font-medium tabular-nums leading-none text-text-secondary"
                      >
                        {openExceptionsCount}
                      </span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>

      {/* Bottom user menu */}
      <div className="border-t border-border p-3">
        <DropdownMenu
          align="start"
          contentClassName="w-[208px]"
          trigger={
            <button
              type="button"
              className="flex w-full items-center justify-between gap-2 rounded-[var(--radius-md)] px-1.5 py-1.5 text-left transition-colors duration-150 ease-out hover:bg-surface-subtle"
            >
              <span className="sr-only">Account menu: </span>
              <div className="flex min-w-0 items-center gap-2.5">
                <div
                  aria-hidden="true"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border bg-surface-subtle text-[11px] font-semibold text-text-secondary"
                >
                  {initials}
                </div>
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-medium text-text-primary">{displayName}</p>
                  <p className="truncate text-[11px] text-text-secondary">
                    {user?.email ?? ''}
                  </p>
                  <p className="truncate text-[11px] text-text-secondary">
                    {formatRoleLabel(role)}
                  </p>
                </div>
              </div>
              <ChevronsUpDown
                className="h-3.5 w-3.5 shrink-0 text-text-secondary"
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
      <aside className="hidden w-[232px] shrink-0 border-r border-border lg:block">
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
            className="fixed inset-0 bg-text-primary/25"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative z-50 w-[232px] max-w-[85vw] border-r border-border bg-surface">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar */}
        <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center justify-between gap-4 border-b border-border bg-surface px-4 lg:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <IconButton
              label="Open navigation menu"
              size="sm"
              className="lg:hidden"
              onClick={() => setMobileNavOpen(true)}
            >
              <Menu className="h-4 w-4" strokeWidth={1.5} />
            </IconButton>
            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-[13px]">
              <span className="truncate text-text-secondary">{orgName}</span>
              <span aria-hidden="true" className="text-text-secondary">
                /
              </span>
              <span className="truncate font-medium text-text-primary">{pageLabel}</span>
            </nav>
          </div>

          <button
            type="button"
            title="Search (command palette coming soon)"
            className="inline-flex h-8 items-center gap-2 rounded-[var(--radius-md)] border border-border bg-surface-subtle px-2.5 text-[13px] text-text-secondary transition-colors duration-150 ease-out hover:border-border-strong hover:text-text-primary"
          >
            <Search className="h-3.5 w-3.5 text-text-tertiary" strokeWidth={1.5} />
            <span className="hidden sm:inline">Search</span>
            <Kbd className="hidden sm:inline-flex">⌘K</Kbd>
          </button>
        </header>

        {/* Main scrollable area */}
        <main id="main-content" className="flex-1 overflow-y-auto px-4 py-6 lg:px-8">
          <div className="mx-auto w-full max-w-[1280px]">{children}</div>
        </main>
      </div>
    </div>
  );
}
