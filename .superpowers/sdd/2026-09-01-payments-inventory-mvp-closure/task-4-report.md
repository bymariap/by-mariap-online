# Task 4 — Bloquear intents sin reserva vigente

## Alcance

Implementación limitada a la lectura propietaria segura y a las precondiciones de `PaymentsService.createIntent`. Se conservaron los cambios existentes de Task 3 en los specs y servicios.

## TDD

- RED: los specs preexistentes de Task 4 exigían `findPayableByReference`, estados de reserva y errores estructurados, pero producción todavía llamaba `findByReference`; además el método requerido no existía.
- GREEN: se agregó la lectura segura, se validan orden/pago/reserva antes de llamar a Wompi y se agregaron `ORDER_EXPIRED`/`RESERVATION_INACTIVE` al contrato de errores.
- Se ejecutó una mutación controlada que restauró temporalmente el comportamiento anterior; los tests fallaron verificablemente y la implementación fue restaurada antes de GREEN.

## Cambios

- `OrdersService.findPayableByReference` reutiliza exactamente la comprobación de ownership autenticado/invitado y selecciona solo id, referencia, estado, total, estado de pago y la última reserva.
- `createIntent` requiere orden `pending`, pago `pending`, reserva `active` y `expiresAt` estrictamente posterior a `now`.
- Orden/reserva vencida produce `409 ORDER_EXPIRED`; reserva ausente o inactiva produce `409 RESERVATION_INACTIVE`.
- Ninguna rama de error construye un intent ni invoca `WompiClient.buildIntent`; esta tarea no libera stock.

## Verificación

RED por mutación controlada (se cambió temporalmente `findPayableByReference` por `findByReference`):

```text
node .../jest/bin/jest.js --config apps/api/jest.task4.config.js \\
  apps/api/src/modules/payments/payments.service.spec.ts --runInBand
```

Resultado RED: 11 tests de `createIntent` fallaron (23 tests totales, 12 pasaron), incluyendo `TypeError` por no usar el lector pagable y ausencia de las llamadas esperadas a ese lector. La mutación se revirtió inmediatamente.

GREEN enfocado con mapping local de `@bymariap/types` (`apps/api/jest.task4.config.js`):

```text
node .../jest/bin/jest.js --config apps/api/jest.task4.config.js \\
  apps/api/src/modules/payments/payments.service.spec.ts \\
  apps/api/src/modules/orders/orders.service.spec.ts --runInBand
```

Resultado: `Test Suites: 2 passed, 2 total; Tests: 67 passed, 67 total`.

Typecheck directo con mapping local temporal (`apps/api/tsconfig.task4.json`):

```text
node .../typescript/bin/tsc --noEmit -p apps/api/tsconfig.task4.json
```

Resultado: exit code `0`, sin diagnósticos.

El wrapper `pnpm` también fue intentado, pero quedó bloqueado por `EACCES` al registry durante su verificación de supply-chain; por eso se usaron los binarios locales directos.

`git diff --check`: sin errores de whitespace.

## Concerns

El brief fue leído desde `.superpowers/sdd/2026-09-01-payments-inventory-mvp-closure/task-4-brief.md`. `task-4-report.md` se mantiene tracked como ledger de evidencia del SDD, aunque `.superpowers` está ignorado globalmente. `order-errors.ts` se incluye porque es el contrato central existente para respuestas estructuradas y necesita los dos códigos 409 nuevos; no introduce stock ni lógica adicional.
