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
    <div className="relative w-full max-w-[540px] py-3">
      {/* Soft radial blue glow behind illustration */}
      <div
        aria-hidden="true"
        className="auth-illustration-glow pointer-events-none absolute -inset-6 rounded-full"
      />

      {/* Decorative floating status cards (qualitative only, no hardcoded metrics) */}
      <div
        aria-hidden="true"
        className="relative z-10 mb-3 flex items-center justify-between gap-3 px-1"
      >
        <div className="inline-flex items-center gap-2 rounded-[var(--radius-md)] border border-auth-navy-700 bg-auth-navy-800/95 px-3 py-1.5 shadow-sm">
          <span className="h-2 w-2 rounded-full bg-emerald-400" />
          <span className="text-[11px] font-medium text-auth-navy-text">5-Stage Engine</span>
          <span className="text-[11px] text-auth-navy-subtle">Deterministic</span>
        </div>

        <div className="inline-flex items-center gap-2 rounded-[var(--radius-md)] border border-auth-navy-700 bg-auth-navy-800/95 px-3 py-1.5 shadow-sm">
          <span className="h-2 w-2 rounded-full bg-amber-400" />
          <span className="text-[11px] font-medium text-auth-navy-text">Four-Eyes Review</span>
          <span className="text-[11px] text-auth-navy-subtle">Audit ready</span>
        </div>
      </div>

      <svg
        viewBox="0 0 540 248"
        fill="none"
        aria-hidden="true"
        className="relative z-10 w-full select-none"
      >
        {/* Left column: Gateway */}
        <rect
          x="6"
          y="10"
          width="174"
          height="226"
          rx="10"
          fill="#16294D"
          stroke="#264378"
          strokeWidth="1.25"
        />
        <text
          x="22"
          y="36"
          fill="#C2CDE0"
          fontSize="11"
          fontWeight="600"
          letterSpacing="0.07em"
        >
          GATEWAY
        </text>
        <rect x="118" y="23" width="46" height="18" rx="9" fill="#0F1D38" stroke="#264378" />
        <text x="128" y="35" fill="#9FB0CC" fontSize="9.5" fontWeight="500">
          CSV
        </text>

        {/* Gateway Row 1 */}
        <rect x="22" y="54" width="142" height="36" rx="6" fill="#0F1D38" stroke="#223B6B" />
        <circle cx="36" cy="72" r="4" fill="#60A5FA" />
        <rect x="48" y="65" width="74" height="6" rx="3" fill="#C2CDE0" opacity="0.75" />
        <rect x="48" y="76" width="48" height="4" rx="2" fill="#9FB0CC" opacity="0.45" />

        {/* Gateway Row 2 */}
        <rect x="22" y="102" width="142" height="36" rx="6" fill="#0F1D38" stroke="#223B6B" />
        <circle cx="36" cy="120" r="4" fill="#60A5FA" />
        <rect x="48" y="113" width="84" height="6" rx="3" fill="#C2CDE0" opacity="0.75" />
        <rect x="48" y="124" width="54" height="4" rx="2" fill="#9FB0CC" opacity="0.45" />

        {/* Gateway Row 3 */}
        <rect x="22" y="150" width="142" height="36" rx="6" fill="#0F1D38" stroke="#223B6B" />
        <circle cx="36" cy="168" r="4" fill="#F59E0B" />
        <rect x="48" y="161" width="66" height="6" rx="3" fill="#C2CDE0" opacity="0.75" />
        <rect x="48" y="172" width="44" height="4" rx="2" fill="#9FB0CC" opacity="0.45" />

        <text x="22" y="214" fill="#9FB0CC" fontSize="10">
          Normalized records
        </text>

        {/* Animated Flow Connectors */}
        <g className="auth-flow-pulse">
          <path
            d="M180 72H238"
            stroke="#60A5FA"
            strokeWidth="1.75"
            strokeDasharray="4 4"
            className="auth-flow-line"
          />
          <path
            d="M180 120H238"
            stroke="#60A5FA"
            strokeWidth="1.75"
            strokeDasharray="4 4"
            className="auth-flow-line"
          />
          <path
            d="M180 168H238"
            stroke="#F59E0B"
            strokeWidth="1.75"
            strokeDasharray="4 4"
            className="auth-flow-line"
          />
          <path d="M302 72H360" stroke="#34D399" strokeWidth="1.75" />
          <path d="M302 120H360" stroke="#34D399" strokeWidth="1.75" />
          <path d="M302 168H360" stroke="#F59E0B" strokeWidth="1.75" />
        </g>

        {/* Center Rules Hub */}
        <rect
          x="238"
          y="40"
          width="64"
          height="160"
          rx="10"
          fill="#1D4ED8"
          fillOpacity="0.22"
          stroke="#60A5FA"
          strokeWidth="1.25"
        />
        <text
          x="270"
          y="56"
          textAnchor="middle"
          fill="#C2CDE0"
          fontSize="9"
          fontWeight="600"
          letterSpacing="0.06em"
        >
          RULES
        </text>
        <circle cx="270" cy="72" r="6" fill="#34D399" />
        <circle cx="270" cy="120" r="6" fill="#34D399" />
        <circle cx="270" cy="168" r="6" fill="#F59E0B" />

        {/* Right column: Bank & Outcomes */}
        <rect
          x="360"
          y="10"
          width="174"
          height="226"
          rx="10"
          fill="#16294D"
          stroke="#264378"
          strokeWidth="1.25"
        />
        <text
          x="376"
          y="36"
          fill="#C2CDE0"
          fontSize="11"
          fontWeight="600"
          letterSpacing="0.07em"
        >
          BANK
        </text>
        <rect x="466" y="23" width="52" height="18" rx="9" fill="#0F1D38" stroke="#264378" />
        <text x="475" y="35" fill="#9FB0CC" fontSize="9.5" fontWeight="500">
          LEDGER
        </text>

        {/* Bank Row 1 */}
        <rect x="376" y="54" width="142" height="36" rx="6" fill="#0F1D38" stroke="#2E7A57" />
        <circle cx="390" cy="72" r="4" fill="#34D399" />
        <text x="403" y="76" fill="#F5F7FB" fontSize="11.5" fontWeight="500">
          Matched
        </text>

        {/* Bank Row 2 */}
        <rect x="376" y="102" width="142" height="36" rx="6" fill="#0F1D38" stroke="#2E7A57" />
        <circle cx="390" cy="120" r="4" fill="#34D399" />
        <text x="403" y="124" fill="#F5F7FB" fontSize="11.5" fontWeight="500">
          Matched
        </text>

        {/* Bank Row 3 */}
        <rect x="376" y="150" width="142" height="36" rx="6" fill="#0F1D38" stroke="#D97706" />
        <circle cx="390" cy="168" r="4" fill="#F59E0B" />
        <text x="403" y="172" fill="#F5F7FB" fontSize="11.5" fontWeight="500">
          Needs review
        </text>

        <text x="376" y="214" fill="#9FB0CC" fontSize="10">
          Evidence &amp; sign-off
        </text>
      </svg>

      <div
        aria-hidden="true"
        className="relative z-10 mt-2 flex items-center justify-center"
      >
        <div className="inline-flex items-center gap-2 rounded-full border border-auth-navy-700 bg-auth-navy-800/90 px-3.5 py-1 text-[11px] text-auth-navy-muted">
          <span className="h-1.5 w-1.5 rounded-full bg-auth-royal-ring" />
          <span>Exact reference · Amount &amp; date window · Fee-aware batching</span>
        </div>
      </div>
    </div>
  );
}

export function AuthLayout({ children }: AuthLayoutProps) {
  return (
    <div className="flex min-h-screen flex-col lg:grid lg:grid-cols-[54fr_46fr]">
      <aside
        aria-label="Reconly overview"
        className="auth-brand-panel relative overflow-hidden border-b border-auth-navy-700 lg:border-b-0 lg:border-r"
      >
        <div className="auth-brand-grid relative flex h-full flex-col justify-between gap-4 px-5 py-4 lg:gap-8 lg:p-10 xl:px-14 xl:py-11">
          {/* Top + Hero grouped cleanly to eliminate excessive empty space */}
          <div className="flex flex-col gap-6 lg:gap-10">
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
              <div className="max-w-[490px]">
                <h2 className="text-[30px] font-semibold leading-[1.18] tracking-[-0.02em] text-auth-navy-text">
                  Financial clarity. Without the complexity.
                </h2>
                <p className="mt-3 text-[14px] leading-6 text-auth-navy-muted">
                  Reconly imports gateway and bank files, matches them with explicit rules, and
                  helps analysts investigate exceptions. People make the final decisions.
                </p>
              </div>

              <ReconciliationFlowIllustration />
            </div>
          </div>

          <p className="hidden text-[12px] text-auth-navy-subtle lg:block">
            Don&apos;t just find financial discrepancies. Investigate them.
          </p>
        </div>
      </aside>

      <main className="flex flex-1 items-center justify-center bg-auth-bg px-4 py-8 sm:px-6 lg:px-10">
        <div className="auth-card-surface w-full max-w-[416px] rounded-[var(--radius-lg)] border border-auth-card-border bg-surface p-7 sm:p-8">
          {children}
        </div>
      </main>
    </div>
  );
}
