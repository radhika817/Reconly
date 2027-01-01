# Unslop Skill Notes & Constraint Resolutions

- **Location:** `/home/radhika/.gemini/config/skills/unslop`
- **Author & License:** Created by Damir Sokolovsky (`@heydamir`), licensed under **CC-BY-4.0** (attribution retained).
- **Files Read:** `SKILL.md`, `references/signs.md`, `references/tokens.md`, `references/visuals.md`, `references/refs.md`, `references/effects.md`, `references/rtl.md`, `references/cjk.md`.

## Summary of Applicable Rules

1. **Direction first:** Define the product, character (2–3 concrete words, never generic filler like "clean/modern/sleek/minimal/premium"), world, 1–2 visual moments, and 1 signature detail before editing.
2. **Spacing (4px grid):** All padding, margins, gaps, and control heights use multiples of 4px. Sibling cards share uniform padding; navigation rows stay compact (`32–36px` tall, `2–4px` gaps) with section labels closer to their items than to the preceding section.
3. **Color:** Build from one tinted neutral ramp with three text roles (primary, secondary, muted). Use one accent sparingly for primary actions, active states, or key figures. Keep chrome quiet; remove hue gradients, colored glows, colored shadows, and radial washes on content. Borders are quiet hairlines. Semantic colors carry meaning only and must meet contrast requirements.
4. **Icons:** Use one line icon set (`lucide-react`), uniform stroke (`1.5`), and uniform sizing (`16px`/`18px`) colored by text role. Remove emoji and drop decorative icon boxes in stat cards.
5. **Copy:** Sentence case everywhere, plain statements without exclamation marks, no trailing periods on labels/buttons/short captions, concise placeholders (`Search` not `Search...`), no greeting headlines (`Welcome back`), and no unverified marketing claims.
6. **Typography:** Use self-hosted UI and mono families with `tabular-nums` on figures, weights `400–600` (hierarchy via size and color, not heavy bold), no uppercase tracked labels, no negative tracking on small text, and no italics for emphasis.
7. **Layout & Details:** Keep full-viewport app proportions (sidebar `240–280px`, fluid content). Consolidate competing charts into one primary visual plus a compact table/list. Nest radii cleanly (`inner = outer - padding >= 4`). Keep counts as quiet mono text rather than glowing pills.
8. **Visuals & Motion:** Remove decorative blobs, orbs, glowing grids, and looping/pulsing animations (`animate-pulse` on non-live elements, `transition-all`, `hover:scale`). Transition only color, background, border, opacity, and transform with a single ease-out curve and `prefers-reduced-motion` support.

## Conflicts with Project Constraints & Resolutions

| Unslop Rule | Project Constraint | Resolution |
| --- | --- | --- |
| Remove all gradients/glows/radial washes | **ADR 0019** allows a deep navy brand panel on `/sign-in` and `/select-organization` | Keep the navy brand panel identity using the same slate-navy palette family, but remove radial glows/blur washes and keep surfaces flat/hairline-bordered so entry and interior screens feel like one product. |
| "No greeting headlines (`Welcome back`)" | Existing E2E/unit tests (`screenshots.spec.ts`, `auth.test.tsx`) assert `getByRole('heading', { name: 'Welcome back' })` | Keep `"Welcome back"` on `SignInPage` during U1 so existing auth tests remain untouched; revisit only if auth copy tests are updated later. |
| "Hero / auth headline 56–72px" or custom illustration generation | **CSP (`style-src 'self'`, `script-src 'self'`, `img-src 'self' data:`)**, **Free-only**, and **no external CDNs/image APIs** | Use pure inline SVG with CSS classes only (zero inline `style` attributes, zero external images) and self-hosted `@fontsource-variable/*` fonts. |
| "Muted text near 4.5:1" | **WCAG 2.2 AA** requires >= 4.5:1 for all text (including on tinted backgrounds) and >= 7:1 for body text where feasible | Enforce >= 4.5:1 across every text/surface pair (including `--color-text-tertiary` on `--color-surface-subtle`) via automated `tokens.test.ts` contrast assertions. |

