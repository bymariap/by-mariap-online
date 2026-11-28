# Corte de pagos e inventario

Este procedimiento requiere un operador autorizado. Crear el comando no autoriza
ejecutarlo contra una base compartida o producción. Ensayar primero en una copia
aislada del respaldo. **La API nueva no se habilita antes de un apply exitoso.**

## 1. Respaldo y ventana de mantenimiento

- Registrar responsable, ambiente, versión, hora UTC, duración de ventana y plan
  de restauración probado. Verificar explícitamente el destino de `DATABASE_URL`
  sin publicar credenciales en logs.
- Detener la API anterior, checkout, escrituras administrativas, cron/workers y
  consumidores de webhooks. Mantener webhooks en una cola duradera o configurar
  reintentos del proveedor; no responder éxito a eventos descartados.
- Tomar respaldo consistente completo (esquema y datos), verificar que se puede
  restaurar y exportar stock por producto como baseline para reconciliación.
- Registrar conteos de órdenes por estado y pagos por estado. Revisar que el
  stock legado ya descuenta órdenes pagadas: el backfill no reconstruye deltas
  históricos. Resolver anomalías documentadamente antes del corte.
- Configurar `ORDER_RESERVATION_TTL_MINUTES` igual que en la API (entero positivo,
  default 30). La fecha de vencimiento siempre es `createdAt + TTL`, nunca la
  hora de ejecución más TTL.

## 2. Migración Prisma y artefacto offline

En `apps/api`, con el release preparado y sin iniciar la aplicación:

```sh
pnpm exec prisma migrate deploy
pnpm exec prisma generate
pnpm build
```

Verificar que todas las migraciones están aplicadas, incluidas
`20260905000000_align_payment_inventory_audit_schema` y
`20260906000000_fix_preconsumed_reservation_consumed_at`, y que existe
`dist/src/commands/backfill-order-inventory.js`. Las migraciones 6-9 añaden
reservas/movimientos/pagos auditados, `manual_adjustment`, `orderId = NULL` para
ajustes manuales, y la auditoría directa requerida por el release:
`Order.cancellationReasonCode`, `Order.cancellationNote`,
`Order.cancelledByUserId`, timestamps/reason de `InventoryReservation`,
movimientos `reservation_created`, `reservation_consumed`,
`reservation_released`, `reservation_returned`, y
`PaymentRefund.recordedByUserId`/`recordedAt`. Generar el cliente con este
esquema en el artefacto aislado de release, nunca sobrescribir una instalación
compartida en uso.

La migración 8 renombra columnas y valores enum conservando las filas existentes;
no recalcula ni modifica stock. Recupera nota/motivo/actor de cancelación desde
Order y su último evento de cancelación. Para reservas, prioriza los eventos de
transición; si falta el evento, usa el movimiento correspondiente y finalmente
updatedAt como aproximación documentada. Un timestamp recuperado por fallback no
prueba la hora exacta del pago original. La migración 9 corrige `consumedAt` de
las reservas creadas ya consumidas (adquisición tardía y backfill histórico): no
tienen evento ni movimiento de consumo, así que el fallback tomaba `updatedAt`,
que en una reserva devuelta después es la hora de la devolución. Para ellas usa
`createdAt`, el instante en que la reserva tomó el stock. Conserva recordedAt del reembolso sin
reemplazarlo por la fecha de despliegue. No ejecutar la aplicación anterior tras
esta migración: sus nombres de columnas y enum ya no son compatibles.

El comando instancia sólo Prisma, OrderLockService y OrderInventoryService. No
usa AppModule, Nest bootstrap ni ScheduleModule; no arranca expiraciones.

## 3. Dry-run

```sh
pnpm inventory:backfill:dry-run
```

Exigir exit 0 y guardar stdout/stderr completos en el registro de corte. La salida
JSON contiene `mode`, `persisted: false` y `counts`:
`scanned`, `consumed`, `reserved`, `expired`, `cancelled`, `skipped`, `unknown`.
Su suma (sin scanned) debe ser scanned. Se procesan órdenes por createdAt e id;
el stock compite acumulativamente igual que en apply. El dry-run hace escrituras
dentro de una transacción y **revierte toda la transacción antes de terminar**;
no deja reservas, movimientos, cambios de estado ni marcadores persistidos. No
es una consulta read-only: necesita permisos de escritura y ventana exclusiva.

## 4. Revisión de conteos y clasificación

| Orden sin migrar | Resultado |
| --- | --- |
| paid / preparing / shipped / delivered | Asignación consumed con líneas históricas; stock intacto, sin movimientos inventados |
| pending con createdAt + TTL <= ahora | expired; pago existente pasa a expired; sin devolver stock |
| pending vigente | Reserva atómica completa y vencimiento original; si falta stock, expired sin decrementos parciales |
| cancelled | Sólo marcador de clasificación; no inventar reserva ni movimiento |
| Con cualquier reserva o marcador `backfill-inventory:v1:<id>` | skipped; ninguna mutación |
| Otros estados sin evidencia de migración | unknown; exit 1 y rollback de todo el lote |

En una reserva histórica creada por este comando, consumedAt registra la hora
explícita de clasificación del corte; no pretende reconstruir la fecha original
de fulfillment. El evento inventory.backfilled conserva historical y cutoverAt.
La segunda ejecución conserva estos timestamps y toda la evidencia sin cambios.

También bloquean el lote cantidades inválidas o líneas vacías en órdenes que
requieren asignación, pending con pago distinto de pending, fecha futura o
vencimiento inválido. `expired` y `payment_review` sin reserva/marcador son unknown:
no se adivina su procedencia. Identificar los IDs de la salida de error, investigar
con respaldo y registros de proveedor, y resolver mediante una decisión aprobada.
No insertar marcadores falsos para sortear controles.

## 5. Apply y segunda ejecución idempotente

Tras aprobación explícita de los conteos y con todas las escrituras aún detenidas:

```sh
pnpm inventory:backfill
pnpm inventory:backfill
```

Ambas ejecuciones deben terminar con exit 0. Primera salida: `persisted: true` y
conteos revisados. Comparar cualquier diferencia con dry-run: puede transcurrir
el TTL entre ejecuciones; volver a revisar si cambia una clasificación. Segunda
salida: `skipped = scanned`, todos los demás contadores cero. No aparecen nuevos
movimientos ni cambios de stock. El límite transaccional es 120 segundos; un
timeout revierte todo. Ensayar el volumen antes del corte; no habilitar la API ni
fraccionar manualmente un lote si excede ese límite.

## 6. Consultas de reconciliación

Ejecutar sólo con conexión verificada; conservar resultados junto al baseline.

```sql
SELECT status, count(*) FROM "Order" GROUP BY status ORDER BY status;
SELECT status, count(*) FROM "InventoryReservation" GROUP BY status;
SELECT metadata->>'classification' AS classification, count(*)
FROM "OrderEvent" WHERE type = 'inventory.backfilled' GROUP BY 1;

-- Debe quedar vacío: stock negativo.
SELECT id, "stockQuantity" FROM "Product" WHERE "stockQuantity" < 0;

-- Debe quedar vacío: una orden pendiente sin exactamente una reserva activa.
SELECT o.id, count(r.id) FROM "Order" o
LEFT JOIN "InventoryReservation" r ON r."orderId" = o.id AND r.status = 'active'
WHERE o.status = 'pending' GROUP BY o.id HAVING count(r.id) <> 1;

-- Revisar vencimientos: pueden vencer durante la ventana; nunca extenderlos.
SELECT r.id, r."orderId", r."expiresAt" FROM "InventoryReservation" r
WHERE r.status = 'active' AND (r."expiresAt" IS NULL OR r."expiresAt" <= now());

-- Debe quedar vacío: líneas de reserva que no reflejan el item original.
SELECT ri.id FROM "InventoryReservationItem" ri
JOIN "OrderItem" oi ON oi.id = ri."orderItemId"
JOIN "InventoryReservation" r ON r.id = ri."reservationId"
WHERE ri.quantity <> oi.quantity OR ri."productId" <> oi."productId"
OR oi."orderId" <> r."orderId" OR ri.quantity <= 0;

-- Debe quedar vacío: asignaciones incompletas.
SELECT r.id FROM "InventoryReservation" r
WHERE EXISTS (SELECT 1 FROM "OrderItem" oi WHERE oi."orderId" = r."orderId"
  AND NOT EXISTS (SELECT 1 FROM "InventoryReservationItem" ri
                  WHERE ri."reservationId" = r.id AND ri."orderItemId" = oi.id));

-- Deltas del corte: comparar stock final = baseline + estos deltas por producto.
SELECT m."productId", sum(m.delta) AS cutover_delta
FROM "InventoryMovement" m JOIN "OrderEvent" e ON e."orderId" = m."orderId"
WHERE e.type = 'inventory.backfilled' AND e.metadata->>'classification' = 'reserved'
AND m.type = 'reservation_created' GROUP BY m."productId";

-- Auditoría de ajustes futuros, sin exigir una orden ficticia.
SELECT "productId", delta, quantity, "actorId", reason, "createdAt"
FROM "InventoryMovement" WHERE type = 'manual_adjustment' ORDER BY "createdAt";

-- Debe quedar vacío: faltan fechas del ciclo de vida persistido.
SELECT id, status FROM "InventoryReservation"
WHERE (status IN ('consumed', 'returned') AND "consumedAt" IS NULL)
   OR (status = 'released' AND "releasedAt" IS NULL)
   OR (status = 'returned' AND "returnedAt" IS NULL);

-- Debe quedar vacío: reservas creadas ya consumidas con consumedAt distinto de
-- su creación (p. ej. igual a la hora de devolución).
SELECT r.id, r."createdAt", r."consumedAt", r."returnedAt"
FROM "InventoryReservation" r
WHERE r.status IN ('consumed', 'returned')
  AND r."consumedAt" IS DISTINCT FROM r."createdAt"
  AND NOT EXISTS (SELECT 1 FROM "OrderEvent" e WHERE e.type = 'inventory.consumed'
                  AND e.metadata->>'reservationId' = r.id)
  AND NOT EXISTS (SELECT 1 FROM "InventoryMovement" m WHERE m.type = 'reservation_consumed'
                  AND m."reservationId" = r.id);

-- Evidencia administrativa directa; cotejar con eventos y conciliación externa.
SELECT id, "cancellationReasonCode", "cancellationNote", "cancelledByUserId", "cancelledAt"
FROM "Order" WHERE "cancellationSource" = 'admin';
SELECT "paymentId", reference, note, "recordedByUserId", "recordedAt"
FROM "PaymentRefund" ORDER BY "recordedAt";
```

No se debe igualar stock actual a la suma de todos los movimientos: el ledger no
incluye el baseline ni deltas históricos ficticios. Confirmar que las reservas
históricas consumed no modificaron ese baseline. Reconciliar cualquier diferencia
antes de abrir tráfico.

## 7. Permisos, despliegue y verificación

El catálogo añade `orders:write:cancel` y `orders:write:refund`. Admin conserva `*`;
finance conserva `orders:read` y `orders:write:status`, sin cancel/refund. El permiso
amplio `orders:write` sigue satisfaciendo ambos permisos específicos. Revisar roles
existentes antes de publicar. No ejecutar el seed general indiscriminadamente:
reescribe asignaciones de roles y puede crear datos demo si está configurado.
Planificar su aplicación autorizada o una actualización acotada de permisos.

Sólo después de apply, reejecución y reconciliación exitosos, desplegar/habilitar
la API nueva. Reactivar cron y entrega de webhooks retenidos con observabilidad.
Verificar health, lectura de órdenes históricas, expiración de reservas vencidas,
checkout de prueba autorizado, cancel/refund según permisos y ajuste manual
auditado con actor autenticado. No ejecutar reembolsos reales como smoke test.

## 8. Rollback operativo

- Ante unknown/error/timeout: el comando revierte el lote completo. Mantener la
  ventana; guardar error y conteos (son simulados, no confirmados). No habilitar API.
- Antes de reabrir tráfico, si hay que deshacer un apply exitoso, restaurar el
  respaldo completo en un destino validado y verificar stock, órdenes, pagos y
  ledger juntos; volver al release anterior sólo sobre datos compatibles.
- No borrar reservas ni invertir movimientos a mano. No retirar el valor enum ni
  volver orderId obligatorio mientras existan ajustes manuales. No restaurar los
  nombres legacy de movimiento (`reserve`, `consume`, `release`, `return`) ni de
  refund/cancelación después de aplicar la migración 8.
- Después de reabrir tráfico, no restaurar ciegamente un snapshot viejo: perdería
  compras y pagos nuevos. Detener escrituras, conciliar eventos externos y elaborar
  recuperación con el responsable. Preferir corrección hacia adelante; una reversión
  de aplicación sin reversión coordinada de datos no es un rollback seguro.
