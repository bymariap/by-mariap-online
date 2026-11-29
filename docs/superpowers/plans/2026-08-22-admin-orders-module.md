# Secure Admin Orders Module Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task. Follow red-green-refactor for every behavior change and run the listed focused command after each green step.

**Goal:** Deliver a secure, permission-aware orders workspace in the existing admin visual system, while closing the public order/payment-intent exposure and adding protected buyer order detail.

**Architecture:** Keep the existing NestJS `orders` and `payments` modules as the source of truth. Add an order-bound hash of the existing guest cookie, centralize owner checks in `OrdersService`, separate Wompi payment transitions from admin fulfillment transitions, and expose compact shared DTOs. Build `/pedidos` and `/pedidos/:id` in the Vite admin with TanStack Query, then reuse the secured buyer contracts in the Next.js confirmation and account pages.

**Tech Stack:** NestJS 10, Prisma/PostgreSQL, Jest + Supertest/Testcontainers, React/Vite, Next.js 15, TanStack Query, Tailwind, Vitest, Testing Library, JSDOM.

**Design source:** `docs/superpowers/specs/2026-08-22-admin-orders-module-design.md`

**Constraints:** No manual cancellation, refund, stock return, carrier/tracking, invoice, email, reservation, pending expiration, or transition history. Preserve unrelated storefront edits already present in the worktree.

---

## Task 1: Extend persistent and shared order contracts

**Files:**
- Modify: `apps/api/prisma/schema.prisma`
- Create: `apps/api/prisma/migrations/20260822000000_order_guest_access_token/migration.sql`
- Modify: `packages/types/src/index.ts`

- [ ] **Step 1: Add a compile-time contract test through API usage**

Update the order service unit-test fixture imports to reference the planned `OrderPageDTO` and `OrderAdminDTO`, and add assertions that list rows have a customer/payment summary while buyer DTOs do not have `rawPayload`.

Run:

```bash
pnpm --filter @bymariap/api test -- orders.service.spec.ts --runInBand
```

Expected: FAIL because the shared DTOs and new service results do not exist.

- [ ] **Step 2: Add the nullable guest ownership column**

Add to `Order`:

```prisma
guestAccessTokenHash String?
```

Add the migration:

```sql
ALTER TABLE "Order" ADD COLUMN "guestAccessTokenHash" TEXT;
```

- [ ] **Step 3: Add shared DTOs**

Add to `packages/types/src/index.ts`:

```ts
export type PaymentStatus =
  | "pending"
  | "approved"
  | "declined"
  | "voided"
  | "error";

export interface PaymentSummaryDTO {
  provider: string;
  status: PaymentStatus;
  providerTxId: string | null;
  amount: number;
  currency: string;
  updatedAt: string;
}

export interface OrderCustomerSummaryDTO {
  id: string | null;
  fullName: string;
  email: string | null;
  phone: string | null;
  kind: "registered" | "guest";
}

export interface OrderListItemDTO {
  id: string;
  reference: string;
  status: OrderStatus;
  customer: OrderCustomerSummaryDTO;
  payment: PaymentSummaryDTO | null;
  total: number;
  createdAt: string;
}

export interface OrderPageDTO {
  items: OrderListItemDTO[];
  total: number;
  page: number;
  pageSize: number;
}

export interface OrderAdminDTO extends OrderDTO {
  customer: OrderCustomerSummaryDTO;
  payment: PaymentSummaryDTO | null;
  allowedNextStatuses: OrderStatus[];
}
```

- [ ] **Step 4: Regenerate Prisma and typecheck the contracts**

Run:

```bash
pnpm --filter @bymariap/api prisma:generate
pnpm --filter @bymariap/api typecheck
```

Expected: Prisma client includes `guestAccessTokenHash`; typecheck may still fail only at deliberately unfinished test/service call sites.

- [ ] **Step 5: Commit**

```bash
git add apps/api/prisma packages/types/src/index.ts apps/api/src/modules/orders/orders.service.spec.ts
git commit -m "feat(orders): add secure ownership and admin contracts"
```

---

## Task 2: Bind guest orders to the existing guest cookie

**Files:**
- Create: `apps/api/src/modules/orders/order-access.ts`
- Create: `apps/api/src/modules/orders/order-access.spec.ts`
- Modify: `apps/api/src/modules/orders/orders.service.ts`
- Modify: `apps/api/src/modules/orders/orders.service.spec.ts`

- [ ] **Step 1: Write failing hash and constant-time comparison tests**

Cover:

- deterministic 64-character SHA-256 hash;
- equal token/hash returns true;
- different token, malformed hash and missing values return false;
- comparison does not call `timingSafeEqual` with unequal buffer sizes.

Run:

```bash
pnpm --filter @bymariap/api test -- order-access.spec.ts --runInBand
```

Expected: FAIL because `order-access.ts` does not exist.

- [ ] **Step 2: Implement token hashing and comparison**

Export `hashGuestAccessToken(token)` and `matchesGuestAccessToken(token, storedHash)` using `createHash("sha256")`, fixed-length hex decoding and `timingSafeEqual`.

Run the focused test; expected PASS.

- [ ] **Step 3: Write a failing guest creation test**

Assert that `createFromCart({ userId: null, guestToken }, dto)` passes `guestAccessTokenHash` to `tx.order.create`, and authenticated creation writes `null`.

Run:

```bash
pnpm --filter @bymariap/api test -- orders.service.spec.ts --runInBand
```

Expected: FAIL because the service does not persist the hash.

- [ ] **Step 4: Persist only the hash on order creation**

Set `guestAccessTokenHash` from the owner token for guest orders and `null` for authenticated orders. Never add it to `shape()` or any public/shared DTO.

Run focused order service tests; expected PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/orders
git commit -m "feat(orders): bind guest orders to guest sessions"
```

---

## Task 3: Secure buyer order reads and payment intent creation

**Files:**
- Modify: `apps/api/src/modules/orders/orders.service.ts`
- Modify: `apps/api/src/modules/orders/orders.controller.ts`
- Modify: `apps/api/src/modules/orders/orders.service.spec.ts`
- Modify: `apps/api/src/modules/payments/payments.controller.ts`
- Modify: `apps/api/src/modules/payments/payments.service.ts`
- Modify: `apps/api/src/modules/payments/payments.service.spec.ts`

- [ ] **Step 1: Write failing ownership tests for reference and ID reads**

Cover:

- authenticated owner can read by reference and by ID;
- another authenticated user gets `NotFoundException`;
- guest with matching cookie hash can read by reference;
- absent/different cookie and historical guest order with null hash get `NotFoundException`;
- owner responses never include `guestAccessTokenHash` or payment raw payload.

Run focused order tests; expected FAIL.

- [ ] **Step 2: Centralize buyer ownership in `OrdersService`**

Introduce a buyer context `{ userId?: string; guestToken?: string }`, fetch the minimum ownership fields, and return 404 for every mismatch. Add `findMineById(id, userId)` for `GET /me/orders/:id`. Keep admin detail separate.

Run focused order tests; expected PASS.

- [ ] **Step 3: Pass optional auth and guest cookie through storefront controllers**

Change `GET /store/orders/:reference` to receive `@Req()` and call the ownership-aware service. Add `GET /me/orders/:id`. Preserve `@Public()` on the store route so the global JWT guard may attach a valid optional user.

- [ ] **Step 4: Write failing payment-intent authorization tests**

Cover owner user, matching guest, foreign user, different guest, missing order, and non-pending order. Verify denied requests return 404 before revealing status and no Wompi intent is built.

Run:

```bash
pnpm --filter @bymariap/api test -- payments.service.spec.ts --runInBand
```

Expected: FAIL against the current public `createIntent(reference)`.

- [ ] **Step 5: Reuse ownership for payment intents and change GET to POST**

Have `PaymentsService` call an exported ownership-aware order lookup (inject `OrdersService` through `PaymentsModule`/`OrdersModule` without a circular dependency), then build an intent only for a pending owned order. Change the controller to:

```ts
@Public()
@Post("store/payments/intent/:reference")
```

and pass optional auth plus `readGuestToken(req)`.

Run both focused suites and API typecheck; expected PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/modules/orders apps/api/src/modules/payments
git commit -m "fix(api): authorize order reads and payment intents"
```

---

## Task 4: Implement the admin query, detail and fulfillment state machine

**Files:**
- Create: `apps/api/src/modules/orders/dto/list-orders-query.dto.ts`
- Modify: `apps/api/src/modules/orders/dto/update-order-status.dto.ts`
- Modify: `apps/api/src/modules/orders/orders.service.ts`
- Modify: `apps/api/src/modules/orders/orders.service.spec.ts`
- Modify: `apps/api/src/modules/orders/orders.controller.ts`

- [ ] **Step 1: Write failing admin list tests**

Cover:

- default `page=1`, `pageSize=20`;
- status, case-insensitive reference/customer search, inclusive Bogota `from`/`to` bounds converted to UTC;
- combined filters passed to both `findMany` and `count`;
- stable `createdAt desc, id desc` order;
- page envelope and compact rows without address/items/raw payload;
- invalid date range, page and page size rejected by DTO validation.

Run focused order tests; expected FAIL.

- [ ] **Step 2: Implement validated query DTO and paginated list**

Use class-validator/class-transformer. Cap `pageSize` at 100. Build one Prisma `where`, query rows and count in one transaction, include only customer and payment fields needed by the list, and map to `OrderPageDTO`.

Run focused tests; expected PASS.

- [ ] **Step 3: Write failing admin detail sanitization tests**

Assert registered and guest customer summaries, safe payment summary, item/address details, `allowedNextStatuses`, and absence of `rawPayload`/`guestAccessTokenHash`.

- [ ] **Step 4: Implement `findAdminById`**

Include `items`, safe `payment`, and registered customer fields. Calculate administrative next states with:

```ts
paid -> [preparing]
preparing -> [shipped]
shipped -> [delivered]
pending | delivered | cancelled -> []
```

Return 404 for a missing ID.

- [ ] **Step 5: Write failing transition authority and stale-update tests**

Assert:

- allowed fulfillment transitions pass;
- pending→paid and every target cancelled fail;
- skipped/backward transitions fail;
- update uses `updateMany({ id, status: current })` and returns conflict when zero rows changed;
- response is freshly read as `OrderAdminDTO`.

- [ ] **Step 6: Implement admin-only fulfillment transitions**

Replace the shared broad transition map with explicit admin transitions. Use compare-and-set to prevent two operators from applying stale state. Return `409` for a stale/invalid transition and never mutate payment state.

- [ ] **Step 7: Wire controllers**

Use `ListOrdersQueryDto`, return the page DTO, call `findAdminById`, and retain `orders:read` / `orders:write:status` decorators.

Run:

```bash
pnpm --filter @bymariap/api test -- orders.service.spec.ts --runInBand
pnpm --filter @bymariap/api typecheck
```

Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add apps/api/src/modules/orders
git commit -m "feat(api): add secure admin order operations"
```

---

## Task 5: Restore global authorization and expose session permissions safely

**Files:**
- Modify: `apps/api/src/app.module.ts`
- Modify: `apps/api/src/modules/users/users.service.ts`
- Modify: `apps/api/src/modules/users/users.service.spec.ts`
- Audit: `apps/api/src/modules/**/*.controller.ts`

- [ ] **Step 1: Write failing `/me` service test for permission keys**

Expect `findMe` to return `permissions: string[]`, derived from `role.permissions[].permission.key`, without exposing the role join records or password hash.

Run:

```bash
pnpm --filter @bymariap/api test -- users.service.spec.ts --runInBand
```

Expected: FAIL because current `findMe` does not include permissions.

- [ ] **Step 2: Implement the safe `/me` shape**

Extend the Prisma include and explicitly map the response; do not spread Prisma user objects. Keep `role: { id, name }`, specialist summary and public account fields.

Run focused tests; expected PASS.

- [ ] **Step 3: Audit all public controllers before enabling guards**

List all store/auth/webhook endpoints and verify `@Public()` is present only where unauthenticated access is intended. Confirm `/me/**` and `/admin/**` are not public. Add missing decorators only where existing product/cart/shipping/service/availability behavior requires them.

Run:

```bash
rg -n "@(Get|Post|Patch|Put|Delete)|@Public" apps/api/src/modules -g "*.controller.ts"
```

- [ ] **Step 4: Restore both global guards**

Uncomment/register `JwtAuthGuard` and `PermissionsGuard` as `APP_GUARD` providers. Remove temporary bypass comments.

Run API unit tests and typecheck; expected PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/app.module.ts apps/api/src/modules/users apps/api/src/modules/**/**.controller.ts
git commit -m "fix(auth): restore global API authorization"
```

---

## Task 6: Prove authorization and state ownership end-to-end

**Files:**
- Create: `apps/api/test/orders-access.e2e-spec.ts`
- Create: `apps/api/test/orders-admin.e2e-spec.ts`
- Modify if needed: `apps/api/test/helpers/db.ts`
- Verify unchanged behavior: `apps/api/test/wompi-webhook.e2e-spec.ts`

- [ ] **Step 1: Write real-DB buyer access E2E tests**

Boot the Nest app with cookie-parser, ValidationPipe and global guards. Seed minimal roles/users/orders. Cover:

- guest creation stores a hash, not the raw guest token;
- same guest cookie can read confirmation and create intent via POST;
- no cookie/different cookie gets 404;
- authenticated owner can read store confirmation and `/me/orders/:id`;
- different customer gets 404;
- GET payment intent returns 404/405 and POST is the supported method;
- public catalog/cart/checkout routes audited in Task 5 remain reachable as designed.

Run:

```bash
pnpm --filter @bymariap/api test:e2e -- orders-access.e2e-spec.ts --runInBand
```

Expected: FAIL first, then PASS after only necessary fixture/application corrections.

- [ ] **Step 2: Write real-DB admin authorization E2E tests**

Cover:

- 401 without login;
- 403 without required permission;
- list/detail with `orders:read` or `*`;
- status mutation only with `orders:write:status`;
- Wompi alone can move pending to paid/cancelled;
- admin only moves paid→preparing→shipped→delivered;
- manual cancellation and approval are rejected;
- response never includes payment `rawPayload`.

Run:

```bash
pnpm --filter @bymariap/api test:e2e -- orders-admin.e2e-spec.ts --runInBand
```

Expected: PASS after application behavior is correct.

- [ ] **Step 3: Run Wompi regression**

```bash
pnpm --filter @bymariap/api test:e2e -- wompi-webhook.e2e-spec.ts --runInBand
```

Expected: the signed transaction id is resolved through Wompi so an unsigned/tampered body reference cannot choose the order; a signed approved event pays once and decrements stock once; concurrent duplicates remain idempotent; amount and currency are reconciled; a later approval can recover a Wompi-cancelled attempt; and a late rejection cannot downgrade an approved payment.

- [ ] **Step 4: Commit**

```bash
git add apps/api/test
git commit -m "test(api): cover secure order access and admin transitions"
```

---

## Task 7: Add browser-level test foundations to admin and storefront

**Files:**
- Modify: `apps/admin/package.json`
- Modify: `apps/admin/vitest.config.ts`
- Create: `apps/admin/src/test/setup.ts`
- Modify: `apps/storefront/package.json`
- Create: `apps/storefront/vitest.config.ts`
- Create: `apps/storefront/src/test/setup.ts`
- Modify: `pnpm-lock.yaml`

- [ ] **Step 1: Add test dependencies and scripts**

Add compatible dev dependencies to both web apps: `@testing-library/react`, `@testing-library/user-event`, `@testing-library/jest-dom`, and `jsdom`; add `vitest` to storefront. Add storefront `"test": "vitest run"`.

Run:

```bash
pnpm install
```

Expected: package manifests and lockfile agree.

- [ ] **Step 2: Configure JSDOM without breaking existing node tests**

Admin: use JSDOM for `*.test.tsx`, retain deterministic UTC and allow existing `*.test.ts` calendar utilities. Storefront: configure React plugin, `@` alias, JSDOM, setup file, CSS handling and test cleanup/jest-dom matchers.

- [ ] **Step 3: Add one smoke render in each app**

Write minimal temporary/component-level smoke tests proving JSX, alias resolution and jest-dom work. Prefer keeping useful tests on `OrderStatusBadge/Pill` rather than disposable assertions.

Run:

```bash
pnpm --filter @bymariap/admin test
pnpm --filter @bymariap/storefront test
```

Expected: both runners execute React tests successfully.

- [ ] **Step 4: Commit**

```bash
git add apps/admin apps/storefront/package.json apps/storefront/vitest.config.ts apps/storefront/src/test pnpm-lock.yaml
git commit -m "test(web): add React test environments"
```

---

## Task 8: Add permission-aware admin navigation and orders API client

**Files:**
- Modify: `apps/admin/src/features/auth/use-me.ts`
- Modify: `apps/admin/src/components/app-shell.tsx`
- Create: `apps/admin/src/components/app-shell.test.tsx`
- Create: `apps/admin/src/features/orders/api.ts`
- Create: `apps/admin/src/features/orders/api.test.ts`
- Modify: `apps/admin/src/routes.tsx`

- [ ] **Step 1: Write failing navigation permission tests**

Render the shell with a mocked auth context and memory router. Assert Pedidos appears for `orders:read` and `*`, disappears otherwise, and legacy navigation once again follows each item visibility rule.

Run:

```bash
pnpm --filter @bymariap/admin test -- app-shell.test.tsx
```

Expected: FAIL because `/me` type has no permissions, Pedidos is absent and all nav is forced visible.

- [ ] **Step 2: Restore permission-aware navigation**

Add `permissions` to `Me`, add the Pedidos nav item, implement a small `hasPermission` helper, restore `nav.filter`, and remove temporary bypass comments.

Run the focused test; expected PASS.

- [ ] **Step 3: Write failing API URL/body tests**

Cover encoded search, status/from/to/page/pageSize query generation, detail URL and PATCH body. Empty filters must be omitted.

- [ ] **Step 4: Implement `ordersApi`**

Export `list(filters)`, `get(id)` and `setStatus(id, status)` using the shared DTOs and existing `api` wrapper.

- [ ] **Step 5: Register lazy or direct routes**

Add `/pedidos` and `/pedidos/:id`; ensure route imports do not create duplicate routers in tests.

Run admin test and typecheck; expected PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/admin/src
git commit -m "feat(admin): add orders navigation and data client"
```

---

## Task 9: Build the responsive orders list

**Files:**
- Create: `apps/admin/src/features/orders/order-status-badge.tsx`
- Create: `apps/admin/src/features/orders/orders-page.tsx`
- Create: `apps/admin/src/features/orders/orders-page.test.tsx`
- Modify if useful: `apps/admin/src/components/ui/badge.tsx`

- [ ] **Step 1: Write failing list behavior tests**

Wrap the page in MemoryRouter and a fresh QueryClient. Mock `ordersApi`. Cover:

- heading and approved description;
- loading skeleton/state;
- desktop table columns and mobile card content;
- status/search/date filters update the query and clear resets all;
- empty state;
- network error with retry;
- previous/next pagination disabled at boundaries;
- links to `/pedidos/:id`;
- status badge labels for all six states.

Run:

```bash
pnpm --filter @bymariap/admin test -- orders-page.test.tsx
```

Expected: FAIL because components do not exist.

- [ ] **Step 2: Implement query/filter state**

Use local filter form state and committed query state so typing does not fire a request per keystroke. Use a stable TanStack query key containing every filter. Default to page size 20 and reset page to 1 on apply/clear.

- [ ] **Step 3: Implement existing-identity desktop and mobile layouts**

Use current Tailwind tokens, Button/Input/Select/Table/Badge components. Desktop table columns: reference, date, customer, payment, order status, total, action. Hide table on small screens and render equivalent cards. Do not create new brand tokens or visual assets.

- [ ] **Step 4: Implement loading, empty, error and pagination states**

Provide clear Spanish copy, retry action and accessible form labels. Use semantic table headings and visible focus states inherited from existing controls.

Run focused tests, admin typecheck and build; expected PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/admin/src/features/orders apps/admin/src/routes.tsx
git commit -m "feat(admin): add responsive orders list"
```

---

## Task 10: Build the order operations detail

**Files:**
- Create: `apps/admin/src/features/orders/order-detail-page.tsx`
- Create: `apps/admin/src/features/orders/order-detail-page.test.tsx`
- Create: `apps/admin/src/features/orders/order-progress.tsx`
- Modify: `apps/admin/src/routes.tsx`

- [ ] **Step 1: Write failing detail rendering tests**

Cover registered/guest order data, item line totals, subtotal/shipping/total, delivery notes, safe payment data, progress labels, pending Wompi copy and cancelled terminal state. Verify no fabricated stage dates appear.

- [ ] **Step 2: Write failing action-state tests**

Assert only the backend-provided action appears:

- preparing button when allowed list is `[preparing]`;
- shipped button for `[shipped]`;
- delivered button for `[delivered]`;
- no action for empty or unexpected allowed state;
- arbitrary select and Cancelar pedido never appear.

Cover disabled mutation, aria-live success/error, cache invalidation and detail refetch.

- [ ] **Step 3: Implement detail composition**

Create a back link, title/reference/date/status header, truthful progress component, products/totals main column and customer/delivery/payment side column. Stack all sections on mobile. Derive action copy from a closed map of the three permitted fulfillment states.

- [ ] **Step 4: Implement API error states**

Handle loading, generic retry, 403, 404 and stale 409 distinctly. On 409, explain that the order changed and refetch instead of retrying the old transition blindly.

Run:

```bash
pnpm --filter @bymariap/admin test -- order-detail-page.test.tsx
pnpm --filter @bymariap/admin typecheck
pnpm --filter @bymariap/admin build
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/admin/src/features/orders apps/admin/src/routes.tsx
git commit -m "feat(admin): add order fulfillment detail"
```

---

## Task 11: Update storefront payment and protected buyer detail flows

**Files:**
- Modify: `apps/storefront/src/lib/api/endpoints.ts`
- Modify: `apps/storefront/src/app/checkout/page.tsx`
- Modify: `apps/storefront/src/app/checkout/confirmacion/page.tsx`
- Create: `apps/storefront/src/app/checkout/confirmacion/page.test.tsx`
- Modify: `apps/storefront/src/app/mi-cuenta/pedidos/page.tsx`
- Create: `apps/storefront/src/app/mi-cuenta/pedidos/[id]/page.tsx`
- Create: `apps/storefront/src/app/mi-cuenta/pedidos/[id]/page.test.tsx`

- [ ] **Step 1: Write a failing checkout request-method test**

Extract the order/intent request sequence to a testable helper only if necessary. Assert the payment intent uses `api.post`, includes credentials through the existing client, and redirect is built from the backend-signed data.

Run storefront test; expected FAIL because checkout uses GET.

- [ ] **Step 2: Change intent creation to POST**

Keep the endpoint path but call `api.post<PaymentIntentDTO>(...)`. Do not change the Wompi redirect construction or the order reference in the confirmation URL.

- [ ] **Step 3: Write confirmation polling/error tests**

Mock search params and API. Assert polling interval is 3000 only while `pending`, stops for paid/cancelled/fulfillment states, and an inaccessible/not-found order shows safe recovery UI without exposing data.

- [ ] **Step 4: Harden confirmation rendering**

Preserve the existing visual identity and content layout. Add explicit query error handling/retry while keeping owner-cookie requests transparent through `credentials: include`.

- [ ] **Step 5: Write protected account detail tests**

Cover loading, items/totals/address/status, 404, generic error/retry, and back link. Verify the history links to `/mi-cuenta/pedidos/:id`, not the guest confirmation route.

- [ ] **Step 6: Add account detail endpoint and page**

Add `meOrder(id)` to endpoints. Implement the client page using `GET /me/orders/:id`, existing `OrderStatusPill`, formatting and visual tokens. Update history links.

Run:

```bash
pnpm --filter @bymariap/storefront test
pnpm --filter @bymariap/storefront typecheck
pnpm --filter @bymariap/storefront build
```

Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add apps/storefront/src/lib/api/endpoints.ts apps/storefront/src/app/checkout apps/storefront/src/app/mi-cuenta/pedidos apps/storefront/package.json apps/storefront/vitest.config.ts
git commit -m "feat(storefront): secure order confirmation and account detail"
```

---

## Task 12: Full verification and responsive review

**Files:**
- Modify only if verification exposes a defect in the files above
- Review: `docs/superpowers/specs/2026-08-22-admin-orders-module-design.md`

- [ ] **Step 1: Run complete automated verification**

```bash
pnpm --filter @bymariap/api test -- --runInBand
pnpm --filter @bymariap/api test:e2e -- --runInBand
pnpm --filter @bymariap/api typecheck
pnpm --filter @bymariap/api build
pnpm --filter @bymariap/admin test
pnpm --filter @bymariap/admin typecheck
pnpm --filter @bymariap/admin build
pnpm --filter @bymariap/storefront test
pnpm --filter @bymariap/storefront typecheck
pnpm --filter @bymariap/storefront build
```

Expected: every command exits 0. Do not claim E2E coverage if Docker/Testcontainers is unavailable; report the exact blocker and retain passing unit/integration evidence.

- [ ] **Step 2: Run the app and exercise the complete flow**

With suitable local data, verify:

1. guest creates order → POST intent → same cookie sees confirmation;
2. different/no cookie receives safe not-found;
3. Wompi-approved order appears in admin;
4. authorized operator advances preparing → shipped → delivered;
5. admin cannot approve or cancel manually;
6. customer sees only their order under account detail.

- [ ] **Step 3: Review desktop and mobile layouts**

At representative widths (about 1440px and 390px), inspect `/pedidos`, `/pedidos/:id`, confirmation and account detail. Check overflow, filter wrapping, card/table parity, focus visibility, touch targets, aria-live announcements and empty/error states. Use the existing identity only; no visual companion or generated imagery.

- [ ] **Step 4: Inspect data exposure and diff scope**

```bash
rg -n "rawPayload|guestAccessTokenHash" apps/admin apps/storefront packages/types/src
git diff --check
git status --short
```

Expected: secret/internal fields are absent from web/shared DTO code; only intended files plus the user's pre-existing unrelated changes remain.

- [ ] **Step 5: Final focused commit if verification required fixes**

```bash
git add <only files changed for verified fixes>
git commit -m "fix(orders): address end-to-end verification findings"
```

---

## Completion evidence

Record in the handoff:

- commits created by this plan;
- exact passing test/typecheck/build commands;
- E2E result or exact environmental blocker;
- current storefront purchase flow and the security/ownership changes;
- the three allowed admin actions and explicit absence of manual cancellation;
- unrelated pre-existing worktree changes that were preserved.
