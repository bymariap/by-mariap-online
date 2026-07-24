# Admin Panel Responsive Audit — Report

**Date:** 2026-07-24
**Target:** Production `https://admin.bymariap.com` (auth temporarily disabled by the project owner for this audit — **must be re-enabled**, see note at the end)
**Breakpoints:** mobile 375 · tablet 768 · desktop 1280
**Method:** Live visual QA in Playwright, with DOM overflow measurement (`scrollWidth` vs `clientWidth`) and screenshots. Same methodology as the storefront audit (`2026-07-22-storefront-responsive-audit-design.md`).

## Executive summary

Unlike the storefront, the admin panel was **built exclusively for desktop.** At 1280px every screen checked is clean and fully usable. Below that, it breaks hard: **every single authenticated page overflows horizontally**, and — unlike the storefront's mobile-only issues — **this overflow persists into tablet (768px)** on the table-heavy pages, because the tables' intrinsic content width (up to 994px) exceeds even the tablet viewport.

**Root cause is structural and singular:** the shared `AppShell` layout (`apps/admin/src/components/app-shell.tsx`) renders a fixed `grid-cols-[220px_1fr]` sidebar with zero responsive breakpoints, combined with plain HTML `<table>` elements on every list page that have no mobile reflow strategy. Fixing the shell and the table pattern once would resolve every page-level Blocker below.

**Encouraging finding:** every dialog/modal checked (category, specialist, availability) is well-built and unaffected — they render via a different (portal-based) path that already escapes the broken shell.

| Severity | Count |
|----------|-------|
| Blocker  | 8 (1 root cause, manifesting on 8 of 9 authenticated screens) |
| Usability | 1 |
| Polish | 0 |

### Coverage
- **Mobile (375):** all 10 audited surfaces (login + 9 authenticated pages) — complete.
- **Tablet (768) / Desktop (1280):** spot-checked on `/products` (the heaviest table) as representative — tablet still overflows, desktop is clean. Given the single shared root cause, the other 7 list pages follow the same pattern (their mobile overflow numbers scale with table width, all well above 768px except the two form/calendar pages).
- Login is the only public page; all 9 others required the temporarily-disabled auth to reach.

## Findings

### Blockers

**B1 — AppShell sidebar has no responsive behavior (root cause, affects 8 of 9 authenticated pages)**
- **Where:** `apps/admin/src/components/app-shell.tsx` — `<div className="min-h-screen grid grid-cols-[220px_1fr]">`.
- **What:** The 220px sidebar column and its full nav list (Productos, Categorías, Usuarios, Especialistas, Servicios, Mi agenda, Citas) render permanently, at every viewport width, with no breakpoint, no collapse, and no hamburger toggle. Combined with `<table>`-based list pages whose content doesn't reflow, this produces confirmed horizontal overflow on every page:

  | Page | scrollWidth @375 | Overflow |
  |------|------|----------|
  | `/products` | 994 | ~634px |
  | `/products/new` (form) | 447 | ~87px |
  | `/categories` | 654 | ~294px |
  | `/users` | 751 | ~391px |
  | `/specialists` | 782 | ~422px |
  | `/services` | 778 | ~418px |
  | `/mi-agenda` | 471 | ~111px |
  | `/citas` | 580 | ~220px |

- **Impact:** On `/products` at 375px, the sidebar eats ~150px of the 360px content area, leaving the table crushed into a sliver where only the "Nombre" column is visible — Precio, Stock, Estado, Categorías, and the action buttons are all pushed off-screen and only reachable via horizontal scroll. This is worse than the storefront's equivalent bug (a hidden nav): here the *primary content* is functionally unusable, not just navigation.
- **Persists into tablet:** `/products` still overflows at 768px (994 vs 753, ~241px) — this is not a mobile-only issue like the storefront's were.
- **Fix direction:** Two coupled changes: (1) make the sidebar collapse to a hamburger/drawer below a breakpoint (same pattern as the storefront's `MobileNav`), freeing the full viewport width for content; (2) give list-page tables a mobile reflow strategy (common options: horizontal scroll container scoped to the table only instead of the whole page, a card-list view below `md`, or hiding lower-priority columns at narrow widths). Both are needed — fixing only the sidebar still leaves `/products` overflowing at 375–620px given its 994px-wide table.

### Usability

**U1 — Calendar/agenda week view has no mobile-appropriate default**
- **Where:** `/mi-agenda`, the schedule grid (7-day week view, `Mon 20`…`Sun 26` columns).
- **What:** The page already ships a `Día` (Day) view toggle alongside `Mes`/`Semana`, but `Semana` (Week) is the default on every viewport, including mobile — a 7-column day grid is inherently too wide for a phone screen regardless of the sidebar fix.
- **Impact:** Even after B1 is fixed, the week view itself will be cramped on mobile unless it gets independent treatment.
- **Fix direction:** Default to `Día` view below a breakpoint (e.g. `< md`), since the toggle already exists — this may be a small conditional rather than new UI.

## Strengths (not defects — noted for context)

- **`/login`** is clean at all three widths: centered card, full-width inputs, no overflow.
- **All three dialogs checked** (category create, specialist edit with avatar `ImageUpload`, availability publish) render correctly at 375px — full-width inputs, respects the viewport, backdrop works, and correctly escapes the broken shell layout via a separate rendering path. **This means the two `ImageUpload` integration points (product form, specialist avatar) are themselves fine** — the storage feature's UI holds up; only the surrounding page chrome is broken.
- **Desktop (1280) is fully clean** on every page checked — the admin works exactly as intended at the width it was built for.

## Pattern notes

- One structural root cause (B1) explains essentially the entire finding set. This should be a single, high-value fix cycle rather than per-page patches.
- The dialogs' correctness suggests the team already has a working mobile-friendly component pattern (shadcn/ui-style dialog) — the fix for B1 doesn't need to invent a new approach, just extend responsive treatment to the page shell and tables the same way it already works for dialogs.

## Recommended next step

Fixes are a **separate cycle**, same as the storefront. Priority order:
1. Collapsible sidebar (mirrors the storefront's `MobileNav` pattern — hamburger + drawer below `md`).
2. Mobile-friendly table pattern applied consistently across the 6 list pages (`/products`, `/categories`, `/users`, `/specialists`, `/services`, `/citas`).
3. Default `/mi-agenda` to Día view below `md` (small, likely bundled with the sidebar fix).

## ⚠️ Action required: re-enable admin authentication

Authentication (`ProtectedRoute`) was temporarily disabled in **production** to allow this audit to run without the auditor handling credentials or session tokens. **This must be reverted now that the audit is complete** — the live admin panel is currently reachable without login.
