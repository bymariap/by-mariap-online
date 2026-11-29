# Cierre MVP de pagos e inventario

**Fecha:** 2026-09-01

**Estado:** Aprobado funcionalmente

**Ámbito:** API NestJS, PostgreSQL/Prisma, administrador Vite y storefront Next.js

**Relación:** Addendum autoritativo de `docs/specs/2026-05-14-rearquitectura-nest-design.md` y ampliación de `docs/superpowers/specs/2026-08-22-admin-orders-module-design.md`.

## 1. Objetivo

Cerrar los riesgos pendientes del MVP en pagos e inventario mediante:

- reserva formal y atómica de inventario al crear una orden;
- vigencia configurable de 30 minutos;
- expiración automática de órdenes pendientes;
- conciliación segura de aprobaciones tardías de Wompi;
- cancelación administrativa con motivo y devolución idempotente de inventario;
- registro manual y auditable de reembolsos;
- permisos separados para fulfillment, cancelación y reembolso;
- mensajes claros en el administrador y el storefront.

La autoridad financiera continúa siendo la consulta directa de la transacción en Wompi realizada desde el webhook firmado. La autoridad sobre inventario, reservas y estados de la orden continúa siendo PostgreSQL.

## 2. Problema actual

El flujo existente comprueba `Product.stockQuantity` antes de crear la orden, pero no reserva ni descuenta inventario en ese momento. El descuento ocurre posteriormente al recibir `APPROVED` desde Wompi. Por ello, dos órdenes pueden superar la validación inicial antes de que cualquiera pague.

La intención de pago actual solo exige una orden `pending`. Un reintento puede redirigir nuevamente a Wompi aunque el stock haya cambiado. Tampoco existen expiración automática, cancelación administrativa con devolución de stock ni seguimiento formal de un reembolso.

El diseño reemplaza la validación puntual por una asignación atómica y hace explícita la separación entre:

- estado comercial de la orden;
- estado financiero del pago;
- ciclo de vida de la reserva;
- movimientos que cambian `stockQuantity`.

## 3. Principios aprobados

1. `Product.stockQuantity` representa **stock disponible para vender**.
2. Agregar un producto al carrito no reserva inventario.
3. Crear la orden sí reserva inventario y reduce `stockQuantity`.
4. Una orden con varios productos se reserva completa o no se crea.
5. El pago aprobado consume la reserva; no vuelve a descontar stock.
6. Expirar o cancelar una orden pendiente libera la reserva una sola vez.
7. Cancelar una orden pagada o en preparación devuelve el inventario una sola vez.
8. La vigencia se configura con `ORDER_RESERVATION_TTL_MINUTES=30`.
9. El primer intento y cualquier reintento de pago exigen una reserva activa y no vencida.
10. Una aprobación tardía después de una expiración automática puede intentar adquirir inventario otra vez.
11. Una aprobación tardía después de una cancelación administrativa nunca reactiva la orden ni modifica inventario; genera un reembolso pendiente.
12. Los reembolsos se ejecutan fuera del sistema y después se registran manualmente.
13. Ninguna operación parcial, duplicada o concurrente puede dejar stock o estados a medias.

## 4. Alcance

### 4.1 Incluido

- Reserva y liberación atómicas.
- Estados `expired` y `payment_review` para la orden.
- Estados internos de pago necesarios para expiración y reembolso.
- Registro del ciclo de vida de la reserva.
- Historial append-only de eventos de orden e inventario.
- Expiración cada minuto con `@nestjs/schedule`.
- Cancelación administrativa desde `pending`, `paid`, `preparing` y `payment_review`.
- Conciliación de aprobaciones tardías.
- Panel de faltantes con todos los productos insuficientes.
- Enlaces desde cada faltante al editor existente de producto.
- Registro manual del reembolso con referencia obligatoria.
- Nuevos permisos `orders:write:cancel` y `orders:write:refund`.
- Pruebas unitarias, E2E y de interfaz para estados y concurrencia.

### 4.2 Fuera de alcance

- Reserva al agregar al carrito.
- Reembolso automático mediante una API del proveedor.
- Archivos adjuntos como comprobante de reembolso.
- Cancelación directa de órdenes `shipped` o `delivered`.
- Devoluciones, RMA o reingreso parcial de productos entregados.
- Cancelación, asignación o reembolso parcial por línea.
- Inventario por bodega o ubicación.
- Edición inline del stock dentro del detalle de la orden.
- Notificaciones transaccionales nuevas.
- Reapertura manual de órdenes expiradas o canceladas.

## 5. Máquinas de estado

### 5.1 Orden

El enum `OrderStatus` incorpora `expired` y `payment_review`:

```text
pending
paid
payment_review
preparing
shipped
delivered
expired
cancelled
```

Transiciones permitidas:

| Desde | Hacia | Autoridad | Condición |
|---|---|---|---|
| `pending` | `paid` | Webhook Wompi | `APPROVED` y reserva activa consumida. |
| `pending` | `expired` | Scheduler | Reserva vencida y pago todavía no aprobado. |
| `pending` | `cancelled` | Admin | Permiso, motivo y liberación de reserva. |
| `pending` | `cancelled` | Wompi | Estado terminal fallido; libera reserva. |
| `expired` | `paid` | Webhook Wompi | Aprobación tardía y adquisición completa de inventario. |
| `expired` | `payment_review` | Webhook Wompi | Aprobación tardía sin inventario completo. |
| `cancelled` por proveedor | `paid` | Webhook Wompi | Aprobación posterior y adquisición completa de inventario. |
| `cancelled` por proveedor | `payment_review` | Webhook Wompi | Aprobación posterior sin inventario completo. |
| `cancelled` por admin | `cancelled` | Webhook Wompi | Aprobación tardía respetada como reembolso pendiente. |
| `payment_review` | `paid` | Admin | “Asignar inventario y continuar” consigue todas las unidades. |
| `payment_review` | `cancelled` | Admin | Se envía el pago a reembolso. |
| `paid` | `preparing` | Admin | Avance normal de fulfillment. |
| `paid` | `cancelled` | Admin | Devuelve inventario y crea reembolso pendiente. |
| `preparing` | `shipped` | Admin | Avance normal de fulfillment. |
| `preparing` | `cancelled` | Admin | Devuelve inventario y crea reembolso pendiente. |
| `shipped` | `delivered` | Admin | Avance normal de fulfillment. |

`delivered` es terminal. `shipped` no admite cancelación dentro de este MVP. Una orden cancelada administrativamente es terminal. La excepción de recuperación desde `cancelled` aplica únicamente a una cancelación causada por un estado fallido del proveedor y seguida por un `APPROVED` autoritativo posterior.

### 5.2 Pago

El estado interno del pago se restringe a:

```text
pending
approved
declined
voided
error
expired
cancelled
refund_pending
refunded
```

Reglas:

- `payment_review` nunca es un estado del pago.
- Una orden en `payment_review` conserva `Payment.status = approved` porque el dinero fue recibido.
- `refund_pending` significa que el sistema espera una acción financiera externa.
- `refunded` significa que un administrador registró evidencia de un reembolso ya ejecutado.
- Un rechazo tardío nunca degrada un pago `approved`, `refund_pending` o `refunded`.
- El payload original y el estado informado por Wompi continúan almacenados para conciliación, pero se mapean a los estados internos anteriores.

### 5.3 Reserva

Cada intento de asignación tiene uno de estos estados:

```text
active
consumed
released
returned
```

- `active`: stock descontado y reservado para una orden pendiente.
- `consumed`: pago aprobado; el stock ya estaba descontado y no cambia.
- `released`: reserva vencida o cancelada antes del pago; devuelve stock.
- `returned`: una asignación consumida se devuelve por cancelación de una orden `paid` o `preparing`.

Una recuperación posterior a expiración o cancelación por proveedor crea un nuevo intento de asignación. No reutiliza ni borra el registro liberado anterior.

## 6. Modelo de datos

### 6.1 `Order`

Se agregan o formalizan:

- `status` con `expired` y `payment_review`;
- `cancellationSource`: `admin`, `provider` o `system`, nullable;
- `cancellationReasonCode`, nullable;
- `cancellationNote`, nullable;
- `cancelledAt`, nullable;
- `cancelledByUserId`, nullable.

Los motivos administrativos permitidos son:

```text
customer_request
stock_issue
payment_issue
duplicate_order
fraud_risk
other
```

El motivo es obligatorio. La nota es opcional salvo cuando el motivo es `other`, caso en el que es obligatoria. Los motivos internos, como `reservation_timeout`, `payment_declined`, `payment_voided` y `payment_error`, no pueden ser seleccionados manualmente.

### 6.2 `InventoryReservation`

Representa un intento completo de asignación para una orden:

- `id`;
- `orderId`;
- `status`;
- `expiresAt`, nullable para adquisiciones consumidas inmediatamente;
- `consumedAt`, `releasedAt` y `returnedAt`, nullable;
- `releaseReason`, nullable;
- `createdAt` y `updatedAt`.

### 6.3 `InventoryReservationItem`

Conserva las cantidades por producto:

- `reservationId`;
- `orderItemId`;
- `productId`;
- `quantity`.

Una orden puede conservar intentos históricos `released`, pero solo puede tener una asignación vigente `active` o `consumed` sin devolver. La migración agrega una restricción parcial de PostgreSQL y el servicio mantiene la misma invariante bajo bloqueo de orden.

### 6.4 `InventoryMovement`

Registro append-only de movimientos y eventos:

```text
reservation_created
reservation_consumed
reservation_released
reservation_returned
manual_adjustment
```

Cada fila contiene producto, orden/reserva cuando corresponda, cantidad, delta aplicado a `stockQuantity`, actor nullable, razón, metadatos y fecha. `reservation_consumed` tiene delta cero porque solo cambia el estado de la reserva.

### 6.5 `OrderEvent`

Registro append-only para:

- estado anterior y nuevo;
- tipo de evento;
- motivo y nota;
- actor administrativo o `system`;
- metadatos mínimos de conciliación;
- fecha.

No se almacena información sensible innecesaria ni se expone `Payment.rawPayload`.

### 6.6 `PaymentRefund`

Registro uno-a-uno con el pago cuando el reembolso se marca como terminado:

- `paymentId` único;
- `reference` obligatoria;
- `note` opcional;
- `recordedByUserId`;
- `recordedAt`.

El registro es inmutable. Un segundo intento no crea otra fila.

## 7. Creación de orden y reserva

`POST /store/orders` realiza una única transacción:

1. Lee el carrito y valida datos de envío.
2. Ordena las líneas por `productId` para adquirir recursos siempre en el mismo orden.
3. Para cada producto ejecuta un decremento condicional equivalente a `stockQuantity >= quantity`.
4. Si cualquier decremento afecta cero filas, revierte todos los cambios y responde `409 OUT_OF_STOCK` con la lista completa de faltantes conocida.
5. Crea `Order`, `OrderItem`, `Payment(pending)`, `InventoryReservation(active)` y sus líneas.
6. Registra los movimientos `reservation_created`.
7. Vacía el carrito.
8. Confirma la transacción.

La reserva recibe `expiresAt = createdAt + ORDER_RESERVATION_TTL_MINUTES`.

## 8. Intención y reintento de pago

`POST /store/payments/intent/:orderReference` exige:

- propiedad válida de la orden por usuario o invitado;
- `Order.status = pending`;
- una reserva `active`;
- `expiresAt > now()`;
- `Payment.status = pending`.

Si la reserva venció, el API responde `409 ORDER_EXPIRED` y no construye ni devuelve datos para redirigir a Wompi. El mismo contrato aplica al primer intento y a todos los reintentos.

## 9. Webhook Wompi

Se conservan las garantías existentes:

- validación de la firma;
- extracción del ID firmado;
- consulta directa de la transacción a Wompi;
- comparación de referencia canónica, monto y moneda;
- `WebhookLog` e idempotencia de entregas repetidas;
- ningún rechazo posterior degrada una aprobación.

Se agregan estas ramas:

### 9.1 `APPROVED` con reserva activa

Dentro de una transacción y bajo bloqueo de orden:

- `active` pasa a `consumed`;
- la orden pasa a `paid`;
- el pago pasa a `approved`;
- `stockQuantity` no cambia.

### 9.2 `APPROVED` después de `expired` o cancelación por proveedor

El sistema intenta adquirir todas las cantidades atómicamente:

- si están disponibles, crea una asignación `consumed`, deja el pago `approved` y pasa la orden a `paid`;
- si falta cualquier producto, revierte todos los decrementos, deja el pago `approved` y pasa la orden a `payment_review`.

### 9.3 `APPROVED` después de cancelación administrativa

La decisión humana prevalece:

- la orden permanece `cancelled`;
- el pago pasa a `refund_pending`;
- no se reserva, descuenta, devuelve ni corrige inventario;
- se conserva la cancelación y se registra el evento de aprobación tardía.

Los ajustes manuales realizados después de cancelar también se conservan intactos.

### 9.4 Estado fallido del proveedor

Ante `DECLINED`, `VOIDED` o `ERROR` sobre una orden pendiente:

- la orden pasa a `cancelled` con `cancellationSource = provider`;
- el pago adopta el estado interno correspondiente;
- la reserva activa pasa a `released` y devuelve stock una vez.

Un `APPROVED` autoritativo posterior usa la rama 9.2.

## 10. Expiración automática

El API persistente en Railway usa `@nestjs/schedule` cada minuto.

El proceso:

1. Reclama por lotes reservas `active` con `expiresAt <= now()`.
2. Bloquea las órdenes correspondientes.
3. Relee orden, pago y reserva dentro de la transacción.
4. Si la orden sigue `pending` y el pago no está aprobado, cambia la orden a `expired` y el pago a `expired`.
5. Cambia la reserva a `released`.
6. Incrementa `stockQuantity` y registra un movimiento por línea.
7. Registra `reservation_timeout` con actor `system`.

La ejecución usa `FOR UPDATE SKIP LOCKED` o un mecanismo equivalente, lotes acotados y actualizaciones condicionales. Varias instancias pueden ejecutar el job sin liberar dos veces. El intervalo permite liberar algunos segundos después del límite, nunca antes.

## 11. `payment_review`

`Order.status = payment_review` y `Payment.status = approved` indican que el dinero fue recibido pero no fue posible adquirir todo el inventario.

### 11.1 Asignar inventario y continuar

La acción administrativa:

1. Relee todos los productos bajo bloqueo.
2. Calcula `required`, `available` y `missing` por línea.
3. Si falta cualquiera, no aplica ningún decremento y responde `409 INVENTORY_SHORTAGE` con todos los faltantes.
4. Si todos están disponibles, descuenta todas las cantidades, crea una asignación `consumed` y pasa la orden a `paid`.

El panel muestra todos los productos insuficientes simultáneamente. Cada fila incluye un enlace “Actualizar inventario” que abre el editor existente del producto en una pestaña nueva. Después, el administrador vuelve a la orden y usa “Volver a verificar y continuar”.

Modificar existencias requiere `products:write`; intentar la asignación requiere `orders:write:status`. No se agrega `orders:write:review`.

### 11.2 Enviar a reembolso

Con `orders:write:cancel`:

- la orden pasa a `cancelled`;
- el pago pasa a `refund_pending`;
- no se devuelve inventario porque ninguna asignación estaba vigente;
- se exige motivo administrativo.

## 12. Cancelación administrativa

`POST /admin/orders/:id/cancel` recibe `reasonCode` y `note`.

| Estado inicial | Orden | Pago | Inventario |
|---|---|---|---|
| `pending` | `cancelled` | `cancelled` | `active -> released`; devuelve stock. |
| `paid` | `cancelled` | `refund_pending` | `consumed -> returned`; devuelve stock. |
| `preparing` | `cancelled` | `refund_pending` | `consumed -> returned`; devuelve stock. |
| `payment_review` | `cancelled` | `refund_pending` | Sin movimiento; no había asignación vigente. |
| `shipped` | Rechazada | Sin cambio | Sin cambio. |
| `delivered` | Rechazada | Sin cambio | Sin cambio. |

La acción se ejecuta bajo el mismo bloqueo de orden que el webhook y el scheduler. Si el webhook gana la carrera, la cancelación devuelve una asignación consumida. Si la cancelación gana, libera la reserva y una aprobación tardía inicia reembolso sin tocar stock. Ambos órdenes de ejecución convergen en orden cancelada, pago por reembolsar e inventario devuelto exactamente una vez.

## 13. Reembolso manual registrado

El sistema no ejecuta el reembolso. El administrador lo realiza externamente y después usa `POST /admin/orders/:id/refund`.

Precondiciones:

- orden `cancelled`;
- pago `refund_pending`;
- permiso `orders:write:refund`;
- `refundReference` no vacía.

Resultado:

- crea `PaymentRefund`;
- cambia el pago a `refunded`;
- registra actor y fecha automáticamente;
- no modifica inventario;
- conserva la orden `cancelled`.

La nota es opcional. No se exige archivo. El registro no se edita ni elimina y un segundo intento responde `409 REFUND_ALREADY_RECORDED`.

## 14. Contratos administrativos

Se mantienen listado, detalle y `PATCH /admin/orders/:id/status`. Este último solo permite fulfillment normal y la acción específica de asignación usa un endpoint de comando independiente.

| Método | Ruta | Permiso | Propósito |
|---|---|---|---|
| `POST` | `/admin/orders/:id/allocate-inventory` | `orders:write:status` | Resolver `payment_review` si existe inventario completo. |
| `POST` | `/admin/orders/:id/cancel` | `orders:write:cancel` | Cancelar con motivo y aplicar inventario/reembolso correspondiente. |
| `POST` | `/admin/orders/:id/refund` | `orders:write:refund` | Registrar el reembolso externo como completado. |

El DTO administrativo de orden expone estados internos seguros, reserva vigente, vencimiento, cancelación, resumen de faltantes y evidencia de reembolso. Nunca expone `Payment.rawPayload`, firma, secretos ni datos completos del proveedor.

## 15. Permisos

| Acción | Permiso |
|---|---|
| Listar y consultar órdenes administrativas | `orders:read` |
| Avanzar fulfillment | `orders:write:status` |
| Asignar inventario desde `payment_review` | `orders:write:status` |
| Cancelar y aplicar devolución correspondiente | `orders:write:cancel` |
| Registrar reembolso terminado | `orders:write:refund` |
| Modificar stock del producto | `products:write` |

Asignación inicial:

- `admin` conserva `*` y puede ejecutar todas las acciones;
- `finance` conserva `orders:read` y `orders:write:status`;
- `finance` no recibe automáticamente cancelación ni reembolso;
- cualquier otro rol debe recibir los permisos explícitamente.

El administrador centraliza la evaluación de permisos para coincidir con el guard del API: `*` y el permiso general `orders:write` satisfacen permisos `orders:write:*`. No se permiten diferencias entre botones visibles y autorización efectiva del backend.

## 16. Experiencia del administrador

El listado y detalle incorporan `expired` y `payment_review`, junto con estados de reembolso.

Acciones visibles:

- `pending`: cancelar, sujeto a `orders:write:cancel`;
- `payment_review`: “Asignar inventario y continuar” y cancelar/enviar a reembolso;
- `paid`: preparar o cancelar;
- `preparing`: enviar o cancelar;
- `shipped`: entregar;
- `delivered`, `expired` y `cancelled`: ninguna transición normal adicional;
- `cancelled + refund_pending`: registrar reembolso.

Los diálogos de cancelación muestran motivos estructurados y validan la nota para `other`. El diálogo de reembolso exige la referencia. Todas las mutaciones deshabilitan controles mientras están en curso, hacen refetch y muestran errores de negocio específicos.

## 17. Experiencia del storefront

Mensajes mínimos:

| Estado | Mensaje/acción |
|---|---|
| `pending` con reserva activa | Pago pendiente; permite reintentar mientras la reserva siga vigente. |
| `expired` | “La orden venció antes de completarse el pago”; no ofrece reintento. |
| `payment_review` | “Pago recibido, pedido en revisión”; no comunica fallo de pago. |
| `cancelled + refund_pending` | “Orden cancelada; reembolso en proceso”. |
| `cancelled + refunded` | “Reembolso registrado”. |

Ante `ORDER_EXPIRED`, checkout no redirige a Wompi. Ante `OUT_OF_STOCK`, conserva un mensaje claro y solicita revisar el carrito. Las páginas de confirmación e historial distinguen estado de orden y estado de pago.

## 18. Códigos de error

| Código | HTTP | Uso |
|---|---:|---|
| `OUT_OF_STOCK` | `409` | No se pudo crear y reservar la orden completa. |
| `ORDER_EXPIRED` | `409` | La reserva venció antes de crear/reintentar el intent. |
| `RESERVATION_INACTIVE` | `409` | La orden pendiente no tiene una reserva pagable. |
| `INVENTORY_SHORTAGE` | `409` | `payment_review` todavía tiene faltantes; incluye líneas. |
| `CANCELLATION_NOT_ALLOWED` | `409` | Estado no cancelable. |
| `INVALID_CANCELLATION_REASON` | `400` | Motivo o nota inválidos. |
| `REFUND_NOT_PENDING` | `409` | El pago no espera reembolso. |
| `REFUND_ALREADY_RECORDED` | `409` | Ya existe evidencia final. |
| `INVALID_ORDER_TRANSITION` | `409` | Transición no permitida. |

## 19. Concurrencia e idempotencia

1. Todas las operaciones que cambian una orden adquieren un bloqueo transaccional común por `orderId`: webhook, scheduler, cancelación, asignación y reembolso.
2. La idempotencia por checksum/evento del webhook se conserva; el bloqueo por orden protege además contra procesos distintos.
3. Los decrementos usan condiciones `stockQuantity >= quantity` y se ejecutan en orden estable de producto.
4. Cualquier faltante aborta la transacción completa.
5. Liberar o devolver exige una transición condicional del estado de reserva; solo quien cambia el estado incrementa stock.
6. Los eventos y movimientos tienen claves de idempotencia vinculadas a la acción causal.
7. Reintentos HTTP seguros devuelven el estado existente o un conflicto específico, nunca repiten el movimiento.

## 20. Migración de datos existentes

El despliegue no inventa movimientos históricos:

- órdenes `paid`, `preparing`, `shipped` y `delivered` reciben una asignación histórica `consumed` con sus líneas, sin modificar `stockQuantity`, porque el flujo anterior ya descontó al aprobar;
- órdenes `pending` más antiguas que el TTL pasan a `expired` sin devolver stock, porque nunca lo reservaron;
- órdenes `pending` todavía dentro del TTL intentan crear una reserva con vencimiento basado en `createdAt`; si no pueden reservarse completas, pasan a `expired` sin decrementos parciales;
- órdenes `cancelled` existentes conservan su estado y no generan movimientos salvo evidencia inequívoca en los datos existentes;
- el script de transición corre una sola vez antes de habilitar el nuevo API y deja un resumen auditable.

Después del corte, todas las órdenes nuevas usan exclusivamente el flujo de reserva.

## 21. Estrategia de pruebas

### 21.1 Unitarias

- matriz completa de transiciones de orden, pago y reserva;
- validación de motivos y nota `other`;
- intent inicial y reintento con reserva activa, vencida o inexistente;
- cálculo de todos los faltantes;
- reembolso inmutable;
- permisos y visibilidad de acciones.

### 21.2 Integración/E2E PostgreSQL

- dos órdenes distintas compitiendo por la última unidad: solo una reserva;
- orden con varios productos y un faltante: rollback total;
- webhook duplicado y concurrente: un solo consumo;
- scheduler contra webhook en ambos órdenes de ejecución;
- cancelación contra webhook en ambos órdenes de ejecución;
- aprobación tardía después de expiración con y sin stock;
- aprobación tardía después de cancelación por proveedor;
- aprobación tardía después de cancelación administrativa: reembolso sin stock;
- cancelación `paid`/`preparing`: una sola devolución;
- varios faltantes en `payment_review` y reintento exitoso posterior;
- registro duplicado de reembolso;
- migración de órdenes históricas sin doble movimiento.

### 21.3 Administrador y storefront

- filtros y etiquetas de nuevos estados;
- panel con todos los faltantes y enlaces por producto;
- botones visibles según permisos generales, específicos y `*`;
- diálogo de cancelación y validaciones;
- diálogo de reembolso y referencia obligatoria;
- mensajes `expired`, `payment_review`, `refund_pending` y `refunded`;
- ausencia de redirección a Wompi tras `ORDER_EXPIRED`.

## 22. Observabilidad

- Log estructurado por expiraciones procesadas, liberadas y omitidas.
- Métricas mínimas: reservas activas, expiradas, órdenes en `payment_review`, reembolsos pendientes y antigüedad máxima de cada cola.
- Alertas operativas si existen órdenes `payment_review` o `refund_pending` por encima del umbral definido en operación.
- Cada excepción conserva `orderId`, referencia y tipo de transición, sin secretos ni payloads sensibles.

## 23. Criterios de aceptación

1. Ninguna orden se dirige a Wompi sin una reserva activa y vigente.
2. Dos órdenes no pueden reservar la misma última unidad.
3. Pagar consume la reserva sin un segundo descuento.
4. Expirar o cancelar devuelve exactamente una vez.
5. Una orden pendiente vence automáticamente después del TTL configurable de 30 minutos.
6. `payment_review` solo representa dinero aprobado sin inventario completo.
7. La asignación desde revisión es all-or-nothing y muestra todos los faltantes.
8. Una aprobación tardía tras cancelación administrativa respeta la cancelación y no toca inventario.
9. Cancelar desde `paid` o `preparing` deja `refund_pending` y devuelve stock una vez.
10. El reembolso solo pasa a `refunded` con referencia, actor y fecha.
11. API y administrador aplican la misma semántica de permisos.
12. Las pruebas unitarias, E2E, typechecks y builds de API, administrador y storefront terminan sin fallos.

## 24. Decisiones cerradas

- TTL de 30 minutos configurable.
- Estado de orden `expired` separado de `cancelled`.
- `payment_review` pertenece a la orden; el pago permanece `approved`.
- Descuento al reservar y devolución al liberar.
- Scheduler interno NestJS cada minuto en Railway.
- Motivos estructurados de cancelación.
- Reembolso manual con referencia obligatoria y sin archivo.
- Permisos dedicados `orders:write:cancel` y `orders:write:refund`.
- `orders:write:status` autoriza “Asignar inventario y continuar”.
- Panel único con todos los faltantes, sin asignación parcial.
- Enlaces a editores de producto en pestañas nuevas.
- La cancelación administrativa siempre prevalece sobre una aprobación tardía.

No quedan decisiones funcionales abiertas para redactar el plan de implementación.
