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
| Task 14 closure commit | Add operational queue metrics, end-to-end assertions, and this closure record. |

## Automated verification

Windows worktree dependency junctions resolve shared TypeScript and Prisma
artifacts from another checkout. Verification therefore used direct Node
binaries, an isolated generated Prisma client, local TypeScript path mappings,
and serialized web-test workers. No shared Prisma client was generated or
overwritten.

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
| 12 | All tests, typechecks, and builds succeed. | Complete gate matrix above. | PASS |

## Invariant and exposure audit

Client/source search for `rawPayload`, `guestAccessTokenHash`, and Wompi secret
names found no production client exposure. The sole `rawPayload` match is a
negative admin test fixture proving unsafe fields are not rendered. Order stock
increments/decrements are confined to `OrderInventoryService`; authenticated
manual adjustment remains in `ProductsService` and writes a
`manual_adjustment` movement with actor and reason. `git diff --check` passed.

The original checkout's unrelated storefront visual edits and `graphify-out`
were excluded from this branch and left untouched. Temporary changes to three
R2-dependent E2E files, `apps/storefront/next.config.mjs`, and the local fake
Wompi were restored or kept ignored; synthetic credentials, generated client,
database fixtures, logs, and build mappings are not release contents.

## Operational concerns retained

- A manual refund record does not call the provider. Operators must complete and
  verify the actual provider refund before storing its reference.
- The local build used synthetic URLs and is validation-only. A deployment
  artifact must be rebuilt with reviewed environment values.
- Tooling warnings listed above are non-functional but should be cleaned up in a
  separate maintenance change; the favicon 404 is likewise pre-existing.
- No production/shared database, Wompi account, deployment, or push was touched.
