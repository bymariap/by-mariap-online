# Task 5 — Conciliación de webhooks Wompi

## Resultado y alcance

- Estado: implementado y verificado.
- Base: `1aaa5d3a5c475156778e3e19570b397601028cfe`.
- Commit de implementación: `2ddc20e4418657b82259470cbb1ed61b37aee50c`.
- Mensaje: `feat(payments): reconcile approved payments with reservations`.
- Worktree exclusivo: `C:\Users\Theodoro\Documents\by-mariap-online\.worktrees\payments-inventory-mvp`.
- Archivos de código: `payments.service.ts`, `payments.service.spec.ts`, `wompi-webhook.e2e-spec.ts`.
- Se conservaron las guardas de intent de Task 4 y la compatibilidad de checkout/webhook de Task 3.
- Sin deploy, push, llamadas reales a Wompi ni migraciones de una base compartida.

## Implementación

El webhook conserva firma, resolución del id firmado mediante Wompi, referencia canónica del proveedor, validación de monto y moneda, advisory lock del evento y `WebhookLog`. Después de resolver el id de orden, toma el `OrderLockService` común y relee orden, pago, items y reservas en la misma transacción.

Matriz implementada:

| Entrada | Resultado |
| --- | --- |
| `APPROVED`, orden `pending`, reserva `active` | `consumeActive`, orden `paid`, pago `approved`; sin segundo decremento |
| `APPROVED`, orden `expired` | Adquisición completa; `paid` si alcanza, `payment_review` si falta; pago `approved` |
| `APPROVED`, orden `cancelled/provider` | Misma adquisición completa que expiración |
| `APPROVED`, orden `cancelled/admin` | Orden/inventario intactos y pago `refund_pending` |
| Pago ya `approved`, incluido orden `payment_review` | No vuelve a consumir ni adquirir, incluso si luego aparece stock |
| Pago `refund_pending` o `refunded` | Aprobaciones/rechazos posteriores no lo degradan |
| `DECLINED`, `VOIDED`, `ERROR` sobre `pending` no liquidado | Cancelación `provider`, razón `Payment declined/voided/error`, `cancelledAt`; pago correspondiente y liberación una vez |
| `APPROVED`, `pending` sin reserva activa | `payment_review`, sin adquisición implícita |

Todo cambio de stock sigue exclusivamente en `OrderInventoryService`. Los movimientos y eventos de inventario reciben `webhook:wompi:<checksum>` como clave causal. `processedAt` solo se marca después de terminar la transición.

### Atomicidad multítem

`tryAcquireConsumed` prelee faltantes, pero sus CAS por producto todavía pueden perder una carrera después de un decremento previo. No se modificó su contrato. La adquisición tardía queda dentro de un savepoint:

1. `SAVEPOINT wompi_inventory_acquisition`.
2. Se invoca `tryAcquireConsumed` con todas las líneas de la orden.
3. Solo un `OrderInventoryError` con código `OUT_OF_STOCK` se trata como falta recuperable.
4. Antes de persistir `payment_review`, `ROLLBACK TO SAVEPOINT` revierte todos los efectos de esa adquisición.
5. Se libera el savepoint y se persiste el estado final.

Los demás errores se propagan: la transacción exterior revierte orden, pago, reservas, movimientos y log, permitiendo reintentar el mismo evento.

### PaymentsModule

No se hicieron cambios cosméticos en `payments.module.ts`: la integración exacta ya existe desde Task 3. Importa `OrdersModule`, que exporta `OrdersService`, `OrderLockService` y `OrderInventoryService`; `PaymentsService` ya recibía las cinco dependencias. El E2E inicia `AppModule` real y resuelve esos servicios correctamente.

## Entorno y comandos reproducibles

Todos los comandos siguientes se ejecutaron desde `apps/api` del worktree usando Node/Jest/TypeScript ya instalados. El junction de `@bymariap/types` sigue apuntando al checkout principal; las verificaciones apuntaron al source de contratos del worktree. No se alteró ese junction ni se reportó como un fallo de contratos.

Configuración temporal `jest.task5.config.cjs` usada y eliminada antes del commit:

```javascript
module.exports = {
  rootDir: __dirname,
  testEnvironment: 'node',
  testRegex: '(src/.*\\.spec\\.ts|test/.*\\.e2e-spec\\.ts)$',
  testTimeout: 120000,
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^@bymariap/types$': '<rootDir>/../../packages/types/src/index.ts',
  },
  transform: {
    '^.+\\.tsx?$': ['ts-jest', {
      tsconfig: {
        ...require('./tsconfig.json').compilerOptions,
        paths: { '@/*': ['src/*'], '@bymariap/types': ['../../packages/types/src/index.ts'] },
      },
    }],
  },
};
```

Configuración temporal `tsconfig.task5.json`, también eliminada:

```json
{
  "extends": "./tsconfig.json",
  "compilerOptions": {
    "paths": {
      "@/*": ["src/*"],
      "@bymariap/types": ["../../packages/types/src/index.ts"]
    }
  }
}
```

## RED observado

### Matriz unitaria

```powershell
& 'C:\Users\Theodoro\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' ./node_modules/jest/bin/jest.js --config ./jest.task5.config.cjs src/modules/payments/payments.service.spec.ts --runInBand
```

Antes de implementar: **15 failed, 23 passed, 38 total**. Fallos por ausencia de adquisición tardía, metadata de cancelación del proveedor, protección `refund_pending/refunded`, savepoint y relectura del pago; no errores de compilación. La prueba adicional de `pending` sin reserva se ejecutó con `--testNamePattern 'without an active pending reservation'` y falló porque no había transición a `payment_review` (**1 failed, 38 skipped**).

### Matriz PostgreSQL

```powershell
$env:PATH = 'C:\Users\Theodoro\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin;' + $env:PATH
$env:npm_config_manage_package_manager_versions = 'false'
& 'C:\Users\Theodoro\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.task5.config.cjs test/wompi-webhook.e2e-spec.ts --runInBand
```

Resultado contra implementación anterior: **10 failed, 3 passed, 13 total**. Testcontainers inició PostgreSQL 16 y aplicó las seis migraciones. Expirados seguían `expired`, cancelados del proveedor seguían `cancelled`, admin quedaba con pago `approved`, y faltaban los datos de cancelación del proveedor. Un primer intento del fixture tenía `categoryId` donde el modelo usa relación muchos-a-muchos; se corrigió únicamente el fixture antes de obtener este RED conductual.

### Mutation check del rollback real

Se retiró temporalmente solo la línea `ROLLBACK TO SAVEPOINT`, manteniendo la adquisición y la captura de `OUT_OF_STOCK`, y se ejecutó el comando E2E anterior con:

```text
--testNamePattern 'second product loses its CAS'
```

Resultado: **1 failed, 12 skipped**; la primera línea quedó con `stockQuantity: 0` donde se esperaba `1`. La prueba comprobó primero que esa línea había sido decrementada dentro de la transacción y luego forzó la pérdida del CAS de la segunda. El rollback fue restaurado inmediatamente antes de la verificación final.

## GREEN final

### Unitarias ampliadas

```powershell
& 'C:\Users\Theodoro\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' ./node_modules/jest/bin/jest.js --config ./jest.task5.config.cjs src/modules/orders/reservation-config.spec.ts src/modules/orders/order-lock.service.spec.ts src/modules/orders/order-inventory.service.spec.ts src/modules/orders/orders.service.spec.ts src/modules/payments/payments.service.spec.ts src/modules/payments/wompi.crypto.spec.ts src/modules/payments/wompi.client.spec.ts --runInBand
```

Resultado fresco: **7 suites passed, 106 tests passed, exit 0**. La suite enfocada de `payments.service.spec.ts` pasó **39/39**.

### E2E ampliado en PostgreSQL real

Con el mismo entorno y comando PostgreSQL mostrado arriba, agregando `test/orders-access.e2e-spec.ts`:

```powershell
& 'C:\Users\Theodoro\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.task5.config.cjs test/wompi-webhook.e2e-spec.ts test/orders-access.e2e-spec.ts --runInBand
```

Resultado fresco: **2 suites passed, 22 tests passed, exit 0**. Los **13** casos webhook pasaron, incluidos:

- Checkout deja stock cero antes del pago; aprobar consume una vez pese a duplicados concurrentes.
- Las tres fallas del proveedor restauran una sola vez y dejan evento/movimiento con clave causal.
- Aprobación tardía tras expiración y cancelación del proveedor, con y sin disponibilidad.
- Replay con checksum diferente no vuelve a adquirir para un pago aprobado en `payment_review`, incluso después de reponer stock.
- Cancelación administrativa conserva exactamente reservas/stock y protege los estados de reembolso.
- Carrera CAS multítem: la primera línea vale `0` al fallar la segunda, pero queda `1` tras rollback; segunda línea queda `0` por el decremento competidor confirmado fuera de la transacción. Sin nueva reserva ni movimiento/evento de adquisición parcial.
- Error inesperado después de consumir: HTTP 500, orden/pago/reserva intactos, log ausente y cero movimientos de consumo; el mismo webhook reintentado termina en `paid` y un único consumo.

La carrera usa lecturas y escrituras reales de PostgreSQL con una barrera en la lectura de faltantes; no usa sleeps ni simula el CAS o el rollback. Se deja ejecutar el servicio de inventario real.

### Typecheck y Git

```powershell
& 'C:\Users\Theodoro\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' ./node_modules/typescript/bin/tsc --noEmit -p tsconfig.task5.json
```

Resultado fresco: **exit 0, sin diagnósticos**.

`git diff --check` y `git diff --cached --check`: **exit 0**. Se prepararon por hunks únicamente los tres archivos del alcance mediante `git add -p`, y se creó el commit solicitado después de toda la verificación. Este reporte se registra por separado para poder citar el hash completo del commit de implementación.

## Concerns

1. El savepoint es necesario mientras `tryAcquireConsumed` pueda lanzar después de decrementos parciales. No se debe sustituir por un `catch OUT_OF_STOCK` sin rollback; el mutation check protege específicamente ese riesgo.
2. `approved + payment_review` permanece estable frente a webhooks posteriores; la decisión administrativa de recuperación queda fuera de Task 5.
3. Los tests de expiración/cancelación administrativa preparan esos estados en una transacción local con lock e inventario reales; no afirman implementar los endpoints/job de tareas posteriores.
4. Prisma emite el warning preexistente sobre `package.json#prisma`; Nest registra el error intencional del caso HTTP 500. Ninguno es un fallo de verificación.
5. Se reutilizaron binarios instalados y mappings temporales locales. Los contenedores se detienen en el cleanup de cada suite; no se accedió a una base compartida ni se cambió configuración permanente.

## Fix round 1/5 — Solapamiento verificable de duplicados APPROVED

Commit separado del refuerzo: `174ee7c82355f0062bd2b01e8a8f411c3087e78e` — `test(payments): prove overlapping approved webhook deliveries`.

### Evaluación y cambio acotado

La inspección de la base `46d9031` confirmó que las dos entregas iniciales del caso principal ya se enviaban en `Promise.all`; la entrega secuencial era un tercer replay posterior. Se conserva ese envío concurrente y se refuerza la evidencia de solapamiento, además de las aserciones de unicidad que faltaban.

- Una transacción de prueba adquiere el advisory lock Wompi del checksum antes de enviar las solicitudes HTTP.
- Ambas solicitudes se inician juntas mediante `Promise.all`.
- La prueba consulta `pg_locks` hasta observar exactamente dos solicitudes esperando el mismo lock; recién entonces lo libera y verifica ambas respuestas HTTP 201. El polling comprueba estado real, no supone concurrencia después de un sleep fijo.
- La barrera se libera en `finally`, incluso si falla la condición.
- Se preservan stock exacto `0`, orden `paid`, pago `approved` y un movimiento `consume`; se añaden conteos explícitos de una única reserva total, una única reserva `consumed` y un único evento `inventory.consumed` después del replay.

El único archivo de implementación modificado en este fix es el spec E2E. `payments.service.ts` quedó idéntico a la base después de restaurar la mutación; `payments.module.ts` no se tocó. El Minor de ruido permanece fuera de alcance.

### Comando E2E enfocado y RED por mutación

Desde `apps/api`, se recrearon las mismas configuraciones temporales con mapping local de contratos documentadas arriba:

```powershell
$env:PATH = 'C:\Users\Theodoro\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin;' + $env:PATH
$env:npm_config_manage_package_manager_versions = 'false'
& 'C:\Users\Theodoro\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.task5.config.cjs test/wompi-webhook.e2e-spec.ts --runInBand --testNamePattern 'reserves at checkout and consumes APPROVED'
```

Primera ejecución con protección: **1 passed, 12 skipped, exit 0** contra PostgreSQL 16 real, observando las dos entregas bloqueadas.

Mutation check: se sustituyó temporalmente solo la llamada SQL de producción `pg_advisory_xact_lock` por `json_build_array`, manteniendo el resto del flujo y los parámetros. Se repitió exactamente el mismo comando.

RED observado: **1 failed, 12 skipped, exit 1**:

```text
Expected 2 concurrent Wompi deliveries waiting on the event lock; observed 0
```

También se reprodujo una colisión real de la restricción única `WebhookLog(provider,eventKey)` al crear el log sin serialización. No fue un error de setup: PostgreSQL inició, las seis migraciones se aplicaron y la prueba llegó a ambas solicitudes HTTP. La mutación se restauró antes del GREEN final y no está incluida en ningún commit.

### GREEN final fresco

Matriz webhook completa, con el mismo entorno anterior:

```powershell
& 'C:\Users\Theodoro\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' --experimental-vm-modules ./node_modules/jest/bin/jest.js --config ./jest.task5.config.cjs test/wompi-webhook.e2e-spec.ts --runInBand
```

Resultado: **13 passed, 13 total, exit 0** sobre PostgreSQL 16/Testcontainers real. El caso principal reforzado pasó; también pasaron recuperación tardía, prioridad administrativa, rollback CAS multítem y retry del error inesperado.

Unitarias de pagos y typecheck repetidos tras restaurar producción:

```powershell
& 'C:\Users\Theodoro\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' ./node_modules/jest/bin/jest.js --config ./jest.task5.config.cjs src/modules/payments/payments.service.spec.ts --runInBand
& 'C:\Users\Theodoro\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' ./node_modules/typescript/bin/tsc --noEmit -p tsconfig.task5.json
```

Resultados: **39 passed, 39 total**; TypeScript **exit 0 sin diagnósticos**.

`git diff --check` y `git diff --cached --check`: **exit 0**. El diff de `payments.service.ts` y `payments.module.ts` quedó vacío. Las configuraciones temporales se eliminaron antes del commit y los contenedores se detuvieron en el cleanup. Sin deploy, push, cambios de DB compartida ni cambios permanentes de producción.
