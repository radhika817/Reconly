# Reconly Design Direction (U1)

## 1. Core Principles
- **Numbers are the product:** Financial figures, differences, and counts lead every screen; chrome stays quiet.
- **One primary action per view:** Each screen and dialog presents one clear primary verb; secondary actions recede.
- **Clarity over decoration:** No gradients, glows, glassmorphism, or decorative blobs; depth comes from hairline borders and restrained surface steps.
- **Status never by color alone:** Every status combines a dot/icon/shape or explicit text label; active navigation pairs a left indicator bar with weight and surface contrast.
- **Clear "what now":** Every empty, error, and pending-approval state explains what happened and the next concrete step.

## 2. Palette (Light Theme + Navy Shell)
- **Neutrals (cool slate-navy ramp):**
  - Page: `#F6F8FB` (`--color-bg-page`)
  - Surface: `#FFFFFF` (`--color-surface`)
  - Subtle surface: `#EFF3F8` (`--color-surface-subtle`)
  - Hairline divider: `#E2E8F0` (`--color-border`)
  - Interactive control border (>= 3:1 on white): `#8F9FB3` (`--color-border-strong` / `--color-border-control`)
  - Text primary (>= 17:1 on white): `#0F172A` (`--color-text-primary`)
  - Text secondary (>= 7:1 on white): `#475569` (`--color-text-secondary`)
  - Text tertiary (>= 4.5:1 on all light surfaces): `#5B677A` (`--color-text-tertiary`)
- **Accent & Semantic (desaturated, >= 4.5:1 text contrast):**
  - Brand accent: `#3156A3` (`--color-accent`), hover `#274687`, tint `#EBF0FA`
  - Success: `#226849` on `#EAF4EF`
  - Warning: `#8F530F` on `#FDF4E7`
  - Danger: `#A63024` on `#FBECEA`
  - Info: `#2B4A8B` on `#EAEFF8`
- **Sidebar & Auth Navy (unified slate-navy family, ADR 0019):** `#0B1528`–`#101C35` with flat surfaces and hairline borders (no radial glows or gradient washes).

## 3. Typography (Self-Hosted Variable Fonts, OFL)
- **Families:** `@fontsource-variable/inter` (OFL-1.1) for UI and `@fontsource-variable/jetbrains-mono` (OFL-1.1) for IDs, hashes, currency codes, and keycaps.
- **Scale (`rem`-based, minimum `0.75rem` / 12px, body `0.875rem` / 14px):**
  - `--text-xs`: `0.75rem` / `1rem` (12px/16px) — captions, table headers, badges, meta
  - `--text-sm`: `0.8125rem` / `1.25rem` (13px/20px) — dense table cells, controls, nav links
  - `--text-base`: `0.875rem` / `1.375rem` (14px/22px) — body copy, descriptions
  - `--text-md`: `1rem` / `1.5rem` (16px/24px) — panel titles, key figures
  - `--text-lg`: `1.25rem` / `1.75rem` (20px/28px) — page titles
  - `--text-xl`: `1.5rem` / `1.875rem` (24px/30px) — KPI figures
- **Weights:** `400` (body/cells), `500` (labels/buttons/nav), `600` (headings/KPI figures only).

## 4. Spacing, Radii, Elevation & Iconography
- **Spacing:** Strict 4px grid (`0.25rem` to `2rem`).
- **Radii:** `4px` (`--radius-sm` badges/keycaps), `6px` (`--radius-md` inputs/buttons/selects), `8px` (`--radius-lg` panels/tables/dialogs).
- **Elevation:** Flat hairline borders (`1px solid var(--color-border)`) by default; one neutral overlay shadow (`--shadow-popover`) for menus/dialogs/toasts.
- **Iconography:** `lucide-react` exclusively, `16px` (`h-4 w-4`) or `14px` (`h-3.5 w-3.5` inside compact controls), uniform `strokeWidth={1.5}`.

## 5. Data Display, Motion, Copy & Signature Detail
- **Data display:** `tabular-nums` on all figures, right-aligned amounts, real minus sign (`−` or `-`) with text/danger color for negatives, mono truncated IDs with copy affordance, org-timezone timestamps with ISO tooltip, status as dot + text.
- **Motion:** `150ms cubic-bezier(0.22, 1, 0.36, 1)` on color/background/border/opacity/transform only; zero looping `animate-pulse` or decorative motion; `prefers-reduced-motion` zeroes durations.
- **Copy:** Sentence case, verb-first buttons, plain error messages ("what happened + what to do"), zero exclamation marks or marketing hype.
- **Signature brand detail:** The flat geometric `ReconlyMark` (`svg`, CSS-styled, zero inline `style` attributes) used in the shell and auth header.

## 6. Accessibility Baseline (WCAG 2.2 AA)
- Body text >= 7:1 where feasible; all text >= 4.5:1 (including on tinted surfaces); non-text borders/icons >= 3:1; visible focus ring on every interactive control; >= 24px desktop / >= 44px touch targets; 320px reflow without horizontal scroll; 200% zoom resilient; `forced-colors` safe.

