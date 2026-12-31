import type { ReactNode } from 'react';

interface AuthLayoutProps {
  children: ReactNode;
}

function AuthBrandMark() {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect
        x="2.5"
        y="2.5"
        width="19"
        height="19"
        rx="5"
        stroke="#60A5FA"
        strokeWidth="1.75"
      />
      <path
        d="M7.5 12h9M12 7.5v9"
        stroke="#F5F7FB"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
    </svg>
  );
}

function ReconciliationFlowIllustration() {
  return (
    <svg
      viewBox="0 0 460 220"
      fill="none"
      aria-hidden="true"
      className="w-full max-w-[460px] select-none"
    >
      {/* Left column: Gateway */}
      <rect
        x="8"
        y="16"
        width="148"
        height="188"
        rx="8"
        fill="#16294D"
        stroke="#223B6B"
        strokeWidth="1"
      />
      <text
        x="24"
        y="40"
        fill="#C2CDE0"
        fontSize="11"
        fontWeight="600"
        letterSpacing="0.06em"
      >
        GATEWAY
      </text>
      <rect x="24" y="56" width="116" height="28" rx="4" fill="#0F1D38" stroke="#223B6B" />
      <circle cx="36" cy="70" r="3.5" fill="#60A5FA" />
      <rect x="48" y="67" width="68" height="6" rx="3" fill="#9FB0CC" opacity="0.7" />

      <rect x="24" y="96" width="116" height="28" rx="4" fill="#0F1D38" stroke="#223B6B" />
      <circle cx="36" cy="110" r="3.5" fill="#60A5FA" />
      <rect x="48" y="107" width="76" height="6" rx="3" fill="#9FB0CC" opacity="0.7" />

      <rect x="24" y="136" width="116" height="28" rx="4" fill="#0F1D38" stroke="#223B6B" />
      <circle cx="36" cy="150" r="3.5" fill="#F59E0B" />
      <rect x="48" y="147" width="60" height="6" rx="3" fill="#9FB0CC" opacity="0.7" />

      {/* Flow connectors */}
      <g className="auth-flow-pulse">
        <path d="M156 70H208" stroke="#60A5FA" strokeWidth="1.5" strokeDasharray="4 4" />
        <path d="M156 110H208" stroke="#60A5FA" strokeWidth="1.5" strokeDasharray="4 4" />
        <path d="M156 150H208" stroke="#F59E0B" strokeWidth="1.5" strokeDasharray="4 4" />
        <path d="M252 70H304" stroke="#34D399" strokeWidth="1.5" />
        <path d="M252 110H304" stroke="#34D399" strokeWidth="1.5" />
        <path d="M252 150H304" stroke="#F59E0B" strokeWidth="1.5" />
      </g>

      {/* Center rules hub */}
      <rect
        x="208"
        y="48"
        width="44"
        height="124"
        rx="8"
        fill="#1D4ED8"
        fillOpacity="0.22"
        stroke="#60A5FA"
        strokeWidth="1"
      />
      <circle cx="230" cy="70" r="5" fill="#34D399" />
      <circle cx="230" cy="110" r="5" fill="#34D399" />
      <circle cx="230" cy="150" r="5" fill="#F59E0B" />

      {/* Right column: Bank & Outcomes */}
      <rect
        x="304"
        y="16"
        width="148"
        height="188"
        rx="8"
        fill="#16294D"
        stroke="#223B6B"
        strokeWidth="1"
      />
      <text
        x="320"
        y="40"
        fill="#C2CDE0"
        fontSize="11"
        fontWeight="600"
        letterSpacing="0.06em"
      >
        BANK
      </text>

      <rect x="320" y="56" width="116" height="28" rx="4" fill="#0F1D38" stroke="#2E7A57" />
      <circle cx="332" cy="70" r="3.5" fill="#34D399" />
      <text x="344" y="74" fill="#F5F7FB" fontSize="11" fontWeight="500">
        Matched
      </text>

      <rect x="320" y="96" width="116" height="28" rx="4" fill="#0F1D38" stroke="#2E7A57" />
      <circle cx="332" cy="110" r="3.5" fill="#34D399" />
      <text x="344" y="114" fill="#F5F7FB" fontSize="11" fontWeight="500">
        Matched
      </text>

      <rect x="320" y="136" width="116" height="28" rx="4" fill="#0F1D38" stroke="#D97706" />
      <circle cx="332" cy="150" r="3.5" fill="#F59E0B" />
      <text x="344" y="154" fill="#F5F7FB" fontSize="11" fontWeight="500">
        Needs review
      </text>
    </svg>
  );
}

export function AuthLayout({ children }: AuthLayoutProps) {
  return (
    <div className="flex min-h-screen flex-col lg:grid lg:grid-cols-[55fr_45fr]">
      <aside
        aria-label="Reconly overview"
        className="auth-brand-panel relative overflow-hidden border-b border-auth-navy-700 lg:border-b-0 lg:border-r"
      >
        <div className="auth-brand-grid relative flex h-full flex-col justify-between gap-4 px-5 py-4 lg:gap-8 lg:p-10 xl:p-12">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 text-[16px] font-semibold tracking-[-0.01em] text-auth-navy-text">
              <AuthBrandMark />
              <span>Reconly</span>
            </div>
            <p className="text-[12px] text-auth-navy-muted lg:hidden">
              Investigate financial discrepancies.
            </p>
          </div>

          <div className="hidden lg:flex lg:flex-col lg:gap-6">
            <div className="max-w-[460px]">
              <p className="text-[28px] font-semibold leading-[1.2] tracking-[-0.02em] text-auth-navy-text">
                Financial clarity. Without the complexity.
              </p>
              <p className="mt-3 text-[14px] leading-6 text-auth-navy-muted">
                Reconly imports gateway and bank files, matches them with explicit rules, and helps
                analysts investigate exceptions. People make the final decisions.
              </p>
            </div>

            <div className="pt-2">
              <ReconciliationFlowIllustration />
            </div>
          </div>

          <p className="hidden text-[12px] text-auth-navy-subtle lg:block">
            Don&apos;t just find financial discrepancies. Investigate them.
          </p>
        </div>
      </aside>

      <main className="flex flex-1 items-center justify-center bg-auth-bg px-4 py-8 sm:px-6 lg:px-10">
        <div className="auth-card-surface w-full max-w-[400px] rounded-[var(--radius-lg)] border border-auth-card-border bg-surface p-6 sm:p-7">
          {children}
        </div>
      </main>
    </div>
  );
}

