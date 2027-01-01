# Reconly UI Audit (Pre-U1 Baseline)

Evidence gathered from `docs/design/before/` (`1280x800` and `375x812` across 12 routes) and `apps/web/src/`.

## 1. Hierarchy
- **AppShell + Pages (`AppShell.tsx`, all workspace routes):** The topbar renders `<OrgName> > <Page>` and every page immediately renders `<h1><Page></h1>`, duplicating the current location above the fold. **Fix:** Keep breadcrumb context concise and use a sticky `PageHeader` pattern with a scroll-aware hairline border.
- **ExceptionWorkspacePage (`exception-workspace-1280.png`):** `AI suggestion` card includes an uppercase `QUESTION` sub-label inside a tinted box, competing with the primary `Expected versus observed` numbers. **Fix (U1/U3):** Sentence-case labels and calmer secondary chrome.

## 2. Density and Rhythm
- **SignInPage (`sign-in-1280.png`, `AuthLayout.tsx`):** Uses off-grid sizes (`min-h-[42px]`, `text-[10.5px]`, `text-[12.5px]`, `text-[13.5px]`, `text-[14.5px]`). **Fix:** Snap all spacing, radii, and control heights to the 4px grid (`h-8`/`h-10`, `0.75rem`/`0.875rem`).
- **ExceptionsPage & OverviewPage (`exceptions-list-1280.png`, `overview-1280.png`):** `Skeleton` loaders (`h-[68px]`, `h-[88px]`) do not match final card heights, causing layout shift on load. **Fix (U1/U2):** Match skeleton dimensions to real card/table rows and remove any shimmer.

## 3. Consistency
- **Dialog & Form Controls (`UploadImportDialog.tsx:207`, `NewRunDialog.tsx:191,214,232`):** Raw `<input>` elements bypass `Input.tsx`, causing inconsistent padding, border, and focus rings. **Fix (U1/U2):** Route through `Input` or shared control classes.
- **AppShell Mobile Drawer (`AppShell.tsx:383-398`):** Custom mobile `<div role="dialog">` lacks a keyboard focus trap and Escape handler, unlike `Dialog.tsx` (Radix). **Fix (U1):** Add focus trap, Escape-to-close, and focus restoration to the mobile drawer.

## 4. Typography
- **Root font sizing (`index.css`):** Sets `font-size: 14px` in `px` on `html, body` instead of `rem`, which can interfere with browser font-size preferences at 200% zoom. **Fix (U1):** Define `rem`-based type scale tokens (`--text-xs: 0.75rem` / 12px minimum up to `--text-2xl: 1.5rem` / 24px) with explicit line heights and `font-feature-settings` for tabular figures.
- **AssistantPanel (`AssistantPanel.tsx:321`):** Uses `text-[11px]` and uppercase `QUESTION` label, below the 12px minimum. **Fix (U1/U3):** Enforce 12px (`0.75rem`) minimum text size everywhere.

## 5. Colour and Contrast (Measured)
- **AuthLayout (`sign-in-1280.png`, `index.css:69-88`):** `.auth-illustration-glow` (`rgba(49, 86, 163, 0.34)`), `.auth-card-glow` (`rgba(96, 165, 250, 0.16)`), and `.auth-brand-grid` introduce radial color washes and decorative grid chrome that diverge from the flat, ledger-grade interior. **Fix (U1):** Remove radial glows/washes on `AuthLayout` and align `--color-auth-*` to the same slate-navy palette family with flat hairline borders.
- **Token contrast ratios (measured via `tokens.test.ts`):**
  - `--color-text-primary` (`#0f172a`) on `--color-surface` (`#ffffff`): **17.85:1** (exceeds 7:1).
  - `--color-text-secondary` (`#475569`) on `--color-surface` (`#ffffff`): **7.59:1** (exceeds 7:1).
  - `--color-text-tertiary` (`#5b677a`) on `--color-surface-subtle` (`#eff3f8`): **5.24:1** (>= 4.5:1).
  - `--color-warning` (`#8f530f`) on `--color-warning-bg` (`#fdf4e7`): **5.66:1** (>= 4.5:1).
  - `--color-border` (`#e2e8f0`) on `--color-surface` (`#ffffff`): **1.24:1** (acceptable for decorative dividers, below 3:1 for interactive input/button borders!). **Fix (U1):** Use `--color-border-strong` (or tune border tokens so interactive control borders / focus rings meet >= 3:1 non-text contrast against their backgrounds).

## 6. Number and Data Presentation
- **TransactionsPage (`transactions-1280.png`):** Shows currency symbol (`₹1,568.30`) plus `INR` code on every row even when the whole column is `INR`. **Fix (U2):** Show currency once in column header when uniform, or right-align cleanly when mixed.
- **ReconciliationRunDetailPage (`reconciliation-run-detail-1280.png`):** `Transactions`, `Groups`, `Matched`, `Exceptions` summary strip uses `toLocaleString('en-IN')` while `OverviewPage` renders raw integers (`631`, `552`). **Fix (U2):** Standardize integer formatting across all summary strips.

## 7. Status Communication
- **ImportsPage & ReconciliationPage:** `Status` badges rely on `Badge` (`dot` + label) properly, while `ExceptionWorkspacePage` (`exception-workspace-1280.png`) still shows three adjacent colored badges in the header (`Medium`, `Missing in bank`, `In investigation`). **Fix (U2):** Keep `Status` as `Badge`, severity as `StatusDot` + text, outcome as plain text.

## 8. Forms
- **Input / Select / Textarea (`Input.tsx`, `Select.tsx`, `Textarea.tsx`):** `border-border` (`#e2e8f0`) has < 3:1 non-text contrast on white; `Checkbox.tsx` needs verification for 44px touch target and >= 3:1 border contrast. **Fix (U1):** Upgrade interactive control borders to >= 3:1 non-text contrast (`#94a3b8` / `--color-border-control`) and ensure >= 44px touch targets on coarse pointers.

## 9. Empty, Loading, and Error States
- **EmptyState (`EmptyState.tsx`):** Generic centered box without consistent "what now" guidance or optional flat SVG motif. **Fix (U1):** Refine `EmptyState` copy structure (what happened + what to do next + single primary/secondary action).
- **Skeleton (`Skeleton.tsx`):** Uses `animate-pulse` (looping animation prohibited by Unslop). **Fix (U1):** Make `Skeleton` shimmer-free (`bg-surface-subtle` static block with subtle border/step).

## 10. Navigation and Wayfinding
- **AppShell (`AppShell.tsx:420-430`):** Topbar has a `Search transactions ⌘K` button opening a minimal jump dialog; per U1 specification, remove the non-functional/stub search button from the top bar until a real command palette arrives in U3.
- **AppShell Active State (`AppShell.tsx:167-179`):** Sidebar active item uses `bg-sidebar-active` color alone (`#3156a3`). **Fix (U1):** Add a visible non-color active indicator (left accent bar + `font-medium` + `aria-current="page"`).

## 11. Motion
- **AuthLayout (`index.css:44-67`) & Skeleton (`Skeleton.tsx`):** `authFlowPulse`, `authDashFlow`, and `animate-pulse` run infinite loops on non-live decorative elements. **Fix (U1):** Remove infinite decorative loops; restrict transitions to `120–200ms` `cubic-bezier(0.22, 1, 0.36, 1)` on color/background/border/opacity/transform only, disabled under `prefers-reduced-motion`.

## 12. Responsiveness
- **320px / 375px (`sign-in-375.png`, `overview-375.png`):** Verified 375px has no overflow in `dashboard-375.png`, but `320px` reflow and `200%` zoom have not yet been automated in E2E. **Fix (U1):** Add `tests/e2e/a11y-sweep.spec.ts` verifying zero horizontal scroll at `320px`, `375px`, and `768px`.

## 13. Accessibility
- **Forced colors & focus rings (`index.css`):** Interactive controls need guaranteed visible focus rings (`outline` or `box-shadow`) on every background and `forced-colors: active` compatibility. **Fix (U1):** Enforce `focus-visible` ring tokens (`--color-focus-ring`) across all interactive primitives and verify first-tab-stop focus visibility in `a11y-sweep.spec.ts`.

