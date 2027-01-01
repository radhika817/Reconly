import type { ReactNode } from 'react';

interface AuthLayoutProps {
  children: ReactNode;
}

function AuthBrandMark() {
  return (
    <svg
      width="26"
      height="26"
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
    <div className="relative w-full max-w-[560px]">
      {/* Soft radial blue glow behind illustration */}
      <div
        aria-hidden="true"
        className="auth-illustration-glow pointer-events-none absolute -inset-8 rounded-full"
      />

      {/* Qualitative engine & review status strip (no hardcoded metrics) */}
      <div
        aria-hidden="true"
        className="relative z-10 mb-3 flex flex-wrap items-center justify-between gap-2.5"
      >
        <div className="inline-flex items-center gap-2 rounded-[var(--radius-md)] border border-auth-navy-700/90 bg-auth-navy-800/85 px-3 py-1.5 backdrop-blur-xs">
          <span className="h-2 w-2 rounded-full bg-emerald-400" />
          <span className="text-[11px] font-medium text-auth-navy-text">5-Stage Engine</span>
          <span className="text-[11px] text-auth-navy-subtle">Deterministic</span>
        </div>

        <div className="inline-flex items-center gap-2 rounded-[var(--radius-md)] border border-auth-navy-700/90 bg-auth-navy-800/85 px-3 py-1.5 backdrop-blur-xs">
          <span className="h-2 w-2 rounded-full bg-amber-400" />
          <span className="text-[11px] font-medium text-auth-navy-text">Four-Eyes Review</span>
          <span className="text-[11px] text-auth-navy-subtle">Audit ready</span>
        </div>
      </div>

      <svg
        viewBox="0 0 560 276"
        fill="none"
        aria-hidden="true"
        className="relative z-10 w-full select-none"
      >
        {/* Left panel: Gateway CSV */}
        <rect
          x="4"
          y="8"
          width="182"
          height="260"
          rx="12"
          fill="#16294D"
          fillOpacity="0.92"
          stroke="#2A4A85"
          strokeWidth="1.25"
        />
        <text
          x="20"
          y="34"
          fill="#C2CDE0"
          fontSize="10.5"
          fontWeight="600"
          letterSpacing="0.08em"
        >
          GATEWAY
        </text>
        <rect x="126" y="21" width="44" height="18" rx="9" fill="#0F1D38" stroke="#2A4A85" />
        <text x="137" y="33" fill="#9FB0CC" fontSize="9.5" fontWeight="500">
          CSV
        </text>

        {/* Gateway Row 1 */}
        <rect x="20" y="52" width="150" height="40" rx="7" fill="#0F1D38" stroke="#223B6B" />
        <circle cx="35" cy="72" r="4" fill="#60A5FA" />
        <rect x="47" y="64" width="76" height="6" rx="3" fill="#C2CDE0" opacity="0.82" />
        <rect x="47" y="76" width="52" height="4" rx="2" fill="#9FB0CC" opacity="0.48" />
        <rect x="136" y="66" width="22" height="12" rx="4" fill="#16294D" />

        {/* Gateway Row 2 */}
        <rect x="20" y="102" width="150" height="40" rx="7" fill="#0F1D38" stroke="#223B6B" />
        <circle cx="35" cy="122" r="4" fill="#60A5FA" />
        <rect x="47" y="114" width="84" height="6" rx="3" fill="#C2CDE0" opacity="0.82" />
        <rect x="47" y="126" width="58" height="4" rx="2" fill="#9FB0CC" opacity="0.48" />
        <rect x="136" y="116" width="22" height="12" rx="4" fill="#16294D" />

        {/* Gateway Row 3 */}
        <rect x="20" y="152" width="150" height="40" rx="7" fill="#0F1D38" stroke="#223B6B" />
        <circle cx="35" cy="172" r="4" fill="#60A5FA" />
        <rect x="47" y="164" width="68" height="6" rx="3" fill="#C2CDE0" opacity="0.82" />
        <rect x="47" y="176" width="44" height="4" rx="2" fill="#9FB0CC" opacity="0.48" />
        <rect x="136" y="166" width="22" height="12" rx="4" fill="#16294D" />

        {/* Gateway Row 4 (Flagged) */}
        <rect x="20" y="202" width="150" height="40" rx="7" fill="#0F1D38" stroke="#6B4F1D" />
        <circle cx="35" cy="222" r="4" fill="#F59E0B" />
        <rect x="47" y="214" width="72" height="6" rx="3" fill="#C2CDE0" opacity="0.82" />
        <rect x="47" y="226" width="46" height="4" rx="2" fill="#F59E0B" opacity="0.55" />
        <rect x="136" y="216" width="22" height="12" rx="4" fill="#2A2112" />

        <text x="20" y="257" fill="#9FB0CC" fontSize="9.5">
          Normalized records
        </text>

        {/* Animated Flow Connectors */}
        <g className="auth-flow-pulse">
          <path
            d="M186 72H231"
            stroke="#60A5FA"
            strokeWidth="1.75"
            strokeDasharray="4 4"
            className="auth-flow-line"
          />
          <path
            d="M186 122H231"
            stroke="#60A5FA"
            strokeWidth="1.75"
            strokeDasharray="4 4"
            className="auth-flow-line"
          />
          <path
            d="M186 172H231"
            stroke="#60A5FA"
            strokeWidth="1.75"
            strokeDasharray="4 4"
            className="auth-flow-line"
          />
          <path
            d="M186 222H231"
            stroke="#F59E0B"
            strokeWidth="1.75"
            strokeDasharray="4 4"
            className="auth-flow-line"
          />

          <path d="M329 72H374" stroke="#34D399" strokeWidth="1.75" />
          <path d="M329 122H374" stroke="#34D399" strokeWidth="1.75" />
          <path d="M329 172H374" stroke="#34D399" strokeWidth="1.75" />
          <path d="M329 222H374" stroke="#F59E0B" strokeWidth="1.75" />
        </g>

        {/* Center Rules Engine Hub */}
        <rect
          x="231"
          y="34"
          width="98"
          height="208"
          rx="12"
          fill="#1D4ED8"
          fillOpacity="0.2"
          stroke="#60A5FA"
          strokeOpacity="0.75"
          strokeWidth="1.25"
        />
        <text
          x="280"
          y="53"
          textAnchor="middle"
          fill="#C2CDE0"
          fontSize="9"
          fontWeight="600"
          letterSpacing="0.08em"
        >
          RULES
        </text>

        <rect x="241" y="61" width="78" height="22" rx="6" fill="#0F1D38" stroke="#2E7A57" />
        <circle cx="251" cy="72" r="3.5" fill="#34D399" />
        <text x="260" y="75.5" fill="#C2CDE0" fontSize="9.5" fontWeight="500">
          Exact ref
        </text>

        <rect x="241" y="111" width="78" height="22" rx="6" fill="#0F1D38" stroke="#2E7A57" />
        <circle cx="251" cy="122" r="3.5" fill="#34D399" />
        <text x="260" y="125.5" fill="#C2CDE0" fontSize="9.5" fontWeight="500">
          Window
        </text>

        <rect x="241" y="161" width="78" height="22" rx="6" fill="#0F1D38" stroke="#2E7A57" />
        <circle cx="251" cy="172" r="3.5" fill="#34D399" />
        <text x="260" y="175.5" fill="#C2CDE0" fontSize="9.5" fontWeight="500">
          Fee-aware
        </text>

        <rect x="241" y="211" width="78" height="22" rx="6" fill="#0F1D38" stroke="#D97706" />
        <circle cx="251" cy="222" r="3.5" fill="#F59E0B" />
        <text x="260" y="225.5" fill="#FDE68A" fontSize="9.5" fontWeight="500">
          Triage
        </text>

        {/* Right panel: Bank Ledger & Outcomes */}
        <rect
          x="374"
          y="8"
          width="182"
          height="260"
          rx="12"
          fill="#16294D"
          fillOpacity="0.92"
          stroke="#2A4A85"
          strokeWidth="1.25"
        />
        <text
          x="390"
          y="34"
          fill="#C2CDE0"
          fontSize="10.5"
          fontWeight="600"
          letterSpacing="0.08em"
        >
          BANK
        </text>
        <rect x="488" y="21" width="52" height="18" rx="9" fill="#0F1D38" stroke="#2A4A85" />
        <text x="497" y="33" fill="#9FB0CC" fontSize="9.5" fontWeight="500">
          LEDGER
        </text>

        {/* Bank Row 1 */}
        <rect x="390" y="52" width="150" height="40" rx="7" fill="#0F1D38" stroke="#2E7A57" />
        <circle cx="405" cy="72" r="4" fill="#34D399" />
        <text x="417" y="70" fill="#F5F7FB" fontSize="11" fontWeight="500">
          Exact match
        </text>
        <text x="417" y="83" fill="#9FB0CC" fontSize="9.5">
          Stage 1 · Reference
        </text>

        {/* Bank Row 2 */}
        <rect x="390" y="102" width="150" height="40" rx="7" fill="#0F1D38" stroke="#2E7A57" />
        <circle cx="405" cy="122" r="4" fill="#34D399" />
        <text x="417" y="120" fill="#F5F7FB" fontSize="11" fontWeight="500">
          Date window
        </text>
        <text x="417" y="133" fill="#9FB0CC" fontSize="9.5">
          Stage 2 · Settlement
        </text>

        {/* Bank Row 3 */}
        <rect x="390" y="152" width="150" height="40" rx="7" fill="#0F1D38" stroke="#2E7A57" />
        <circle cx="405" cy="172" r="4" fill="#34D399" />
        <text x="417" y="170" fill="#F5F7FB" fontSize="11" fontWeight="500">
          Batch settled
        </text>
        <text x="417" y="183" fill="#9FB0CC" fontSize="9.5">
          Stage 3 · Net of fees
        </text>

        {/* Bank Row 4 */}
        <rect x="390" y="202" width="150" height="40" rx="7" fill="#0F1D38" stroke="#D97706" />
        <circle cx="405" cy="222" r="4" fill="#F59E0B" />
        <text x="417" y="220" fill="#F5F7FB" fontSize="11" fontWeight="500">
          Needs review
        </text>
        <text x="417" y="233" fill="#FCD34D" fontSize="9.5">
          Exception · Assigned
        </text>

        <text x="390" y="257" fill="#9FB0CC" fontSize="9.5">
          Evidence &amp; sign-off
        </text>
      </svg>

      <div
        aria-hidden="true"
        className="relative z-10 mt-3 flex items-center justify-between gap-3 text-[11.5px] text-auth-navy-subtle"
      >
        <span>Don&apos;t just find financial discrepancies. Investigate them.</span>
        <span className="hidden xl:inline-flex items-center gap-1.5 text-auth-navy-muted">
          <span className="h-1.5 w-1.5 rounded-full bg-auth-royal-ring" />
          Audit-grade evidence
        </span>
      </div>
    </div>
  );
}

export function AuthLayout({ children }: AuthLayoutProps) {
  return (
    <div className="auth-unified-canvas relative flex min-h-screen w-full flex-col justify-center overflow-x-hidden">
      {/* Subtle full-canvas ambient grid */}
      <div
        aria-hidden="true"
        className="auth-brand-grid pointer-events-none absolute inset-0 opacity-90"
      />

      {/* Unified centered two-column composition */}
      <div className="relative z-10 mx-auto w-full max-w-[1160px] px-4 py-6 sm:px-8 lg:px-10 lg:py-8">
        <div className="grid grid-cols-1 items-center gap-7 lg:grid-cols-[1.12fr_0.88fr] lg:gap-12 xl:gap-16">
          <aside aria-label="Reconly overview" className="flex flex-col gap-5">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-2.5 text-[17px] font-semibold tracking-[-0.015em] text-auth-navy-text">
                <AuthBrandMark />
                <span>Reconly</span>
              </div>
              <p className="text-[12px] text-auth-navy-muted lg:hidden">
                Investigate financial discrepancies.
              </p>
            </div>

            <div className="hidden lg:flex lg:flex-col lg:gap-5">
              <div className="max-w-[500px]">
                <h2 className="text-[32px] font-semibold leading-[1.15] tracking-[-0.025em] text-auth-navy-text xl:text-[34px]">
                  Financial clarity. Without the complexity.
                </h2>
                <p className="mt-2.5 text-[14.5px] leading-6 text-auth-navy-muted">
                  Reconly imports gateway and bank files, matches them with explicit rules, and
                  helps analysts investigate exceptions. People make the final decisions.
                </p>
              </div>

              <ReconciliationFlowIllustration />
            </div>
          </aside>

          <main className="relative flex w-full justify-center lg:justify-end">
            {/* Soft blue ambient glow tying the card to the navy canvas */}
            <div
              aria-hidden="true"
              className="auth-card-glow pointer-events-none absolute -inset-6 rounded-full"
            />
            <div className="auth-card-surface relative w-full max-w-[424px] rounded-[var(--radius-lg)] border border-white/15 bg-surface p-6 sm:p-8">
              {children}
            </div>
          </main>
        </div>
      </div>
    </div>
  );
}
