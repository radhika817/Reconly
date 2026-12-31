# ADR 0019: Auth Pages Visual Exception (Navy Brand Panel)

- **Status:** Accepted
- **Date:** 2026-12-31

## Context

Reconly's product interior uses a light, flat, hairline-bordered design system (`tokens.css`). For the pre-workspace entry screens (`/sign-in` and `/select-organization`), we want an enterprise fintech split-screen presentation with a deep navy brand panel, subtle gradient, and a softly elevated form card, while keeping the authenticated workspace unchanged.

## Decision

1. Add dedicated `--color-auth-*` and `--shadow-auth-card` tokens to `apps/web/src/styles/tokens.css`, leaving all existing interior tokens untouched.
2. Restrict use of these tokens and gradients/shadows strictly to `AuthLayout`, `SignInPage`, and `SelectOrganizationPage`.
3. Maintain full `style-src 'self'` CSP compliance (no inline `style` attributes, no `<style>` tags in SVG) and `prefers-reduced-motion` support.
4. Keep all text contrast at or above WCAG AA (`4.5:1`), including text on navy surfaces and white text on the royal-blue submit button (`#1d4ed8`, `6.70:1`).

## Consequences

- Entry pages gain clear brand framing without altering the dense, flat operational workspace.
- Any future auth-surface colour adjustment stays isolated to `--color-auth-*` tokens.

