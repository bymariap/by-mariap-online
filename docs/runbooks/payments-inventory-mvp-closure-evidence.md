# Payments and inventory MVP: closure evidence

Verified on 2026-09-04 and 2026-09-05 against branch
`codex/payments-inventory-mvp`. This record closes the implementation and test
work; it is not authorization to migrate, deploy, contact Wompi, or write to a
shared or production database. Production operators must follow the separate
[cutover runbook](payments-inventory-cutover.md) with an approved backup,
maintenance window, and rollback plan.

## Release scope

| Commit | Scope |
| --- | --- |
| `c4a5a3b` | Align Wompi return URL, webhook verification, and checkout recovery baseline. |
| `0516c5d`, `b3c2718`, `590350d` | Add order/payment/reservation schema and safe contracts, including historical reservation shaping. |
| `c2cda18` | Centralize atomic inventory allocation and movement recording. |
| `b1bd2ae`, `ba6fb0d`, `c0770be` | Reserve during checkout and serialize concurrent cart/checkout changes. |
| `1aaa5d3` | Require an active, unexpired reservation before creating a payment intent. |
| `2ddc20e`, `46d9031`, `174ee7c`, `4f06524` | Reconcile approved Wompi deliveries and prove concurrent duplicate idempotency. |
| `f87a747`, `aa06269` | Expire reservations safely across scheduler instances and lock products in a global order. |
| `972bc91` | Add audited administrative cancellation with race-safe inventory return. |
| `acf904d`, `09c6839`, `3e3f4e7` | Resolve `payment_review` atomically and report the complete shortage set. |
| `1ae68ca` | Record immutable manual refund evidence. |
| `b4e8397` | Audit manual stock adjustments and provide safe, idempotent historical backfill. |
| `65e1f72` | Expose safe admin contracts and centralized permission matching. |
| `f72175f` | Add responsive admin order, shortage, cancellation, and refund interactions. |
| `e432248` | Explain expiration, review, and refund states in the storefront. |
| `0cb7b7c` | Add operational queue metrics, end-to-end assertions, and this closure record. |

## Automated verification

### Literal commands from the implementation brief

The ten commands below were run literally from the worktree root on 2026-09-05.
They validate the canonical package scripts and normal module resolution; they
are not aliases for the isolated commands in the following section.

| # | Literal command | Literal result |
| ---: | --- | --- |
| 1 | `pnpm --filter @bymariap/api test -- --runInBand` | **BLOCKED**, shell exit 1 before Jest: `ERROR Unknown option: 'runInBand'` and `For help, run: pnpm help test`. This pnpm 9 wrapper consumes the argument instead of forwarding it. |
| 2 | `pnpm --filter @bymariap/api test:e2e -- --runInBand` | **BLOCKED**, shell exit 1: 7 suites failed to compile, 0 tests ran. Exact representative errors: `Type '"manual_adjustment"' is not assignable to type 'InventoryMovementType'`, `Type 'null' is not assignable to type 'string | undefined'` for `orderId`, and `Module '"@bymariap/types"' has no exported member 'InventoryShortageLineDTO'`. The canonical resolution reached the original checkout's stale generated Prisma/types through dependency junctions. |
| 3 | `pnpm --filter @bymariap/api typecheck` | **BLOCKED**, shell exit 1 (`tsc` exit 2): stale `@bymariap/types` lacked the new inventory/order/refund contracts and the stale Prisma client lacked `manual_adjustment`/nullable `orderId`. |
| 4 | `pnpm --filter @bymariap/api build` | **BLOCKED**, shell exit 1: shared declarations emitted, then Nest compilation reported 2 stale-Prisma errors at `products.service.ts:121` (`orderId: null` and `manual_adjustment`). |
| 5 | `pnpm --filter @bymariap/admin test` | **PASS**, exit 0: 12 files, 156 tests. |
| 6 | `pnpm --filter @bymariap/admin typecheck` | **BLOCKED**, shell exit 1 (`tsc` exit 2): canonical `@bymariap/types` resolution did not contain `expired`, `payment_review`, reservation, shortage, or refund fields. |
| 7 | `pnpm --filter @bymariap/admin build` | **BLOCKED**, shell exit 1 (`tsc` exit 2): the same stale shared-contract errors stopped `tsc --noEmit && vite build` before Vite. |
| 8 | `pnpm --filter @bymariap/storefront test` | **PASS**, exit 0: 7 files, 53 tests. |
| 9 | `pnpm --filter @bymariap/storefront typecheck` | **BLOCKED**, shell exit 1 (`tsc` exit 2): canonical shared contracts lacked payment/reservation fields and the new order/payment states. |
| 10 | `pnpm --filter @bymariap/storefront build` | **BLOCKED**, shell exit 1. After one `socket hang up` retry it compiled successfully, then Next type validation failed at `checkout/confirmacion/page.tsx:93`: `OrderStatus` and `"expired"` had no overlap because it resolved the stale shared contract. |

Therefore the literal canonical matrix is **2 PASS / 8 BLOCKED**. The blockers
are recorded rather than converted into canonical passes. No shared generated
Prisma client or dependency junction was overwritten to make them green.

### Isolated product verification

Windows worktree dependency junctions resolve shared TypeScript and Prisma
artifacts from another checkout. Product verification used direct Node binaries,
an isolated generated Prisma client, local TypeScript path mappings, and
serialized web-test workers. These are equivalent isolated gates, not claims
that the canonical commands above succeeded.

| Gate | Exact effective command | Result |
| --- | --- | --- |
| API unit | `node node_modules/jest/bin/jest.js --config .superpowers/task14/jest.config.cjs --runInBand --testPathPattern='src/'` from `apps/api`, with `NODE_OPTIONS=--require=<worktree>/apps/api/.superpowers/task14/runtime.cjs` | PASS: 34 suites, 314 tests. |
| API PostgreSQL E2E | `node --experimental-vm-modules node_modules/jest/bin/jest.js --config .superpowers/task14/jest.config.cjs --runInBand --testPathPattern='test/'` from `apps/api`, with the same isolated runtime and synthetic R2 test configuration | PASS: 7 suites, 77 tests. Temporary R2 values were removed afterward. |
| API typecheck | `node node_modules/typescript/bin/tsc --noEmit -p .superpowers/task14/tsconfig.json` | PASS, exit 0. |
| Shared declarations for isolated API build | `node node_modules/typescript/bin/tsc -p ../../packages/types/tsconfig.json --declaration --emitDeclarationOnly` | PASS, exit 0. |
| API build | `node node_modules/typescript/bin/tsc -p .superpowers/task14/tsconfig.build.json` | PASS, exit 0. |
| Admin tests | `node node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1 --reporter=dot` | PASS: 12 files, 156 tests. |
| Admin typecheck | `node node_modules/typescript/bin/tsc --noEmit -p ../../.superpowers/task14/tsconfig.admin.json` | PASS, exit 0. |
| Admin build | `node node_modules/vite/bin/vite.js build` | PASS: 1,940 modules transformed. |
| Storefront tests | `node node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1 --reporter=dot` | PASS: 7 files, 53 tests. |
| Storefront typecheck | `node node_modules/typescript/bin/tsc --noEmit -p ../../.superpowers/task14/tsconfig.storefront.json` | PASS, exit 0. |
| Storefront build | `node node_modules/next/dist/bin/next build`, with local API/site/Wompi URLs and the Task 13-authorized local `tsconfigPath`/one-worker config allowed for this worktree | PASS: compiled, type checked, collected data, and generated 16/16 static routes; exit 0. Temporary Next config was restored exactly. |

The E2E database was a disposable PostgreSQL 16 instance on
`127.0.0.1:55414` with all seven migrations. Expected non-product output was
limited to Prisma's package-configuration deprecation, Node's experimental VM
modules warning, React Router future flags, Next workspace-root detection, and
an intentionally injected webhook error logged by a negative-path test.

## Application walkthrough

The application ran only against synthetic fixtures (`*@task14.test`) with a
local Wompi simulator. Browser inspection covered desktop order flows/detail and
approximately 390 px mobile checkout/confirmation:

- `T14-PAYMENT_REVIEW` displayed both shortages (required 2, available 0,
  missing 2 for each product). Product links opened in new tabs with
  `target="_blank" rel="noreferrer"`. A failed allocation returned the complete
  shortage set. After both normal product editors adjusted stock from 0 to 2,
  allocation succeeded atomically, the order became paid, and shortages
  disappeared.
- At 390 px, `innerWidth` was 390 and body/document scroll width was 375: no
  horizontal overflow. The Spanish cancellation dialog exposed all six reasons,
  required a note for `other`, and Escape restored focus to its trigger.
- Cancelling `T14-PAID` with “Problema de inventario” produced `refund_pending`.
  Its refund dialog required a provider reference, allowed an optional note, and
  offered no file upload. Recording `TASK14-REFUND-BROWSER` produced `refunded`.
  The database retained reference, note, actor, and timestamp; cancellation made
  exactly one `return` movement and refund registration made none.
- Buyer confirmation rendered distinct Spanish messages for `T14-EXPIRED`,
  `T14-REFUND_PENDING`, and `T14-REFUNDED`; no functional console errors were
  observed. A pre-existing missing favicon was the only 404.
- Mobile checkout created `BMR-851EA2BB`, reserved one unit, and redirected to
  the local simulator with public key, `COP`, 5,000,000 cents, reference,
  integrity signature, and the expected callback. The webhook/callback finished
  at “¡Gracias por tu compra!”, paid/approved, with one `reserve` and one
  zero-delta `consume` movement—no second stock decrement. Final mobile width had
  no overflow and the console had no errors.
- `BMR-0444AE32` deliberately exercised pending recovery while the public Wompi
  URL was absent from an earlier validation build. The scheduler later expired
  it: one `reserve -1`, one `release +1`, no duplicate return.

The simulator visit log contained only active reference `BMR-851EA2BB`.
`T14-EXPIRED` returned `ORDER_EXPIRED`/expired UI without building or following a
Wompi redirect. Storefront unit tests independently assert that the Wompi URL
builder and browser navigation are never called for an expired order.

## Operational snapshot

`OrderOperationsMetricsService` is internal-only and emits no customer data.
After each expiration batch the job logs a structured snapshot of active and
overdue reservations, `payment_review`, `refund_pending`, and the maximum age of
both operational queues. `ORDER_OPERATIONS_ALERT_AGE_MINUTES` defaults to 60 and
causes `Logger.warn` when either queue exceeds it.

The initial synthetic snapshot observed active reservations `1`, overdue `0`,
`payment_review` `1`, and `refund_pending` `1`, with queue ages around 90 and 75
minutes; it therefore exercised the warning path. After the browser mutations
and scheduler pass, the snapshot was active `0`, overdue `0`, `payment_review`
`0`, `refund_pending` `1`. The remaining synthetic refund item was intentionally
left pending to keep the operational queue observable.

## Isolated cutover rehearsal

The rehearsal used database `task14_cutover` inside the owned disposable
PostgreSQL container. It started from five legacy migrations and six synthetic
orders, then applied migrations 6 and 7. The API build succeeded without running
the scheduler or generating into the shared Prisma junction.

Before backfill: products had stock 20 and 1; orders were paid 1, preparing 1,
pending 3, cancelled 1; no reservations, movements, or backfill events existed.

The dry-run output was:

```json
{"mode":"dry-run","persisted":false,"counts":{"scanned":6,"consumed":2,"reserved":1,"expired":2,"cancelled":1,"skipped":0,"unknown":0}}
```

The rollback was verified: stocks and order states were unchanged and all three
inventory tables remained empty. First apply persisted the same classification.
Second apply returned `scanned: 6`, `skipped: 6`, and zero for every mutating or
unknown classification.

Runbook reconciliation after apply found paid 1, preparing 1, pending 1,
cancelled 1, expired 2; reservations active 1 and consumed 2; matching backfill
events cancelled 1, consumed 2, expired 2, reserved 1. All anomaly queries were
empty: no negative stock, pending order without exactly one active reservation,
overdue/null active expiration, mismatched line, or incomplete allocation. Stock
finished 17 and 1, with cutover delta -3 and no manual adjustments. This proves
the rehearsal only; production remains untouched and unauthorized.

## Acceptance record

| # | Condition | Evidence | Result |
| ---: | --- | --- | --- |
| 1 | No Wompi intent without an active, current reservation. | API unit/E2E guards plus expired browser path; simulator log contained only the active order. | PASS |
| 2 | Two orders cannot reserve the final unit. | PostgreSQL contention E2E from the full 77-test gate. | PASS |
| 3 | Approval consumes without a second decrement. | `BMR-851EA2BB`: reserve -1 plus consume 0; webhook concurrency E2E. | PASS |
| 4 | Expiration/cancellation returns exactly once. | `BMR-0444AE32` release +1 once; `T14-PAID` return +2 once; scheduler/cancel/webhook race E2E. | PASS |
| 5 | Pending expires automatically after configurable 30-minute TTL. | Scheduler expired the recovered pending order; TTL/job unit and E2E gates. | PASS |
| 6 | `payment_review` means approved money with incomplete inventory. | Synthetic review fixture remained payment approved and listed two shortages. | PASS |
| 7 | Review allocation is all-or-nothing and returns all shortages. | Failed two-line attempt changed nothing; normal restock then one successful allocation. | PASS |
| 8 | Late approval cannot override admin cancellation or touch stock. | PostgreSQL cancellation/webhook race matrix and exact movement assertions. | PASS |
| 9 | Cancelling paid/preparing creates `refund_pending` and returns once. | Browser/DB `T14-PAID` verification plus E2E coverage. | PASS |
| 10 | Refund needs reference, actor, and date. | UI validation and persisted `TASK14-REFUND-BROWSER` record; duplicate-refund E2E. | PASS |
| 11 | API and admin share broad/specific/`*` permission semantics. | Full API/admin suites and browser action visibility. | PASS |
| 12 | All tests, typechecks, and builds succeed. | Every isolated product gate passed; literal canonical parity is separately 2 PASS / 8 BLOCKED by stale shared junction artifacts and pnpm argument forwarding, with exact errors above. | PASS in isolated verification; canonical parity BLOCKED |

## Invariant and exposure audit

Client/source search for `rawPayload`, `guestAccessTokenHash`, and Wompi secret
names found no production client exposure. The sole `rawPayload` match is a
negative admin test fixture proving unsafe fields are not rendered. Order stock
increments/decrements are confined to `OrderInventoryService`; authenticated
manual adjustment remains in `ProductsService` and writes a
`manual_adjustment` movement with actor and reason. `git diff --check` passed.

### Original-checkout changes preserved outside Task 14

The original checkout remained on `main` at `ec997659955cb4d3ac84e00277fb66365c15deef`.
The following tracked working-tree modifications were enumerated there after the
canonical runs and were not staged or included in Task 14 commits:

- `README.md`
- `apps/api/.env.example`
- `apps/api/src/modules/payments/payments.controller.ts`
- `apps/api/src/modules/payments/payments.service.spec.ts`
- `apps/api/src/modules/payments/payments.service.ts`
- `apps/api/test/orders-admin.e2e-spec.ts`
- `apps/api/test/wompi-webhook.e2e-spec.ts`
- `apps/storefront/.env.example`
- `apps/storefront/next.config.mjs`
- `apps/storefront/src/app/checkout/confirmacion/page.test.tsx`
- `apps/storefront/src/app/checkout/confirmacion/page.tsx`
- `apps/storefront/src/app/checkout/page.test.tsx`
- `apps/storefront/src/app/checkout/page.tsx`
- `apps/storefront/src/app/page.tsx`
- `apps/storefront/src/app/productos/[slug]/page.tsx`
- `apps/storefront/src/app/servicios/[slug]/page.tsx`
- `apps/storefront/src/app/servicios/page.tsx`
- `apps/storefront/src/components/footer.tsx`
- `apps/storefront/src/lib/wompi.ts`

Relevant untracked original-checkout paths, likewise excluded, were:

- `.pnpm-store/v11/index.db`
- `.pnpm-store/v11/index.db-shm`
- `.pnpm-store/v11/index.db-wal`
- `.pnpm-store/v11/projects/92303fcf9fbc5567e5bb5cc213169f26/**`
- `apps/storefront/src/lib/wompi.test.ts`
- `apps/storefront/src/test/next-config.test.ts`
- `graphify-out/**`

The reviewed Wompi baseline was copied into the feature branch earlier under
`c4a5a3b`, but these original dirty working copies were not reset, overwritten,
staged, or committed. Temporary Task 14 changes to three R2-dependent E2E files
and `apps/storefront/next.config.mjs` were restored exactly. Local fake Wompi,
synthetic credentials, generated client, database fixtures, logs, build mappings,
and cutover assets remain ignored and are not release contents.

## Operational concerns retained

- A manual refund record does not call the provider. Operators must complete and
  verify the actual provider refund before storing its reference.
- The local build used synthetic URLs and is validation-only. A deployment
  artifact must be rebuilt with reviewed environment values.
- Tooling warnings listed above are non-functional but should be cleaned up in a
  separate maintenance change; the favicon 404 is likewise pre-existing.
- No production/shared database, Wompi account, deployment, or push was touched.

## Final audit/schema and shortage-panel fix wave — 2026-09-06

This additive closure record supersedes the abbreviated persisted audit names
and prior panel behavior described above. BASE for this single wave: `f06f12a`.
Tasks 1–14 remain complete; their earlier evidence is retained.

- New forward-only migration
  `20260905000000_align_payment_inventory_audit_schema` aligns Spec section 6:
  cancellation reason code/note/user, reservation lifecycle timestamps/reason,
  `reservation_created/consumed/released/returned` movement labels, and refund
  recorded-by/date. Existing migrations 6 and 7 were not changed. Column and enum
  renames preserve records; stock is never updated by this migration.
- Cancellation notes are backfilled from existing order events. Reservation dates
  use transition events, corresponding movements if the event is absent, then
  updatedAt as a documented approximation. The existing refund date is renamed,
  not replaced. For newly classified historical allocations, the cutover command
  records its explicit classification time in consumedAt, with historical context
  retained in inventory.backfilled. Rerunning preserves the entire snapshot.
- Services persist the direct audit fields during the same guarded transitions;
  the safe DTOs and callers use the renamed fields. Reserve decrements, consume
  has zero delta, release/return restore once, and manual refund recording does
  not touch stock. Existing concurrency, cancellation-wins, TTL and permissions
  tests continue to pass.
- The admin panel reads the actual `details.shortages` error body, validates its
  line shape, and preserves all shortage lines when the detail refresh fails.
  React Query retains data for the current order; the detail component is keyed
  by order id so conflicts/dialogs do not leak into another order on navigation.
  Each shortage link now reads “Actualizar inventario”, including its accessible
  name, and retains its new-tab product editor destination.
- Only this branch's task-4 and task-5 reports were removed from the Git index.
  Their physical ignored copies remain byte-equivalent under Git hashing to the
  prior tracked reports. The pre-existing tracked `.superpowers` report was left
  unchanged. Detailed local coordination remains in final-fix-report.md.

RED evidence: the initial interrupted implementer recorded missing schema/DTO
names, cancellation/refund writes and the real-body/CTA UI failure before partial
production changes. Recovery re-demonstrated the failed-refresh UI regression by
temporarily removing the fix. Additional PostgreSQL RED was 5 failures/23 passes:
four historical consumedAt values were null, and a movement-only consumed row
incorrectly used 10:05 updatedAt instead of 10:00 movement time. The added route
navigation test was RED because the first order's shortage appeared under the
second order's heading. All are GREEN in the final runs below.

Commands use the same direct Node runtime and isolated Prisma loader as the
earlier verification section. Node is
`C:/Users/Theodoro/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe`;
API `NODE_OPTIONS` points to `<worktree>/apps/api/.superpowers/task14/runtime.cjs`.
The sandbox blocks Docker/esbuild/junction traversal, so effective gates ran
outside that restriction against disposable PostgreSQL and synthetic values only.

| Final gate | Command from the relevant app | Fresh result |
| --- | --- | --- |
| API unit, including real-DB cutover tests | `node --experimental-vm-modules node_modules/jest/bin/jest.js --config .superpowers/task14/jest.config.cjs --testPathPattern='src/' --runInBand` | 34 suites, 314/314 PASS; 25.095 s. |
| API PostgreSQL E2E including migration upgrade | Same Jest command with `--testPathPattern='test/'` | 8 suites, 79/79 PASS; 139.008 s. |
| Focal migration/backfill | Same Jest config with `src/commands/backfill-order-inventory.spec.ts test/payment-inventory-audit-migration.e2e-spec.ts --runInBand` | 2 suites, 28/28 PASS. |
| API typecheck | `node node_modules/typescript/bin/tsc --noEmit -p .superpowers/task14/tsconfig.json` | PASS exit 0. |
| Shared declarations and API build | `node node_modules/typescript/bin/tsc -p ../../packages/types/tsconfig.json --declaration --emitDeclarationOnly`, then `node node_modules/typescript/bin/tsc -p .superpowers/task14/tsconfig.build.json` | Both PASS exit 0. |
| Admin tests | `node node_modules/vitest/vitest.mjs run --maxWorkers=1 --minWorkers=1 --reporter=dot` | 12 suites, 157/157 PASS, including 89 detail tests. |
| Admin typecheck/build | `node node_modules/typescript/bin/tsc --noEmit -p ../../.superpowers/final-fix/admin-tsconfig.json`, then `node node_modules/vite/bin/vite.js build` | Both PASS; 1,940 modules. |
| Storefront tests | Same Vitest command | 7 suites, 53/53 PASS. |
| Storefront typecheck | `node node_modules/typescript/bin/tsc --noEmit -p ../../.superpowers/final-fix/storefront-tsconfig.json` | PASS exit 0. |
| Storefront build | `node node_modules/next/dist/bin/next build` | PASS; 16/16 routes, compile/type validation/traces complete. |

E2E synthetic environment: `R2_ENDPOINT=http://127.0.0.1:3499`,
`R2_ACCESS_KEY_ID=local-unused`, `R2_SECRET_ACCESS_KEY=local-unused`,
`R2_BUCKET=local-unused`, `R2_PUBLIC_BASE_URL=http://127.0.0.1:3499`.
An earlier attempt used incorrect variable names and failed setup in three
unrelated suites (12 tests); the corrected full 79/79 run is the gate above.
No configuration values were committed. The fresh-schema test applies all eight
migrations; populated upgrade first applies the original seven, inserts all four
reservation statuses plus cancellation/refund/movement history, then applies the
eighth and checks preservation and final names. Its generated clients are isolated
under test-specific temporary directories.

Storefront build reused the authorized local services/specialists fixture at
`http://127.0.0.1:60563` through NEXT_PUBLIC_API_BASE_URL and API_INTERNAL_BASE_URL.
Temporary Next tsconfigPath/one-worker settings were restored, as were the three
original app tsconfigs. The fixture was stopped. Build artifacts are validation
only; no new browser walkthrough or canonical junction parity is claimed for this
wave. The earlier canonical 2 PASS/8 BLOCKED record remains a separate tooling
boundary, not a substitute for these effective gates.

Final source audit found no legacy field/movement references in active production
callers, and `git diff --check` passed. Expected tooling warnings and negative-test
logger output remain visible; temporary font socket retries recovered during the
successful Next build. No remaining functional blocker was observed.
