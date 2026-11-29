# Plan de implementación: cierre MVP de pagos e inventario

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task. Follow red-green-refactor for every behavior change, preserve the approved invariants, and run each listed focused verification before committing.

**Goal:** Cerrar el MVP de pagos e inventario con reserva formal al crear la orden, vencimiento automático a 30 minutos, conciliación segura de aprobaciones tardías, cancelación administrativa con devolución exacta de stock y registro inmutable del reembolso manual.

**Architecture:** Mantener `OrdersModule` como dueño de la máquina de estado de la orden y concentrar todas las mutaciones de stock en un nuevo `OrderInventoryService`. Toda operación concurrente sobre una orden adquiere el mismo advisory lock transaccional antes de releer y cambiar orden, pago, reserva o inventario. `PaymentsService` conserva la validación criptográfica y la consulta autoritativa a Wompi, pero delega la adquisición, consumo, liberación o devolución de inventario. El scheduler, los comandos administrativos y el webhook reutilizan esas mismas primitivas. Los DTO compartidos exponen únicamente resúmenes seguros a admin y storefront.

**Tech Stack:** NestJS 10, Prisma 6/PostgreSQL, `@nestjs/schedule`, Jest, Supertest/Testcontainers, React/Vite, Next.js 15, TanStack Query, Tailwind, Vitest, Testing Library y pnpm workspaces.

**Spec:** `docs/superpowers/specs/2026-09-01-payments-inventory-mvp-closure-design.md`

**Global Constraints:** `Product.stockQuantity` sigue significando stock vendible. Reservar decrementa; pagar consume con delta cero; liberar o devolver incrementa una sola vez. `payment_review` pertenece a la orden y conserva el pago `approved`. Una cancelación administrativa siempre prevalece ante una aprobación tardía. La asignación desde revisión es all-or-nothing. No se automatiza el reembolso externo ni se agregan reaperturas, pagos parciales, devoluciones parciales o cancelación de órdenes `shipped`/`delivered`. Preservar los cambios preexistentes del worktree —especialmente en pagos y storefront—, usar staging por hunks en archivos solapados y revisar `git diff --cached` antes de cada commit.

---

## Task 1: Formalizar contratos persistentes y compartidos

**Files:**

- Modify: `apps/api/prisma/schema.prisma`
- Create: `apps/api/prisma/migrations/20260901000000_payments_inventory_mvp/migration.sql`
- Modify: `packages/types/src/index.ts`
- Modify: `apps/api/src/modules/orders/orders-contracts.spec.ts`
- Modify: `apps/api/src/modules/orders/dto/list-orders-query.dto.ts`
- Modify: `apps/api/src/modules/orders/orders.service.ts`
- Modify: `apps/api/src/modules/orders/orders.service.spec.ts`

- [ ] **Step 1: Escribir primero pruebas de los nuevos contratos**

Extender `orders-contracts.spec.ts` para tipar y validar fixtures con:

- `OrderStatus`: `expired` y `payment_review`;
- `PaymentStatus`: `expired`, `cancelled`, `refund_pending` y `refunded` además de los estados existentes;
- resumen de reserva con estado y `expiresAt`;
- resumen de cancelación sin payload sensible;
- faltantes con `productId`, `productName`, `required`, `available` y `missing`;
- evidencia segura de reembolso;
- detalle administrativo que nunca contenga `rawPayload`.

Extender la validación de `ListOrdersQueryDto` para aceptar los dos estados nuevos.

Run:

```bash
pnpm --filter @bymariap/api test -- orders-contracts.spec.ts orders.service.spec.ts --runInBand
```

Expected: FAIL porque las uniones y DTO todavía no contienen los estados/resúmenes aprobados.

- [ ] **Step 2: Ampliar las uniones públicas sin filtrar datos internos**

En `packages/types/src/index.ts` agregar:

- `InventoryReservationStatus = "active" | "consumed" | "released" | "returned"`;
- `CancellationSource = "admin" | "provider" | "system"`;
- `InventoryShortageLineDTO`;
- `OrderReservationSummaryDTO`;
- `OrderCancellationSummaryDTO`;
- `PaymentRefundSummaryDTO`;
- los nuevos estados de orden y pago.

Agregar `payment` y `reservation` al `OrderDTO` del comprador para que el storefront pueda distinguir pago, vencimiento y reembolso. Extender `OrderAdminDTO` con `cancellation`, `shortages` y `refund`. Mantener fuera de todos los DTO `guestAccessTokenHash`, `Payment.rawPayload`, firmas y secretos.

- [ ] **Step 3: Crear enums y entidades Prisma**

Formalizar `Payment.status` como enum Prisma y agregar:

- `CancellationSource`;
- `InventoryReservationStatus`;
- `InventoryMovementType`;
- campos de cancelación en `Order`;
- `InventoryReservation` e `InventoryReservationItem`;
- `InventoryMovement` append-only con `idempotencyKey @unique`, `quantity`, `delta`, actor, razón y metadatos;
- `OrderEvent` append-only con `idempotencyKey @unique`, estado anterior/nuevo, tipo, actor y metadatos;
- `PaymentRefund` uno-a-uno con `Payment`, referencia, nota, actor y fecha.

Agregar las relaciones inversas nombradas en `User`, `Product`, `Order`, `OrderItem` y `Payment`. La migración debe crear un índice parcial PostgreSQL que permita como máximo una asignación vigente por orden:

```sql
CREATE UNIQUE INDEX "InventoryReservation_one_live_per_order"
ON "InventoryReservation" ("orderId")
WHERE "status" IN ('active', 'consumed');
```

No incluir backfill de inventario en esta migración estructural; se ejecutará mediante el comando auditado de Task 10.

- [ ] **Step 4: Adaptar inmediatamente los consumidores tipados**

Actualizar los `select/include` y shapings de `OrdersService` para que comprador y administrador devuelvan `payment`, `reservation`, `cancellation`, `shortages` y `refund` con valores reales o `null`/`[]` según corresponda. En esta tarea todavía no se calculan transiciones nuevas: solo se evita introducir campos opcionales temporales o dejar el repositorio sin typecheck. Agregar fixtures de servicio que demuestren la serialización ISO de fechas y la ausencia de campos internos.

- [ ] **Step 5: Regenerar Prisma y poner verdes los contratos**

Run:

```bash
pnpm --filter @bymariap/api prisma:generate
pnpm --filter @bymariap/api test -- orders-contracts.spec.ts --runInBand
pnpm --filter @bymariap/api typecheck
```

Expected: generación, pruebas y typecheck PASS; no dejar consumidores a medio migrar.

- [ ] **Step 6: Commit aislado**

```bash
git add apps/api/prisma packages/types/src/index.ts apps/api/src/modules/orders/orders-contracts.spec.ts apps/api/src/modules/orders/dto/list-orders-query.dto.ts
git add -p apps/api/src/modules/orders/orders.service.ts apps/api/src/modules/orders/orders.service.spec.ts
git diff --cached --check
git commit -m "feat(inventory): add reservation and refund contracts"
```

---

## Task 2: Construir la capa transaccional única de inventario y bloqueo

**Files:**

- Create: `apps/api/src/modules/orders/order-lock.service.ts`
- Create: `apps/api/src/modules/orders/order-lock.service.spec.ts`
- Create: `apps/api/src/modules/orders/order-inventory.service.ts`
- Create: `apps/api/src/modules/orders/order-inventory.service.spec.ts`
- Create: `apps/api/src/modules/orders/order-errors.ts`
- Modify: `apps/api/src/modules/orders/orders.module.ts`

- [ ] **Step 1: Escribir pruebas del bloqueo común**

Probar que `OrderLockService.lock(tx, orderId)` ejecuta un advisory transaction lock con namespace fijo `order` y el ID, y que todos los comandos reciben un `Prisma.TransactionClient` ya abierto. No usar mutex en memoria porque Railway puede ejecutar varias instancias.

Run:

```bash
pnpm --filter @bymariap/api test -- order-lock.service.spec.ts --runInBand
```

Expected: FAIL porque el servicio no existe.

- [ ] **Step 2: Implementar el advisory lock por orden**

Implementar una sola primitiva SQL con `pg_advisory_xact_lock(hashtext('order'), hashtext(orderId))`. El servicio no inicia transacciones ni libera manualmente el lock; PostgreSQL lo libera al terminar la transacción.

- [ ] **Step 3: Escribir la matriz de pruebas de inventario**

En `order-inventory.service.spec.ts` cubrir:

- reserva completa decrementa cada producto y crea reserva/líneas/movimientos;
- cualquier producto insuficiente lanza `409 OUT_OF_STOCK` y la transacción externa revierte todo;
- productos se procesan en orden estable por `productId`;
- consumir `active -> consumed` crea eventos de delta cero y no vuelve a decrementar;
- liberar `active -> released` devuelve cada línea una sola vez;
- devolver `consumed -> returned` devuelve cada línea una sola vez;
- reintentos sobre `released`/`returned` no cambian stock;
- adquisición inmediata completa crea reserva `consumed` sin `expiresAt`;
- adquisición inmediata insuficiente devuelve todas las líneas faltantes y no deja decrementos;
- las claves de idempotencia impiden duplicar movimientos/eventos.

- [ ] **Step 4: Implementar `OrderInventoryService`**

Exponer métodos internos que siempre reciben `tx`:

```ts
reserve(tx, orderId, items, expiresAt)
consumeActive(tx, orderId, causeKey)
releaseActive(tx, orderId, reason, causeKey)
returnConsumed(tx, orderId, reason, actorUserId, causeKey)
tryAcquireConsumed(tx, orderId, items, causeKey)
getShortages(tx, items)
```

Cada decremento debe usar `product.updateMany({ where: { id, stockQuantity: { gte: quantity } }, data: { stockQuantity: { decrement: quantity } } })` y exigir `count === 1`. Cualquier faltante lanza una excepción tipada con todos los faltantes calculados antes de mutar, o aborta la transacción completa si aparece una carrera después del cálculo. Liberación y devolución primero hacen compare-and-set sobre la reserva; solo el actor que cambia el estado incrementa stock.

- [ ] **Step 5: Exportar las primitivas desde `OrdersModule` y verificar**

Registrar/exportar `OrderLockService` y `OrderInventoryService`. Centralizar en `order-errors.ts` las respuestas `{ code, message, details? }` para evitar textos divergentes.

Run:

```bash
pnpm --filter @bymariap/api test -- order-lock.service.spec.ts order-inventory.service.spec.ts --runInBand
pnpm --filter @bymariap/api typecheck
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/modules/orders/order-lock.service.ts apps/api/src/modules/orders/order-lock.service.spec.ts apps/api/src/modules/orders/order-inventory.service.ts apps/api/src/modules/orders/order-inventory.service.spec.ts apps/api/src/modules/orders/order-errors.ts apps/api/src/modules/orders/orders.module.ts
git diff --cached --check
git commit -m "feat(inventory): centralize atomic order allocations"
```

---

## Task 3: Reservar inventario al crear cada orden

**Files:**

- Create: `apps/api/src/modules/orders/reservation-config.ts`
- Create: `apps/api/src/modules/orders/reservation-config.spec.ts`
- Modify: `apps/api/src/modules/orders/orders.service.ts`
- Modify: `apps/api/src/modules/orders/orders.service.spec.ts`
- Modify: `apps/api/.env.example`
- Modify: `apps/api/test/orders-access.e2e-spec.ts`

- [ ] **Step 1: Fijar por prueba el TTL configurable**

Probar que `readReservationTtlMinutes()` usa `ORDER_RESERVATION_TTL_MINUTES=30`, acepta solo enteros positivos y falla al iniciar ante un valor inválido. Agregar el valor aprobado al `.env.example`.

- [ ] **Step 2: Reescribir primero las pruebas unitarias de creación**

Cambiar la expectativa actual de “validar stock y crear orden” por:

- orden, items, pago `pending`, reserva `active`, líneas y movimientos nacen en una sola transacción;
- `expiresAt` se calcula desde un único `now` más 30 minutos;
- el stock se decrementa en la reserva;
- carrito se limpia solo después de reservar todo;
- multi-producto con un faltante responde `409 OUT_OF_STOCK` y no crea orden ni aplica decrementos parciales;
- usuario e invitado conservan las reglas de propiedad existentes.

Run:

```bash
pnpm --filter @bymariap/api test -- reservation-config.spec.ts orders.service.spec.ts --runInBand
```

Expected: FAIL contra el flujo actual que solo consulta stock.

- [ ] **Step 3: Integrar la reserva dentro de `createFromCart`**

Crear primero `Order`, `OrderItem` y `Payment`; llamar `OrderInventoryService.reserve` dentro de la misma transacción y limpiar el carrito al final. Eliminar la validación no atómica previa como fuente de verdad; puede conservarse una lectura para snapshots/mensajes, pero la disponibilidad decisiva es el decremento condicional dentro de la transacción.

- [ ] **Step 4: Probar competencia entre órdenes distintas con PostgreSQL real**

Agregar a `orders-access.e2e-spec.ts` dos solicitudes concurrentes, con carritos distintos, compitiendo por la última unidad. Afirmar:

- exactamente una responde creación exitosa;
- la otra responde `409 OUT_OF_STOCK`;
- queda una sola reserva activa y stock cero;
- no quedan órdenes/reservas parciales del intento perdedor.

Run:

```bash
pnpm --filter @bymariap/api test:e2e -- orders-access.e2e-spec.ts --runInBand
```

Expected: PASS con Docker/Testcontainers disponible.

- [ ] **Step 5: Commit por hunks, preservando cambios previos del entorno**

```bash
git add apps/api/src/modules/orders/reservation-config.ts apps/api/src/modules/orders/reservation-config.spec.ts
git add -p apps/api/src/modules/orders/orders.service.ts apps/api/src/modules/orders/orders.service.spec.ts apps/api/.env.example apps/api/test/orders-access.e2e-spec.ts
git diff --cached --check
git commit -m "feat(orders): reserve stock during checkout"
```

---

## Task 4: Bloquear intentos de pago sin reserva vigente

**Files:**

- Modify: `apps/api/src/modules/payments/payments.service.ts`
- Modify: `apps/api/src/modules/payments/payments.service.spec.ts`
- Modify: `apps/api/src/modules/orders/orders.service.ts`
- Modify: `apps/api/src/modules/orders/orders.service.spec.ts`

- [ ] **Step 1: Escribir pruebas de primer intento y reintento**

Cubrir propiedad válida y todas las precondiciones:

- `pending + payment pending + reservation active + expiresAt > now` construye intent;
- reserva vencida responde `409 ORDER_EXPIRED` y no llama `WompiClient.buildIntent`;
- reserva inexistente/inactiva responde `409 RESERVATION_INACTIVE`;
- pago no `pending` o orden no `pending` se rechaza;
- invitado y usuario siguen pasando por el mismo control de propiedad;
- exactamente el mismo contrato aplica a un reintento.

Run:

```bash
pnpm --filter @bymariap/api test -- payments.service.spec.ts --runInBand
```

Expected: FAIL porque hoy solo se valida `Order.status`.

- [ ] **Step 2: Exponer una lectura pagable segura**

Agregar en `OrdersService` un método de lectura propietaria que seleccione orden, pago y la reserva vigente sin exponerlos crudos. `PaymentsService.createIntent` debe evaluar todas las precondiciones antes de construir el intent. No liberar stock aquí: el scheduler es dueño de la transición de expiración; el intent únicamente niega la redirección.

- [ ] **Step 3: Verificar que Wompi nunca se invoca tras el vencimiento**

Run:

```bash
pnpm --filter @bymariap/api test -- payments.service.spec.ts orders.service.spec.ts --runInBand
pnpm --filter @bymariap/api typecheck
```

Expected: PASS y spy de `buildIntent` sin llamadas en todos los errores.

- [ ] **Step 4: Commit por hunks**

```bash
git add -p apps/api/src/modules/payments/payments.service.ts apps/api/src/modules/payments/payments.service.spec.ts apps/api/src/modules/orders/orders.service.ts apps/api/src/modules/orders/orders.service.spec.ts
git diff --cached --check
git commit -m "fix(payments): require a live inventory reservation"
```

---

## Task 5: Reconciliar todos los estados del webhook Wompi

**Files:**

- Modify: `apps/api/src/modules/payments/payments.service.ts`
- Modify: `apps/api/src/modules/payments/payments.service.spec.ts`
- Modify: `apps/api/test/wompi-webhook.e2e-spec.ts`
- Modify: `apps/api/src/modules/payments/payments.module.ts`

- [ ] **Step 1: Escribir la matriz unitaria de aprobaciones**

Mantener las pruebas de firma, referencia canónica, monto/moneda y `WebhookLog`, y agregar:

- `APPROVED + pending + active`: lock, reserva `consumed`, orden `paid`, pago `approved`, stock sin segundo decremento;
- `APPROVED + expired`: intenta adquisición completa; éxito a `paid`, faltante a `payment_review`;
- `APPROVED + cancelled(provider)`: misma recuperación que expiración;
- `APPROVED + cancelled(admin)`: orden permanece `cancelled`, pago `refund_pending`, stock y reservas intactos;
- webhook aprobado duplicado no vuelve a consumir/adquirir;
- rechazo posterior no degrada `approved`, `refund_pending` ni `refunded`.

- [ ] **Step 2: Escribir la matriz de fallos del proveedor**

Para `DECLINED`, `VOIDED` y `ERROR` sobre una orden `pending`, probar:

- lock por orden;
- cancelación con `cancellationSource=provider` y razón interna correspondiente;
- pago adopta el estado del proveedor;
- reserva pasa `active -> released` y devuelve una vez;
- evento/movimiento tienen clave causal del webhook.

Run:

```bash
pnpm --filter @bymariap/api test -- payments.service.spec.ts --runInBand
```

Expected: FAIL contra el decremento tardío y la recuperación genérica actuales.

- [ ] **Step 3: Implementar el reconciliador bajo el lock común**

Conservar el lock/idempotencia por evento Wompi. Después de resolver la orden por la transacción consultada al proveedor, adquirir además `OrderLockService.lock(db, order.id)`, releer orden+pago+reservas dentro de la misma transacción y ejecutar una rama cerrada por estado/origen. Usar únicamente `OrderInventoryService` para tocar stock.

Marcar `WebhookLog.processedAt` solo después de completar la transición. Cualquier excepción debe dejar el evento reintentable y no persistir cambios parciales.

- [ ] **Step 4: Reemplazar la expectativa E2E de descuento al pagar**

Actualizar `wompi-webhook.e2e-spec.ts` para afirmar que:

- crear la orden ya llevó stock a cero;
- `APPROVED` cambia la reserva a `consumed` sin volver a descontar;
- duplicados concurrentes producen un solo consumo;
- aprobación tardía tras expiración/proveedor prueba ambas ramas de stock;
- aprobación tardía tras cancelación admin deja inventario exacto y pago `refund_pending`.

Run:

```bash
pnpm --filter @bymariap/api test -- payments.service.spec.ts --runInBand
pnpm --filter @bymariap/api test:e2e -- wompi-webhook.e2e-spec.ts --runInBand
```

Expected: PASS.

- [ ] **Step 5: Commit por hunks**

```bash
git add -p apps/api/src/modules/payments/payments.service.ts apps/api/src/modules/payments/payments.service.spec.ts apps/api/test/wompi-webhook.e2e-spec.ts apps/api/src/modules/payments/payments.module.ts
git diff --cached --check
git commit -m "feat(payments): reconcile approved payments with reservations"
```

---

## Task 6: Expirar reservas automáticamente y de forma multi-instancia

**Files:**

- Create: `apps/api/src/modules/orders/order-expiration.service.ts`
- Create: `apps/api/src/modules/orders/order-expiration.service.spec.ts`
- Create: `apps/api/src/modules/orders/order-expiration.job.ts`
- Create: `apps/api/src/modules/orders/order-expiration.job.spec.ts`
- Modify: `apps/api/src/modules/orders/orders.module.ts`
- Modify: `apps/api/src/app.module.ts`
- Modify: `apps/api/package.json`
- Modify: `pnpm-lock.yaml`
- Create: `apps/api/test/order-expiration.e2e-spec.ts`

- [ ] **Step 1: Instalar y registrar el scheduler**

Agregar una versión de `@nestjs/schedule` compatible con Nest 10, registrar `ScheduleModule.forRoot()` una sola vez en `AppModule` y declarar `OrderExpirationJob` en `OrdersModule`.

Run:

```bash
pnpm install
```

Expected: manifest y lockfile consistentes.

- [ ] **Step 2: Escribir pruebas del batch de expiración**

Probar que el servicio:

- reclama solo reservas `active` con `expiresAt <= now` en lotes de 50;
- usa `FOR UPDATE SKIP LOCKED` o claim condicional equivalente;
- adquiere el lock común por orden y relee orden, pago y reserva;
- solo `pending` con pago no aprobado pasa a orden/pago `expired`;
- libera y devuelve una vez;
- registra `reservation_timeout` con actor `system`;
- omite sin mutar una reserva ya consumida/liberada o una orden que cambió;
- retorna conteos `claimed`, `expired`, `released`, `skipped`.

- [ ] **Step 3: Implementar job cada minuto**

`OrderExpirationJob` usa `@Cron(CronExpression.EVERY_MINUTE)`, evita estado global y delega todo a `OrderExpirationService.expireBatch`. Emitir un log estructurado por corrida sin incluir payloads de pago.

- [ ] **Step 4: Probar carreras reales**

En `order-expiration.e2e-spec.ts` cubrir con PostgreSQL:

- dos ejecutores reclaman el mismo lote y solo uno devuelve stock;
- scheduler gana antes de `APPROVED`, luego el webhook recupera con inventario disponible;
- webhook gana antes del scheduler y el scheduler no libera la reserva consumida;
- reserva con vencimiento futuro nunca expira antes del límite.

Run:

```bash
pnpm --filter @bymariap/api test -- order-expiration.service.spec.ts order-expiration.job.spec.ts --runInBand
pnpm --filter @bymariap/api test:e2e -- order-expiration.e2e-spec.ts --runInBand
pnpm --filter @bymariap/api typecheck
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/orders/order-expiration.service.ts apps/api/src/modules/orders/order-expiration.service.spec.ts apps/api/src/modules/orders/order-expiration.job.ts apps/api/src/modules/orders/order-expiration.job.spec.ts apps/api/test/order-expiration.e2e-spec.ts
git add -p apps/api/src/modules/orders/orders.module.ts apps/api/src/app.module.ts apps/api/package.json pnpm-lock.yaml
git diff --cached --check
git commit -m "feat(orders): expire inventory reservations safely"
```

---

## Task 7: Implementar cancelación administrativa idempotente

**Files:**

- Create: `apps/api/src/modules/orders/dto/cancel-order.dto.ts`
- Create: `apps/api/src/modules/orders/dto/cancel-order.dto.spec.ts`
- Modify: `apps/api/src/modules/orders/orders.controller.ts`
- Modify: `apps/api/src/modules/orders/orders.service.ts`
- Modify: `apps/api/src/modules/orders/orders.service.spec.ts`
- Modify: `apps/api/test/orders-admin.e2e-spec.ts`

- [ ] **Step 1: Escribir validaciones del comando**

`CancelOrderDto` acepta únicamente `customer_request`, `stock_issue`, `payment_issue`, `duplicate_order`, `fraud_risk` y `other`. `reasonCode` es obligatorio; `note` se normaliza y es obligatorio/no vacío solo para `other`. Rechazar los motivos internos del sistema.

- [ ] **Step 2: Escribir la matriz de cancelación**

Probar bajo actor autenticado:

- `pending`: orden/pago `cancelled`, reserva liberada y stock devuelto;
- `paid` o `preparing`: orden `cancelled`, pago `refund_pending`, asignación devuelta;
- `payment_review`: orden `cancelled`, pago `refund_pending`, sin movimiento de inventario;
- `shipped`, `delivered`, `expired` o ya `cancelled`: `409 CANCELLATION_NOT_ALLOWED`;
- se guardan origen `admin`, motivo, nota, actor y fecha;
- reintento no devuelve inventario ni genera eventos duplicados.

Run:

```bash
pnpm --filter @bymariap/api test -- cancel-order.dto.spec.ts orders.service.spec.ts --runInBand
```

Expected: FAIL porque el comando no existe.

- [ ] **Step 3: Implementar ruta y servicio bajo lock**

Agregar:

```text
POST /admin/orders/:id/cancel
RequirePermissions("orders:write:cancel")
```

Pasar `CurrentUser.id` al servicio. Dentro de una transacción: lock, relectura, validación, acción exacta de reserva, cambio de pago/orden y `OrderEvent`. Mantener `PATCH /admin/orders/:id/status` limitado a fulfillment normal.

- [ ] **Step 4: Probar autorización y carreras en E2E**

Extender `orders-admin.e2e-spec.ts` con 401/403, `*`, permiso específico, permiso general `orders:write`, y ausencia de permiso. Agregar ambos órdenes de la carrera cancelación/webhook y afirmar convergencia en orden cancelada, pago por reembolsar e inventario devuelto exactamente una vez.

Run:

```bash
pnpm --filter @bymariap/api test:e2e -- orders-admin.e2e-spec.ts --runInBand
```

Expected: PASS.

- [ ] **Step 5: Commit por hunks**

```bash
git add apps/api/src/modules/orders/dto/cancel-order.dto.ts apps/api/src/modules/orders/dto/cancel-order.dto.spec.ts
git add -p apps/api/src/modules/orders/orders.controller.ts apps/api/src/modules/orders/orders.service.ts apps/api/src/modules/orders/orders.service.spec.ts apps/api/test/orders-admin.e2e-spec.ts
git diff --cached --check
git commit -m "feat(orders): add audited administrative cancellation"
```

---

## Task 8: Resolver `payment_review` con asignación all-or-nothing

**Files:**

- Modify: `apps/api/src/modules/orders/orders.controller.ts`
- Modify: `apps/api/src/modules/orders/orders.service.ts`
- Modify: `apps/api/src/modules/orders/orders.service.spec.ts`
- Modify: `apps/api/test/orders-admin.e2e-spec.ts`

- [ ] **Step 1: Escribir pruebas de faltantes múltiples**

Para una orden `payment_review` con dos o más productos insuficientes, afirmar que `allocateInventory`:

- devuelve `409 INVENTORY_SHORTAGE`;
- incluye todas las líneas con requerido, disponible y faltante;
- no decrementa ningún producto;
- no cambia orden `payment_review` ni pago `approved`;
- no crea reserva o movimiento parcial.

También probar estado distinto a `payment_review` como `409 INVALID_ORDER_TRANSITION`.

- [ ] **Step 2: Escribir el reintento exitoso**

Después de modificar stock por el flujo normal de productos, repetir el comando y afirmar:

- decremento completo en orden estable;
- nueva asignación histórica `consumed` sin `expiresAt`;
- orden `paid`, pago todavía `approved`;
- segundo reintento no duplica asignación ni descuento.

- [ ] **Step 3: Implementar el endpoint específico**

Agregar:

```text
POST /admin/orders/:id/allocate-inventory
RequirePermissions("orders:write:status")
```

Dentro del lock común, releer orden/items/pago, calcular todos los faltantes y llamar `tryAcquireConsumed`. Convertir la excepción de dominio al contrato `INVENTORY_SHORTAGE` sin filtrar datos internos.

- [ ] **Step 4: Verificar con unidad y PostgreSQL real**

Run:

```bash
pnpm --filter @bymariap/api test -- orders.service.spec.ts --runInBand
pnpm --filter @bymariap/api test:e2e -- orders-admin.e2e-spec.ts --runInBand
```

Expected: PASS, incluyendo dos faltantes simultáneos y reintento exitoso.

- [ ] **Step 5: Commit**

```bash
git add -p apps/api/src/modules/orders/orders.controller.ts apps/api/src/modules/orders/orders.service.ts apps/api/src/modules/orders/orders.service.spec.ts apps/api/test/orders-admin.e2e-spec.ts
git diff --cached --check
git commit -m "feat(orders): resolve paid orders awaiting inventory"
```

---

## Task 9: Registrar el reembolso externo de forma inmutable

**Files:**

- Create: `apps/api/src/modules/orders/dto/record-refund.dto.ts`
- Create: `apps/api/src/modules/orders/dto/record-refund.dto.spec.ts`
- Modify: `apps/api/src/modules/orders/orders.controller.ts`
- Modify: `apps/api/src/modules/orders/orders.service.ts`
- Modify: `apps/api/src/modules/orders/orders.service.spec.ts`
- Modify: `apps/api/test/orders-admin.e2e-spec.ts`

- [ ] **Step 1: Escribir pruebas del DTO y precondiciones**

Exigir `refundReference` normalizada y no vacía; `note` opcional. Probar:

- solo orden `cancelled` + pago `refund_pending` puede registrar;
- cualquier otro pago responde `409 REFUND_NOT_PENDING`;
- evidencia existente responde `409 REFUND_ALREADY_RECORDED`;
- no se acepta ni persiste archivo adjunto.

- [ ] **Step 2: Escribir el resultado inmutable**

Afirmar que una transacción bajo lock:

- crea una sola `PaymentRefund` con referencia, nota, actor y fecha del servidor;
- cambia pago a `refunded`;
- conserva orden `cancelled`;
- no consulta ni modifica productos/reservas;
- registra `OrderEvent` sin datos sensibles.

- [ ] **Step 3: Implementar ruta protegida**

Agregar:

```text
POST /admin/orders/:id/refund
RequirePermissions("orders:write:refund")
```

No crear rutas de edición o eliminación para `PaymentRefund`.

- [ ] **Step 4: Probar permiso e idempotencia en E2E**

Cubrir 403 para finance sin permiso, éxito con permiso específico/general/`*`, referencia obligatoria y segundo registro rechazado sin nueva fila.

Run:

```bash
pnpm --filter @bymariap/api test -- record-refund.dto.spec.ts orders.service.spec.ts --runInBand
pnpm --filter @bymariap/api test:e2e -- orders-admin.e2e-spec.ts --runInBand
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/orders/dto/record-refund.dto.ts apps/api/src/modules/orders/dto/record-refund.dto.spec.ts
git add -p apps/api/src/modules/orders/orders.controller.ts apps/api/src/modules/orders/orders.service.ts apps/api/src/modules/orders/orders.service.spec.ts apps/api/test/orders-admin.e2e-spec.ts
git diff --cached --check
git commit -m "feat(payments): record completed manual refunds"
```

---

## Task 10: Auditar ajustes manuales, permisos y migración histórica

**Files:**

- Modify: `apps/api/src/modules/products/products.controller.ts`
- Modify: `apps/api/src/modules/products/products.service.ts`
- Modify: `apps/api/src/modules/products/products.service.spec.ts`
- Modify: `apps/api/prisma/seed.ts`
- Create: `apps/api/src/commands/backfill-order-inventory.ts`
- Create: `apps/api/src/commands/backfill-order-inventory.spec.ts`
- Modify: `apps/api/package.json`
- Create: `docs/runbooks/payments-inventory-cutover.md`

- [ ] **Step 1: Escribir prueba de ajuste manual auditado**

Cuando `PATCH /admin/products/:id` cambia `stockQuantity`, probar que el servicio:

- bloquea/relee el producto dentro de la transacción;
- actualiza el valor absoluto solicitado;
- registra `manual_adjustment` con `delta = nuevo - anterior`, cantidad absoluta, actor y razón;
- no crea movimiento si el valor no cambia;
- conserva intacto el resto del update de producto.

Modificar el controlador para pasar `CurrentUser.id`; el permiso sigue siendo `products:write`.

- [ ] **Step 2: Sembrar permisos con la semántica aprobada**

Agregar `orders:write:cancel` y `orders:write:refund` a `PERMISSIONS`. Mantener:

- admin con `*`;
- finance con `orders:read` y `orders:write:status`;
- finance sin cancelación/reembolso automáticos.

Agregar/actualizar pruebas del guard o E2E para confirmar que `orders:write` satisface `orders:write:*`, igual que la UI administrativa.

- [ ] **Step 3: Escribir pruebas del backfill idempotente**

El comando debe aceptar `--dry-run` y `--apply`, producir conteos auditables y ser seguro al reejecutarse. Cubrir:

- `paid`, `preparing`, `shipped`, `delivered`: crea asignación histórica `consumed` y líneas sin tocar stock;
- `pending` anterior al TTL: pasa a `expired` sin incrementar stock;
- `pending` dentro del TTL: intenta reserva completa basada en `createdAt`; si falta algo, pasa a `expired` sin decremento parcial;
- `cancelled`: no inventa reserva ni movimiento;
- órdenes ya migradas se omiten;
- dry-run no persiste nada.

- [ ] **Step 4: Implementar el comando de corte**

Crear un entrypoint compilable bajo `src/commands` que instancie Prisma, use las mismas primitivas/invariantes y termine con código distinto de cero ante cualquier orden no clasificable. Agregar scripts:

```json
"inventory:backfill:dry-run": "node dist/src/commands/backfill-order-inventory.js --dry-run",
"inventory:backfill": "node dist/src/commands/backfill-order-inventory.js --apply"
```

El runbook debe fijar este orden: respaldo/ventana de mantenimiento, migración Prisma, dry-run, revisión de conteos, apply, segunda ejecución idempotente, consultas de reconciliación, despliegue de API, verificación y rollback operativo. La API nueva no se habilita antes del apply exitoso.

- [ ] **Step 5: Verificar**

Run:

```bash
pnpm --filter @bymariap/api test -- products.service.spec.ts backfill-order-inventory.spec.ts --runInBand
pnpm --filter @bymariap/api typecheck
pnpm --filter @bymariap/api build
```

Expected: PASS y el comando aparece en `dist/src/commands`.

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/commands docs/runbooks/payments-inventory-cutover.md
git add -p apps/api/src/modules/products/products.controller.ts apps/api/src/modules/products/products.service.ts apps/api/src/modules/products/products.service.spec.ts apps/api/prisma/seed.ts apps/api/package.json
git diff --cached --check
git commit -m "feat(inventory): audit adjustments and backfill orders"
```

---

## Task 11: Exponer contratos administrativos completos y coherentes

**Files:**

- Modify: `apps/api/src/modules/orders/orders.service.ts`
- Modify: `apps/api/src/modules/orders/orders.service.spec.ts`
- Modify: `apps/api/src/modules/orders/orders-contracts.spec.ts`
- Modify: `apps/admin/src/features/orders/api.ts`
- Modify: `apps/admin/src/features/orders/api.test.ts`
- Create: `apps/admin/src/lib/permissions.ts`
- Create: `apps/admin/src/lib/permissions.test.ts`

- [ ] **Step 1: Escribir pruebas de shaping seguro**

El detalle admin debe exponer:

- estado de orden/pago;
- reserva vigente o última relevante y vencimiento;
- cancelación estructurada;
- todos los faltantes actuales cuando está en `payment_review`;
- evidencia final de reembolso;
- `allowedNextStatuses` solo para fulfillment (`paid -> preparing -> shipped -> delivered`).

No exponer payload Wompi, hashes o claves de idempotencia. Lista y filtros deben aceptar `expired` y `payment_review`.

- [ ] **Step 2: Extender el cliente admin con comandos explícitos**

Agregar a `ordersApi`:

```ts
allocateInventory(id)
cancel(id, { reasonCode, note })
recordRefund(id, { refundReference, note })
```

Probar método, URL, body y propagación del error estructurado con faltantes.

- [ ] **Step 3: Centralizar permisos con la misma regla del backend**

Crear `hasPermission(owned, required)` para que `*`, coincidencia exacta y permiso general `resource:action` satisfagan uno específico `resource:action:scope`. Reemplazar evaluaciones locales de pedidos por este helper en las tareas UI posteriores.

Run:

```bash
pnpm --filter @bymariap/api test -- orders.service.spec.ts orders-contracts.spec.ts --runInBand
pnpm --filter @bymariap/admin test -- api.test.ts permissions.test.ts
pnpm --filter @bymariap/admin typecheck
```

Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add apps/admin/src/lib/permissions.ts apps/admin/src/lib/permissions.test.ts
git add -p apps/api/src/modules/orders/orders.service.ts apps/api/src/modules/orders/orders.service.spec.ts apps/api/src/modules/orders/orders-contracts.spec.ts apps/admin/src/features/orders/api.ts apps/admin/src/features/orders/api.test.ts
git diff --cached --check
git commit -m "feat(admin): expose payment inventory commands safely"
```

---

## Task 12: Completar la experiencia administrativa

**Files:**

- Modify: `apps/admin/src/features/orders/order-status-badge.tsx`
- Modify: `apps/admin/src/features/orders/order-progress.tsx`
- Modify: `apps/admin/src/features/orders/orders-page.tsx`
- Modify: `apps/admin/src/features/orders/orders-page.test.tsx`
- Modify: `apps/admin/src/features/orders/order-detail-page.tsx`
- Modify: `apps/admin/src/features/orders/order-detail-page.test.tsx`
- Create: `apps/admin/src/features/orders/cancel-order-dialog.tsx`
- Create: `apps/admin/src/features/orders/cancel-order-dialog.test.tsx`
- Create: `apps/admin/src/features/orders/refund-dialog.tsx`
- Create: `apps/admin/src/features/orders/refund-dialog.test.tsx`

- [ ] **Step 1: Escribir primero pruebas de estados y permisos**

Cubrir etiquetas legibles para `expired`, `payment_review`, `refund_pending` y `refunded`, y botones según:

- `pending`: cancelar con `orders:write:cancel`;
- `payment_review`: asignar con `orders:write:status` y cancelar con `orders:write:cancel`;
- `paid`: preparar o cancelar;
- `preparing`: enviar o cancelar;
- `shipped`: entregar, sin cancelar;
- `cancelled + refund_pending`: registrar reembolso con `orders:write:refund`;
- `delivered`, `expired` y cancelada sin reembolso pendiente: sin acción.

Repetir casos con permiso específico, `orders:write`, `*` y solo lectura.

- [ ] **Step 2: Construir el panel de faltantes múltiples**

Mostrar simultáneamente todas las líneas devueltas por API. Cada una incluye nombre, requerido, disponible, faltante y enlace:

```text
/products/:productId
target="_blank"
rel="noreferrer"
```

El CTA inicial dice “Asignar inventario y continuar”; después de un `INVENTORY_SHORTAGE`, “Volver a verificar y continuar”. No aplicar optimismo sobre stock u orden; refetch tras cada mutación.

- [ ] **Step 3: Implementar diálogo de cancelación**

Usar los controles UI existentes. Mostrar los seis motivos en español, exigir nota para `other`, deshabilitar durante envío y presentar `CANCELLATION_NOT_ALLOWED`/409 como estado desactualizado con refetch. No usar letras sueltas como etiquetas de elección.

- [ ] **Step 4: Implementar diálogo de reembolso**

Exigir referencia, permitir nota, no mostrar upload, deshabilitar al enviar y manejar `REFUND_NOT_PENDING`/`REFUND_ALREADY_RECORDED` con recarga del detalle.

- [ ] **Step 5: Actualizar listado, progreso y accesibilidad**

Agregar filtros/badges de estados nuevos, copy que no confunda `payment_review` con pago fallido, `aria-live` para mutaciones, foco inicial/cierre correcto de diálogos y touch targets existentes. Conservar tabla desktop y tarjetas móviles.

Run:

```bash
pnpm --filter @bymariap/admin test -- orders-page.test.tsx order-detail-page.test.tsx cancel-order-dialog.test.tsx refund-dialog.test.tsx
pnpm --filter @bymariap/admin typecheck
pnpm --filter @bymariap/admin build
```

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/admin/src/features/orders/cancel-order-dialog.tsx apps/admin/src/features/orders/cancel-order-dialog.test.tsx apps/admin/src/features/orders/refund-dialog.tsx apps/admin/src/features/orders/refund-dialog.test.tsx
git add -p apps/admin/src/features/orders/order-status-badge.tsx apps/admin/src/features/orders/order-progress.tsx apps/admin/src/features/orders/orders-page.tsx apps/admin/src/features/orders/orders-page.test.tsx apps/admin/src/features/orders/order-detail-page.tsx apps/admin/src/features/orders/order-detail-page.test.tsx
git diff --cached --check
git commit -m "feat(admin): manage inventory review cancellation and refunds"
```

---

## Task 13: Completar mensajes y reintentos del storefront

**Files:**

- Modify: `apps/storefront/src/app/checkout/page.tsx`
- Modify: `apps/storefront/src/app/checkout/page.test.tsx`
- Modify: `apps/storefront/src/app/checkout/confirmacion/page.tsx`
- Modify: `apps/storefront/src/app/checkout/confirmacion/page.test.tsx`
- Modify: `apps/storefront/src/app/mi-cuenta/pedidos/page.tsx`
- Modify: `apps/storefront/src/app/mi-cuenta/pedidos/[id]/page.tsx`
- Modify: `apps/storefront/src/components/order-status-pill.tsx`

- [ ] **Step 1: Escribir pruebas del checkout vencido y sin stock**

Probar que:

- `ORDER_EXPIRED` nunca construye ni ejecuta redirección a Wompi;
- elimina la opción de reintentar esa referencia y ofrece volver al carrito/productos;
- `OUT_OF_STOCK` solicita revisar el carrito;
- un error temporal conserva referencia y permite volver a consultar;
- solo `pending` con intent válido puede abrir Wompi.

- [ ] **Step 2: Escribir pruebas de confirmación por orden y pago**

La confirmación/historial debe distinguir:

- `pending`: pago pendiente, polling activo;
- `expired`: orden vencida, sin reintento ni icono de pago fallido genérico;
- `payment_review + approved`: “Pago recibido, pedido en revisión”;
- `cancelled + refund_pending`: “Orden cancelada; reembolso en proceso”;
- `cancelled + refunded`: “Reembolso registrado”;
- `paid/preparing/shipped/delivered`: compra confirmada.

El polling se detiene al salir de `pending`.

- [ ] **Step 3: Implementar estados sin perder recuperación existente**

Consumir el nuevo `OrderDTO.payment` y `reservation`; mantener la propiedad por cookie/usuario y los fallbacks seguros 404. No mostrar mensajes de “pago no completado” para `payment_review` ni `refund_pending`.

- [ ] **Step 4: Actualizar pill e historial de cuenta**

Agregar los estados nuevos al componente y a cualquier mapa exhaustivo. Verificar que la cuenta muestra por separado estado de orden y pago cuando aplica.

Run:

```bash
pnpm --filter @bymariap/storefront test -- page.test.tsx
pnpm --filter @bymariap/storefront typecheck
pnpm --filter @bymariap/storefront build
```

Expected: PASS. Confirmar en las pruebas que el mock de redirección Wompi tiene cero llamadas tras `ORDER_EXPIRED`.

- [ ] **Step 5: Commit por hunks para preservar trabajo previo**

```bash
git add -p apps/storefront/src/app/checkout/page.tsx apps/storefront/src/app/checkout/page.test.tsx apps/storefront/src/app/checkout/confirmacion/page.tsx apps/storefront/src/app/checkout/confirmacion/page.test.tsx apps/storefront/src/app/mi-cuenta/pedidos/page.tsx apps/storefront/src/app/mi-cuenta/pedidos/[id]/page.tsx apps/storefront/src/components/order-status-pill.tsx
git diff --cached --check
git commit -m "feat(storefront): explain expiration review and refunds"
```

---

## Task 14: Observabilidad, validación integral y cierre del MVP

**Files:**

- Create: `apps/api/src/modules/orders/order-operations-metrics.service.ts`
- Create: `apps/api/src/modules/orders/order-operations-metrics.service.spec.ts`
- Modify: `apps/api/src/modules/orders/order-expiration.job.ts`
- Modify: `apps/api/src/modules/orders/orders.module.ts`
- Modify: `apps/api/.env.example`
- Modify: `README.md`
- Modify only if verification finds a defect: files changed in Tasks 1–13

- [ ] **Step 1: Emitir métricas operativas mínimas**

Crear un snapshot consultable internamente con:

- reservas activas y vencidas aún no procesadas;
- órdenes `payment_review`;
- pagos `refund_pending`;
- antigüedad máxima de `payment_review` y `refund_pending`.

El job registra el snapshot de forma estructurada después de cada batch y usa `Logger.warn` cuando la antigüedad supera `ORDER_OPERATIONS_ALERT_AGE_MINUTES` (documentar default operativo 60). No incorporar un endpoint público ni datos personales.

- [ ] **Step 2: Ejecutar toda la verificación automatizada**

Run:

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

Expected: todos los comandos exit 0. Si Docker/Testcontainers no está disponible, no declarar E2E completos: registrar el comando, error exacto y el resto de evidencia verde.

- [ ] **Step 3: Verificar el flujo completo en aplicación**

Con una base desechable y Wompi simulado/entorno sandbox:

1. crear orden reserva stock y muestra vencimiento;
2. intent activo redirige y uno vencido no redirige;
3. aprobación consume sin segundo decremento;
4. scheduler y cancelación devuelven una vez;
5. aprobación tardía tras proveedor recupera o entra a revisión;
6. revisión muestra todos los faltantes y continúa tras reponer;
7. cancelación admin prevalece sobre aprobación tardía;
8. registrar reembolso exige referencia y no toca stock;
9. permisos general, específicos y `*` coinciden entre API y UI.

- [ ] **Step 4: Revisar admin en desktop y móvil**

Inspeccionar aproximadamente 1440 px y 390 px: listado, detalle, panel de faltantes, ambos diálogos, foco, teclado, contraste, wrapping, ausencia de overflow y enlaces de producto en pestaña nueva. Revisar checkout/confirmación en ambos tamaños.

- [ ] **Step 5: Auditar invariantes y exposición**

Run:

```bash
rg -n "rawPayload|guestAccessTokenHash|WOMPI_.*SECRET" apps/admin apps/storefront packages/types/src
rg -n "stockQuantity.*(increment|decrement)|increment.*stockQuantity|decrement.*stockQuantity" apps/api/src/modules
git diff --check
git status --short
```

Expected: ningún secreto/campo interno en clientes; todos los cambios de stock de órdenes pasan por `OrderInventoryService`; el ajuste manual pasa por `ProductsService`; no hay whitespace errors; cambios ajenos permanecen sin sobrescribirse.

- [ ] **Step 6: Ensayar el cutover sin aplicar producción**

En una copia de datos: ejecutar migración, build, `inventory:backfill:dry-run`, `inventory:backfill`, segunda ejecución idempotente y consultas del runbook. Comparar cantidades de órdenes por estado, reservas históricas y stock antes/después. No ejecutar el corte productivo sin autorización separada del usuario.

- [ ] **Step 7: Commit final solo si esta tarea agregó observabilidad o correcciones**

```bash
git add apps/api/src/modules/orders/order-operations-metrics.service.ts apps/api/src/modules/orders/order-operations-metrics.service.spec.ts
git add -p apps/api/src/modules/orders/order-expiration.job.ts apps/api/src/modules/orders/orders.module.ts apps/api/.env.example README.md
git diff --cached --check
git commit -m "chore(orders): add operational payment inventory checks"
```

---

## Evidencia obligatoria de cierre

El handoff final debe incluir:

- commits creados y alcance de cada uno;
- comandos exactos de pruebas, typechecks y builds con su resultado;
- resultado E2E PostgreSQL o bloqueo ambiental exacto;
- resumen del dry-run/apply idempotente del backfill en entorno de ensayo;
- verificación de las doce condiciones de aceptación del Spec;
- conteos de reservas vencidas, `payment_review` y `refund_pending` del entorno probado;
- confirmación explícita de que ningún intent vencido llegó a Wompi;
- confirmación de inventario exactamente una vez en carreras webhook/scheduler/cancelación;
- lista de cambios preexistentes del usuario preservados y no incluidos accidentalmente.

## Opciones de ejecución

1. **Subagent-Driven (recomendado):** ejecutar este plan en la sesión actual con `superpowers:subagent-driven-development`, una tarea a la vez y revisión entre tareas.
2. **Inline Execution:** ejecutar este plan en la sesión actual con `superpowers:executing-plans`, manteniendo los checkpoints y commits definidos arriba.
