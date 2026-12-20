import { clsx } from 'clsx';
import {
  AlertTriangle,
  ArrowLeftRight,
  ChevronsUpDown,
  FileSpreadsheet,
  GitCompareArrows,
  LayoutDashboard,
  Menu,
  Scale,
  ScrollText,
  Search,
  X,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { IconButton } from '../components/ui/IconButton';
import { Kbd } from '../components/ui/Kbd';

interface NavItem {
  label: string;
  to: string;
  icon: typeof LayoutDashboard;
}

const NAV_ITEMS: NavItem[] = [
  { label: 'Overview', to: '/', icon: LayoutDashboard },
  { label: 'Imports', to: '/imports', icon: FileSpreadsheet },
  { label: 'Transactions', to: '/transactions', icon: ArrowLeftRight },
  { label: 'Reconciliation', to: '/reconciliation', icon: GitCompareArrows },
  { label: 'Exceptions', to: '/exceptions', icon: AlertTriangle },
  { label: 'Rules', to: '/rules', icon: Scale },
  { label: 'Audit log', to: '/audit', icon: ScrollText },
];

const ROUTE_LABELS: Record<string, string> = {
  '/': 'Overview',
  '/imports': 'Imports',
  '/transactions': 'Transactions',
  '/reconciliation': 'Reconciliation',
  '/exceptions': 'Exceptions',
  '/rules': 'Rules',
  '/audit': 'Audit log',
  '/design': 'Design system',
};

function ReconlyMark() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="2" y="2" width="16" height="16" rx="4" stroke="#2B4A8B" strokeWidth="1.75" />
      <path d="M6 10h8M10 6v8" stroke="#2B4A8B" strokeWidth="1.75" strokeLinecap="round" />
    </svg>
  );
}

export interface AppShellProps {
  children: ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const location = useLocation();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const pageLabel = ROUTE_LABELS[location.pathname] ?? 'Not found';

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between bg-surface">
      <div>
        {/* Brand */}
        <div className="flex h-12 items-center justify-between border-b border-border px-4">
          <Link
            to="/"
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

        {/* Organization switcher placeholder */}
        <div className="border-b border-border px-3 py-2.5">
          <button
            type="button"
            disabled
            aria-label="Organization switcher (Demo Organization)"
            className="flex w-full cursor-not-allowed items-center justify-between rounded-[var(--radius-md)] border border-border bg-surface-subtle px-2.5 py-1.5 text-left text-[13px] font-medium text-text-primary opacity-85"
          >
            <span className="truncate">Demo Organization</span>
            <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-text-tertiary" strokeWidth={1.5} />
          </button>
        </div>

        {/* Primary navigation */}
        <nav aria-label="Primary" className="px-2 py-3">
          <ul className="flex flex-col gap-0.5">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive =
                item.to === '/'
                  ? location.pathname === '/'
                  : location.pathname.startsWith(item.to);

              return (
                <li key={item.to}>
                  <Link
                    to={item.to}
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
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>

      {/* Bottom user placeholder */}
      <div className="border-t border-border p-3">
        <div className="flex items-center gap-2.5 rounded-[var(--radius-md)] px-1.5 py-1">
          <div
            aria-hidden="true"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border bg-surface-subtle text-[11px] font-semibold text-text-secondary"
          >
            DU
          </div>
          <div className="min-w-0">
            <p className="truncate text-[13px] font-medium text-text-primary">Demo User</p>
            <p className="truncate text-[11px] text-text-tertiary">Analyst</p>
          </div>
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
      <aside className="hidden w-[232px] shrink-0 border-r border-border lg:block">
        <div className="sticky top-0 h-screen">{sidebarContent}</div>
      </aside>

      {/* Mobile drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation menu">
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
          <div className="flex items-center gap-2 min-w-0">
            <IconButton
              label="Open navigation menu"
              size="sm"
              className="lg:hidden"
              onClick={() => setMobileNavOpen(true)}
            >
              <Menu className="h-4 w-4" strokeWidth={1.5} />
            </IconButton>
            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-[13px]">
              <span className="text-text-tertiary">Reconly</span>
              <span aria-hidden="true" className="text-text-tertiary">
                /
              </span>
              <span className="truncate font-medium text-text-primary">{pageLabel}</span>
            </nav>
          </div>

          <button
            type="button"
            aria-label="Search (command palette coming soon)"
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

