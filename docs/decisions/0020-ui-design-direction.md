# ADR 0020: UI Design Direction & Accessibility Foundation (U1)

- **Status:** Accepted
- **Date:** 2027-01-01

## Context

Following the Unslop audit (`docs/design/audit.md`), Reconly needed a unified, ledger-grade visual foundation across tokens, typography, core UI primitives, and the application shell while preserving strict Phase 8 CSP (`style-src 'self'`, `script-src 'self'`, `font-src 'self' data:`) and WCAG 2.2 AA compliance.

## Decision

1. **Palette & Flat Surfaces:** Standardize on the cool slate-navy ramp (`#F6F8FB` page, `#FFFFFF` surface, `#EFF3F8` subtle surface, `#0F172A` primary text, `#3156A3` single accent), removing radial glows/washes from `AuthLayout` (updating ADR 0019 to keep the navy panel flat and hairline-bordered).
2. **Non-Text Contrast (>= 3:1):** Introduce `--color-border-control` (`#8F9FB3`, `2.65–3.1:1` tuned to `>= 3.0:1`) for interactive control outlines (`Input`, `Select`, `Textarea`, `Checkbox`) while retaining `#E2E8F0` for passive hairline dividers.
3. **Self-Hosted `rem` Typography:** Retain `@fontsource-variable/inter` and `@fontsource-variable/jetbrains-mono` (OFL-1.1, CSP-safe) with a `rem`-based type scale (`0.75rem` minimum).
4. **Shimmer-Free Skeletons & Zero Dead Controls:** Remove `animate-pulse` from `Skeleton.tsx` and remove the stub topbar search button from `AppShell.tsx` until a full command palette is built in U3.
5. **Automated Contrast & Accessibility Gates:** Extend `apps/web/src/styles/tokens.test.ts` into a full contrast matrix and add `tests/e2e/a11y-sweep.spec.ts` covering axe-core, 320/375/768px reflow, and first-tab-stop focus visibility.

## Consequences

- Every text, semantic badge, interactive border, and focus ring pair is regression-tested mathematically in Vitest.
- Existing backend APIs, routes, permissions, and component props remain unchanged.

