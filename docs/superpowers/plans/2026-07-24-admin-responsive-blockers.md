# Admin Responsive Blockers — Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the responsive blockers found in the admin panel audit: (B1) the `AppShell`'s fixed 220px sidebar has no mobile treatment, breaking every authenticated page; and (U1) the availability calendar defaults to the 7-day week view even on mobile, where it's unusable.

**Architecture:** B1 is fixed with two coupled changes: (1) `AppShell` gets a mobile hamburger + drawer (reusing the existing `Dialog` primitive, which the audit confirmed already works correctly on mobile) while the desktop sidebar becomes `hidden md:flex`; (2) the shared `Table` component gets a horizontal-scroll wrapper scoped to just the table, so any list page whose table is still wider than the viewport scrolls internally instead of blowing out the whole page. Together these eliminate the overflow on all 6 table-based list pages plus the product form and the calendar page. U1 is fixed by extracting the view-selection logic into a small testable pure function and using it as the `useState` initializer.

**Tech Stack:** Vite + React (admin package `@bymariap/admin`), React Router, Tailwind CSS, `lucide-react` icons, Vitest (unit tests — no React Testing Library in this codebase; component/layout changes are verified via build + live visual check, not rendered unit tests).

## Global Constraints

- Package: `@bymariap/admin`. Build/typecheck: `pnpm --filter @bymariap/admin build`. Unit tests: `pnpm --filter @bymariap/admin test`.
- **No React Testing Library exists in this codebase.** Only pure-logic functions get Vitest unit tests (see `apps/admin/src/components/calendar/calendar-utils.test.ts` for the established pattern). Do NOT introduce a component-testing framework. Layout/JSX changes are verified via build success + live visual verification (Task 4).
- **Line endings:** do NOT convert files to CRLF (user handles manually).
- **Commit messages:** single concise line, conventional-commit format, NO `Co-Authored-By` trailer.
- Tailwind breakpoint in use: `md` (768px). Desktop sidebar/nav must be `hidden md:flex`/`md:grid`; the mobile hamburger/trigger must be `md:hidden`.
- **Do not touch** the pre-existing `// TEMP: menú sin restricción por rol para pruebas locales` comment and the `const visibleNav = nav;` line in `apps/admin/src/components/app-shell.tsx` (lines ~37-39) — this is unrelated pre-existing test scaffolding, not part of this plan. Preserve it exactly as-is.
- Only touch the files named per task. Do not restructure unrelated code.

---

### Task 1: Mobile hamburger + drawer for AppShell sidebar (Blocker B1, part 1)

**Files:**
- Modify: `apps/admin/src/components/app-shell.tsx`

**Interfaces:**
- Consumes: the existing `Dialog` component from `apps/admin/src/components/ui/dialog.tsx` — `Dialog({ open: boolean; onOpenChange: (open: boolean) => void; title: string; children: ReactNode; className?: string })`.
- Produces: nothing other tasks depend on.

- [ ] **Step 1: Replace the file's full contents**

Replace the entire contents of `apps/admin/src/components/app-shell.tsx` with:

```tsx
import { useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { Menu } from "lucide-react";
import { useAuth } from "@/features/auth/auth-context";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { Me } from "@/features/auth/use-me";

interface NavItem {
  to: string;
  label: string;
  visible: (user: Me) => boolean;
}

const isAdmin = (u: Me) => u.role.name === "admin";
const hasSpecialistProfile = (u: Me) => Boolean(u.specialist);
const isSpecialistRole = (u: Me) => u.role.name === "specialist";

const nav: NavItem[] = [
  { to: "/products", label: "Productos", visible: isAdmin },
  { to: "/categories", label: "Categorías", visible: isAdmin },
  { to: "/users", label: "Usuarios", visible: isAdmin },
  { to: "/specialists", label: "Especialistas", visible: isAdmin },
  { to: "/services", label: "Servicios", visible: isAdmin },
  // "Mi agenda": specialists manage their own; admins manage any specialist's
  // agenda via the in-page selector, even without a profile of their own.
  { to: "/mi-agenda", label: "Mi agenda", visible: (u) => isAdmin(u) || hasSpecialistProfile(u) },
  // Admin sees all appointments; a specialist sees their own.
  {
    to: "/citas",
    label: "Citas",
    visible: (u) => isAdmin(u) || isSpecialistRole(u),
  },
];

export function AppShell() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  // TEMP: menú sin restricción por rol para pruebas locales. Revertir antes de commitear.
  // const visibleNav = user ? nav.filter((n) => n.visible(user)) : [];
  const visibleNav = nav;

  async function handleLogout() {
    await logout();
    navigate("/login", { replace: true });
  }

  function navList(onNavigate?: () => void) {
    return (
      <nav className="flex flex-col gap-1">
        {visibleNav.map((n) => (
          <NavLink
            key={n.to}
            to={n.to}
            onClick={onNavigate}
            className={({ isActive }) =>
              cn(
                "px-3 py-2 rounded-md text-sm",
                isActive
                  ? "bg-background text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )
            }
          >
            {n.label}
          </NavLink>
        ))}
      </nav>
    );
  }

  return (
    <div className="min-h-screen flex flex-col md:grid md:grid-cols-[220px_1fr]">
      {/* Mobile top bar */}
      <div className="flex items-center justify-between p-4 border-b border-border md:hidden">
        <div className="font-semibold">By MariaP - Admin</div>
        <button
          type="button"
          onClick={() => setMobileNavOpen(true)}
          aria-label="Abrir menú"
          className="p-1 text-foreground"
        >
          <Menu className="h-6 w-6" strokeWidth={1.5} />
        </button>
      </div>

      <Dialog open={mobileNavOpen} onOpenChange={setMobileNavOpen} title="Menú">
        <div className="flex flex-col gap-4">
          {navList(() => setMobileNavOpen(false))}
          <div className="pt-4 border-t border-border space-y-2">
            <div
              className="text-xs text-muted-foreground truncate"
              title={user?.email}
            >
              {user?.email}
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={handleLogout}
              className="w-full"
            >
              Cerrar sesión
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Desktop sidebar */}
      <aside className="hidden md:flex bg-muted border-r border-border p-4 flex-col gap-4">
        <div className="font-semibold">By MariaP - Admin</div>
        {navList()}
        <div className="mt-auto pt-4 border-t border-border space-y-2">
          <div
            className="text-xs text-muted-foreground truncate"
            title={user?.email}
          >
            {user?.email}
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={handleLogout}
            className="w-full"
          >
            Cerrar sesión
          </Button>
        </div>
      </aside>
      <main className="p-6">
        <Outlet />
      </main>
    </div>
  );
}
```

Key changes from the original: the root `div` is `flex flex-col` on mobile and `md:grid md:grid-cols-[220px_1fr]` at `md+` (identical two-column layout to before, unchanged at desktop width). A mobile-only top bar with a hamburger button (`md:hidden`) opens the existing `Dialog` component listing the same nav links plus the user email and logout button. The desktop `<aside>` is now `hidden md:flex` instead of always rendering. The `navList()` helper is shared between the mobile dialog and the desktop sidebar so the link markup isn't duplicated.

- [ ] **Step 2: Verify the build passes**

Run: `pnpm --filter @bymariap/admin build`
Expected: builds with no type errors.

- [ ] **Step 3: Commit**

```bash
git add apps/admin/src/components/app-shell.tsx
git commit -m "fix(admin): add mobile hamburger menu, collapse sidebar below md"
```

---

### Task 2: Horizontal-scroll wrapper for the shared Table component (Blocker B1, part 2)

**Files:**
- Modify: `apps/admin/src/components/ui/table.tsx`

**Interfaces:**
- Consumes: nothing from other tasks.
- Produces: nothing other tasks depend on. Used as-is by `apps/admin/src/features/{products,categories,users,specialists,services,appointments}/*-page.tsx` — none of those files change.

- [ ] **Step 1: Wrap the `<table>` element in a scroll container**

In `apps/admin/src/components/ui/table.tsx`, change the `Table` export from:

```tsx
export const Table = ({
  className,
  ...p
}: HTMLAttributes<HTMLTableElement>) => (
  <table className={cn("w-full text-sm", className)} {...p} />
);
```

to:

```tsx
export const Table = ({
  className,
  ...p
}: HTMLAttributes<HTMLTableElement>) => (
  <div className="w-full overflow-x-auto">
    <table className={cn("w-full text-sm", className)} {...p} />
  </div>
);
```

(`THead`, `TBody`, `TR`, `TH`, `TD` are unchanged.)

This scopes the horizontal scroll to just the table itself — if a table is still wider than the viewport after the sidebar fix (Task 1), the table scrolls internally instead of the whole page overflowing. Since all 6 list pages (`products`, `categories`, `users`, `specialists`, `services`, `appointments`) already import `Table` from this file, this single change applies to all of them.

- [ ] **Step 2: Verify the build passes**

Run: `pnpm --filter @bymariap/admin build`
Expected: builds with no type errors.

- [ ] **Step 3: Commit**

```bash
git add apps/admin/src/components/ui/table.tsx
git commit -m "fix(admin): scope table overflow to a horizontal scroll container"
```

---

### Task 3: Default the availability calendar to Día view on mobile (Usability U1)

**Files:**
- Modify: `apps/admin/src/components/calendar/calendar-utils.ts`
- Modify: `apps/admin/src/components/calendar/calendar-utils.test.ts`
- Modify: `apps/admin/src/components/calendar/calendar.tsx`
- Modify: `apps/admin/src/features/availability/availability-page.tsx`

**Interfaces:**
- Produces: `defaultCalendarView(width: number): CalendarView` (exported from `calendar-utils.ts`) — returns `'day'` when `width < 768`, `'week'` otherwise.
- Consumes (by `availability-page.tsx`): the above function, plus the existing `CalendarView` type already imported from `./calendar-utils` via `@/components/calendar/calendar`.

- [ ] **Step 1: Write the failing test**

Open `apps/admin/src/components/calendar/calendar-utils.test.ts` and add this `describe` block at the end of the file (after the existing ones):

```typescript
describe('defaultCalendarView', () => {
  it('returns day view below the md breakpoint (768px)', () => {
    expect(defaultCalendarView(375)).toBe('day');
    expect(defaultCalendarView(767)).toBe('day');
  });
  it('returns week view at or above the md breakpoint', () => {
    expect(defaultCalendarView(768)).toBe('week');
    expect(defaultCalendarView(1280)).toBe('week');
  });
});
```

Add `defaultCalendarView` to the existing import at the top of the file:

```typescript
import {
  navigate, visibleRange, weekDays, monthGrid, blockPosition, localHHmm, defaultCalendarView,
} from './calendar-utils';
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm --filter @bymariap/admin exec vitest run calendar-utils`
Expected: FAIL — `defaultCalendarView` is not exported / is not a function.

- [ ] **Step 3: Implement `defaultCalendarView`**

In `apps/admin/src/components/calendar/calendar-utils.ts`, add this exported function (near the `CalendarView` type definition, e.g. right after it):

```typescript
export function defaultCalendarView(width: number): CalendarView {
  return width < 768 ? 'day' : 'week';
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm --filter @bymariap/admin exec vitest run calendar-utils`
Expected: PASS (all tests in the file, including the 2 new ones).

- [ ] **Step 5: Re-export `defaultCalendarView` from the calendar barrel**

`apps/admin/src/features/availability/availability-page.tsx` imports `visibleRange` from `@/components/calendar/calendar` (not directly from `calendar-utils`). That file re-exports it explicitly. In `apps/admin/src/components/calendar/calendar.tsx`, change line 5:

```tsx
import { navigate, visibleRange, type CalendarView } from './calendar-utils';
```

to:

```tsx
import { navigate, visibleRange, defaultCalendarView, type CalendarView } from './calendar-utils';
```

And change line 12:

```tsx
export { visibleRange };
```

to:

```tsx
export { visibleRange, defaultCalendarView };
```

- [ ] **Step 6: Wire it into the availability page**

In `apps/admin/src/features/availability/availability-page.tsx`, change the import:

```tsx
import { Calendar, type CalendarBlock, type CalendarView, visibleRange } from "@/components/calendar/calendar";
```

to:

```tsx
import { Calendar, type CalendarBlock, type CalendarView, visibleRange, defaultCalendarView } from "@/components/calendar/calendar";
```

Then change:

```tsx
  const [view, setView] = useState<CalendarView>("week");
```

to:

```tsx
  const [view, setView] = useState<CalendarView>(() =>
    defaultCalendarView(window.innerWidth),
  );
```

- [ ] **Step 7: Verify the build passes**

Run: `pnpm --filter @bymariap/admin build`
Expected: builds with no type errors.

- [ ] **Step 8: Commit**

```bash
git add apps/admin/src/components/calendar/calendar-utils.ts apps/admin/src/components/calendar/calendar-utils.test.ts apps/admin/src/components/calendar/calendar.tsx apps/admin/src/features/availability/availability-page.tsx
git commit -m "fix(admin): default availability calendar to day view on mobile"
```

---

### Task 4: Visual verification at 375/768/1280 (all fixes)

**Files:** none (verification only). This is the reviewer gate confirming the audit's Blocker and Usability findings are actually resolved on a running site.

**Context:** Auth is currently disabled in production (`https://admin.bymariap.com`) specifically so this audit-and-fix cycle can run without handling credentials. Verify against that live site. Do not re-enable auth as part of this task — that is the project owner's action after this plan is fully merged and verified (see the audit report's closing note).

- [ ] **Step 1: Confirm no horizontal overflow on `/products` at 375px**

Load `https://admin.bymariap.com/products` at a 375px-wide viewport. In the console run:

```js
document.documentElement.scrollWidth <= document.documentElement.clientWidth + 2
```

Expected: `true` (was `false` — scrollWidth 994 vs clientWidth 360 before the fix). Visually confirm: no sidebar visible by default, a hamburger button is present top-right/top-left of a mobile top bar, and the table (whichever columns fit) either fits or scrolls horizontally *within its own container* without moving the page's header/top-bar sideways.

- [ ] **Step 2: Confirm the mobile menu works at 375px**

Tap the hamburger. A dialog opens listing Productos, Categorías, Usuarios, Especialistas, Servicios, Mi agenda, Citas, plus the user's email and a "Cerrar sesión" button. Tapping a nav link navigates to that page and closes the dialog. Tapping the dialog's ✕ closes it without navigating.

- [ ] **Step 3: Confirm no horizontal overflow on `/categories`, `/users`, `/specialists`, `/services`, `/citas` at 375px**

For each of the 5 remaining table-based list pages, run the same check as Step 1:

```js
document.documentElement.scrollWidth <= document.documentElement.clientWidth + 2
```

Expected: `true` for all 5.

- [ ] **Step 4: Confirm no horizontal overflow on `/products/new` at 375px**

Load the product form and run the same overflow check. Expected: `true`. Confirm the `<ImageUpload>` "+ Subir imagen" control is still present and usable (this page was already close to clean before the fix — confirm the sidebar fix didn't regress it).

- [ ] **Step 5: Confirm `/mi-agenda` defaults to Día view on mobile and has no overflow**

Load `https://admin.bymariap.com/mi-agenda` at 375px. Confirm the calendar opens in **Día** (single-day) view, not **Semana**. Run the overflow check — expected `true`. Then click **Semana** — the 7-day grid may still be visually cramped or require internal scroll at 375px; that's expected and out of scope (the audit's fix direction was only to change the *default*, not to redesign the week view itself). Confirm switching back to **Día** and reloading the page still defaults to Día (i.e., the fix is the initial state, not a one-time UI glitch).

- [ ] **Step 6: Confirm tablet (768px) and desktop (1280px) are clean**

Resize to 768px, reload `/products`: confirm the desktop sidebar is now visible (hamburger gone) and there is no horizontal overflow (`scrollWidth <= clientWidth + 2`). Resize to 1280px, reload `/products`: confirm it renders identically to how it did before this plan (full table with all columns, sidebar, no overflow) — this plan must not regress the desktop experience the audit already confirmed was clean.

- [ ] **Step 7: (No commit)** — verification only.

## Notes for the implementer

- Out of scope: redesigning the week/month calendar views themselves, adding column-hiding or a card-view alternative to the tables (the horizontal-scroll wrapper from Task 2 is the chosen fix per the audit report — simpler and sufficient), and any change to `ProtectedRoute` or re-enabling authentication.
- The `Dialog` component (`apps/admin/src/components/ui/dialog.tsx`) is reused as-is for the mobile nav — do not modify it. The audit confirmed it already behaves correctly on mobile for the category/specialist/availability dialogs; reusing it here keeps that same proven behavior instead of introducing new drawer/overlay code.
