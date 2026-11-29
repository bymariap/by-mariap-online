# Spec — Módulo operativo de pedidos y acceso seguro

- **Fecha:** 2026-08-22
- **Estado:** diseño aprobado; pendiente de revisión del documento
- **Superficies:** API NestJS, panel admin React/Vite y storefront Next.js
- **Contexto durable:** `apps/admin/PRODUCT.md`
- **Antecedentes:** `docs/superpowers/plans/2026-05-14-phase3-cart-orders-payments.md`, `docs/superpowers/specs/2026-06-03-storefront-checkout-flow-sp4-design.md` y `docs/superpowers/specs/2026-06-03-storefront-account-sp5a-design.md`

> **Addendum posterior:** las exclusiones y riesgos relacionados con reserva de inventario, expiración, `payment_review`, cancelación administrativa y reembolso fueron reemplazados por `docs/superpowers/specs/2026-09-01-payments-inventory-mvp-closure-design.md`. Este documento se conserva como registro del alcance original del módulo operativo; ante cualquier diferencia en esas materias, el addendum de 2026-09-01 es autoritativo.

## 1. Contexto

El dominio de pedidos ya existe en `apps/api/src/modules/orders`. El storefront crea órdenes desde el carrito, genera un intent de pago Wompi, vuelve a una pantalla de confirmación y consulta el estado hasta que el webhook resuelve el pago. Los clientes autenticados también cuentan con un historial básico en `/mi-cuenta/pedidos`.

El panel administrativo no tiene interfaz de pedidos aunque el backend ya expone endpoints administrativos. La UI admin se difirió expresamente en la fase 3 original.

El estado actual también presenta dos problemas de acceso:

1. `GET /store/orders/:reference` devuelve públicamente artículos, contacto y dirección con solo conocer la referencia.
2. `GET /store/payments/intent/:orderReference` genera un intent sin comprobar propiedad.

Además, los guards globales de JWT y permisos están temporalmente desactivados en `apps/api/src/app.module.ts`, y el shell administrativo muestra todas las rutas sin aplicar su función de visibilidad.

## 2. Objetivo

Entregar un módulo administrativo responsive que permita encontrar, revisar y avanzar pedidos pagados hasta su entrega, al tiempo que se protege el detalle y el intent de pago de cada comprador.

El resultado debe permitir que administración y finanzas:

- busquen pedidos por referencia o comprador;
- filtren por estado y fecha;
- revisen artículos, totales, cliente, entrega y pago;
- ejecuten únicamente las transiciones administrativas permitidas;
- trabajen desde escritorio o móvil sin perder acciones esenciales.

## 3. Usuarios y volumen

- **Usuario principal:** personal de administración de By MariaP.
- **Usuario secundario:** personal de finanzas con permisos de pedidos.
- **Trabajo principal:** detectar compras pagadas y avanzar `paid → preparing → shipped → delivered`.
- **Trabajo de soporte:** localizar un pedido por referencia, nombre, correo o teléfono.
- **Volumen inicial:** menos de 50 pedidos diarios.

## 4. Alcance

### 4.1 Incluido

- Reactivación de guards globales de autenticación y permisos.
- Auditoría de decoradores `@Public()` en rutas que deben seguir siendo públicas.
- Propiedad segura para detalle e intent de pago de usuarios e invitados.
- Hash de la cookie invitada asociado a nuevas órdenes invitadas.
- Endpoint protegido para el detalle de una orden del usuario autenticado.
- Listado administrativo paginado con búsqueda, estado y rango de fechas.
- Detalle administrativo enriquecido con pago resumido y transiciones permitidas.
- Máquina de estados administrativa restringida al fulfillment.
- Rutas, navegación, listado y detalle en el panel admin.
- Ruta de detalle protegida en la cuenta del storefront.
- Cambio del intent de pago de lectura pública a escritura autorizada.
- Pruebas unitarias, E2E, de componentes, typecheck, builds y revisión responsive.

### 4.2 Fuera de alcance

- Cancelación manual.
- Reembolsos Wompi.
- Devolución de inventario por cancelación.
- Motivos o auditoría de cancelación.
- Separación estructural entre estado de pago y estado de fulfillment.
- Reserva o control de concurrencia de inventario.
- Cambio del momento en que se vacía el carrito.
- Expiración de órdenes pendientes.
- Recuperación de pedidos invitados cuando se pierde la cookie.
- Historial temporal de transiciones.
- Número de guía o integración con transportadora.
- Devoluciones, factura descargable e impresión.
- Correos transaccionales.
- Exportación CSV y analítica de pedidos.

## 5. Flujo de compra que debe conservarse

1. El usuario autenticado o invitado agrega productos a su carrito.
2. Checkout obtiene opciones de envío y recopila datos de entrega.
3. `POST /store/orders` valida carrito, contacto de invitado, zona de envío e inventario.
4. Una transacción crea `Order`, snapshots de `OrderItem`, `Payment` pendiente y vacía el carrito.
5. El storefront solicita el intent autorizado y redirige a Wompi.
6. Wompi redirige el navegador a confirmación, pero ese regreso no confirma el pago.
7. El webhook firmado es la autoridad: el backend toma el ID firmado, consulta la transacción directamente a Wompi y usa esa respuesta para conciliar referencia, estado, monto y moneda. `APPROVED` marca `paid` y descuenta inventario; `DECLINED`, `VOIDED` o `ERROR` marcan `cancelled`. Un `APPROVED` posterior puede recuperar un intento cancelado por Wompi y prevalece sobre rechazos tardíos.
8. La confirmación consulta cada tres segundos mientras la orden siga `pending`.
9. Administración continúa el fulfillment desde `paid` hasta `delivered`.

## 6. Autoridad sobre estados

Las transiciones se separan por actor.

### 6.1 Wompi

```text
pending → paid
pending → cancelled
cancelled → paid (recuperación exclusiva por APPROVED de Wompi)
```

Estas transiciones solo ocurren en el procesamiento del webhook validado. La referencia recibida en el cuerpo del evento no se usa para seleccionar la orden porque no forma parte de las propiedades firmadas estándar: se consulta `WompiClient.getTransaction` con el ID firmado y autenticación Bearer mediante la llave pública, y se usa la referencia canónica del proveedor. Cada evento se serializa y reclama dentro de la misma transacción para que entregas concurrentes sean idempotentes. Antes de mutar la orden se exige que `amount_in_cents` coincida con el total y que la moneda sea `COP`. La aprobación tiene precedencia terminal: un rechazo tardío no degrada una orden pagada ni un pago aprobado. El panel no muestra acciones para aprobar o rechazar pagos.

### 6.2 Administración

```text
paid → preparing
preparing → shipped
shipped → delivered
```

El backend rechaza para el endpoint administrativo:

- `pending → paid`;
- cualquier destino `cancelled`;
- saltos como `paid → shipped`;
- retrocesos;
- cambios desde estados terminales.

La cancelación manual no se expone porque el sistema actual no realiza reembolso, restitución de inventario, motivo ni auditoría.

## 7. Modelo de datos

Se agrega un campo nullable a `Order`:

```prisma
guestAccessTokenHash String?
```

### 7.1 Escritura

- Orden autenticada: `customerId` contiene el usuario y `guestAccessTokenHash` es `null`.
- Orden invitada: `customerId` es `null`; se conservan `guestEmail` y `guestPhone`; `guestAccessTokenHash` almacena SHA-256 de la cookie invitada.
- El token original nunca se persiste en la orden ni se devuelve en un DTO.
- SHA-256 es adecuado porque el token es un UUID aleatorio de alta entropía; no representa una contraseña elegida por una persona.

### 7.2 Comparación

- El backend calcula el hash de la cookie recibida.
- La comparación usa valores de longitud fija y una comparación resistente a diferencias de tiempo.
- Ausencia de cookie, hash ausente o diferencia de hash se trata como orden no encontrada.

### 7.3 Datos históricos

Las órdenes invitadas existentes tendrán `guestAccessTokenHash = null`:

- siguen visibles para administración;
- dejan de estar disponibles mediante consulta pública por referencia;
- no se crea una compatibilidad basada en datos personales parciales.

## 8. Autenticación y permisos

Se reactivan en `AppModule`:

- `JwtAuthGuard`;
- `PermissionsGuard`.

El comportamiento actual del guard JWT se conserva:

- una ruta sin `@Public()` exige sesión válida;
- una ruta `@Public()` acepta solicitudes anónimas;
- si una ruta pública recibe una cookie JWT válida, el guard carga opcionalmente `req.user`.

Antes de reactivar los guards se auditan los controllers para confirmar que carrito, catálogo público, checkout, registro, login, refresh y webhook conserven su decorador público cuando corresponda.

Permisos del módulo:

- `orders:read` o `*`: listar y consultar pedidos administrativos.
- `orders:write:status` o `*`: avanzar fulfillment.

La navegación del admin vuelve a ejecutar sus predicados de visibilidad y muestra `Pedidos` por permiso, no mediante un nombre de rol fijo.

## 9. Reglas de propiedad

La validación se centraliza para que detalle e intent de pago compartan la misma regla.

### 9.1 Usuario autenticado

- La orden debe tener `customerId === req.user.id`.
- Un usuario distinto recibe `404`.

### 9.2 Invitado

- La orden debe ser invitada.
- Debe existir cookie invitada.
- El hash debe coincidir con `guestAccessTokenHash`.
- Cualquier diferencia recibe `404`.

### 9.3 Administración

- No usa las reglas de comprador.
- Accede mediante endpoints separados y permisos.

Responder `404` ante falta de propiedad evita revelar que una referencia o ID existe.

## 10. Contratos compartidos

### 10.1 Estados

`OrderStatus` conserva:

```ts
type OrderStatus =
  | "pending"
  | "paid"
  | "preparing"
  | "shipped"
  | "delivered"
  | "cancelled";
```

Se agrega un tipo de pago seguro para UI:

```ts
type PaymentStatus =
  | "pending"
  | "approved"
  | "declined"
  | "voided"
  | "error";

interface PaymentSummaryDTO {
  provider: string;
  status: PaymentStatus;
  providerTxId: string | null;
}
```

### 10.2 Listado administrativo

```ts
interface OrderCustomerSummaryDTO {
  id: string | null;
  fullName: string;
  email: string | null;
  phone: string | null;
  isGuest: boolean;
}

interface OrderListItemDTO {
  id: string;
  reference: string;
  status: OrderStatus;
  customer: OrderCustomerSummaryDTO;
  payment: PaymentSummaryDTO | null;
  total: number;
  createdAt: string;
}

interface OrderPageDTO {
  items: OrderListItemDTO[];
  total: number;
  page: number;
  pageSize: number;
}
```

El listado no contiene dirección completa, artículos ni `Payment.rawPayload`.

### 10.3 Detalle administrativo

```ts
interface OrderAdminDTO extends OrderDTO {
  customer: OrderCustomerSummaryDTO;
  payment: PaymentSummaryDTO | null;
  allowedNextStatuses: OrderStatus[];
}
```

`allowedNextStatuses` se calcula en backend desde las transiciones administrativas. Para esta versión solo puede contener `preparing`, `shipped` o `delivered`.

`OrderDTO` continúa siendo el contrato del comprador y no incluye información interna del webhook.

## 11. API

### 11.1 Storefront

| Método | Ruta | Acceso | Resultado |
|---|---|---|---|
| `POST` | `/store/orders` | público con auth opcional | Crea una orden desde el carrito y vincula su propietario. |
| `GET` | `/store/orders/:reference` | público con auth opcional y propiedad obligatoria | Detalle autorizado para confirmación. |
| `POST` | `/store/payments/intent/:reference` | público con auth opcional y propiedad obligatoria | Intent solo para una orden propia en `pending`. |
| `GET` | `/me/orders` | autenticado | Historial del usuario. |
| `GET` | `/me/orders/:id` | autenticado y propietario | Detalle protegido desde Mi cuenta. |

El intent deja de ser `GET` porque genera material de pago y exige validación de propiedad.

### 11.2 Admin

| Método | Ruta | Permiso | Resultado |
|---|---|---|---|
| `GET` | `/admin/orders` | `orders:read` | Resultado paginado y filtrado. |
| `GET` | `/admin/orders/:id` | `orders:read` | Detalle administrativo. |
| `PATCH` | `/admin/orders/:id/status` | `orders:write:status` | Avanza un paso de fulfillment. |

### 11.3 Query del listado

```ts
interface ListOrdersQuery {
  status?: OrderStatus;
  search?: string;
  from?: string;     // ISO date
  to?: string;       // ISO date
  page?: number;     // default 1, min 1
  pageSize?: number; // default 20, min 1, max 100
}
```

Reglas:

- `search` se normaliza y limita a 100 caracteres.
- Busca por referencia, nombre, correo o teléfono.
- `from` incluye el inicio del día indicado en `America/Bogota`, convertido a UTC para consultar la base de datos.
- `to` incluye el final del día indicado en `America/Bogota`, convertido a UTC para consultar la base de datos.
- Resultados ordenados por `createdAt desc`.
- Fechas inválidas o `from > to` responden `400`.

## 12. Panel administrativo

La superficie extiende los tokens, componentes y lenguaje visual existentes en `apps/admin`; no crea una identidad paralela.

### 12.1 Navegación y rutas

- Entrada `Pedidos` visible con `orders:read` o `*`.
- `/pedidos`: listado.
- `/pedidos/:id`: detalle.
- Se conserva la misma navegación en sidebar y diálogo móvil.

### 12.2 Listado `/pedidos`

Cabecera:

- `h1` "Pedidos";
- texto "Consulta compras y gestiona su preparación y entrega";
- sin acción "Nuevo".

Controles:

- búsqueda con debounce;
- filtro de estado;
- fecha desde;
- fecha hasta;
- limpiar filtros.

Tabla desktop:

1. Referencia.
2. Fecha.
3. Cliente.
4. Pago.
5. Estado del pedido.
6. Total.
7. Ver detalle.

La tabla usa paginación de 20 filas y un contenedor de overflow horizontal que no ensancha el layout.

En móvil cada pedido se presenta como card:

- referencia y estado;
- fecha y cliente;
- pago y total;
- acción de detalle de al menos 44 px.

Los filtros se apilan y permanecen en el estado de la ruta al volver de un detalle durante la misma sesión.

### 12.3 Detalle `/pedidos/:id`

Cabecera:

- volver al listado;
- referencia como `h1`;
- fecha y estado;
- acciones permitidas.

Progreso:

```text
Pagado → En preparación → Enviado → Entregado
```

No se muestran fechas por etapa porque el modelo no almacena historial. `pending` muestra "Esperando confirmación de Wompi" y `cancelled` se presenta como estado terminal separado.

Secciones:

- productos: nombre snapshot, cantidad, precio unitario y total de línea;
- resumen: subtotal, envío y total;
- cliente: nombre, correo y teléfono;
- entrega: destinatario, teléfono, dirección, ciudad, notas y método;
- pago: proveedor, estado y transaction ID.

Desktop usa contenido principal para productos y totales, con una columna secundaria para cliente, entrega y pago. Móvil apila todas las secciones.

### 12.4 Acciones

- `paid`: "Marcar en preparación".
- `preparing`: "Marcar como enviado".
- `shipped`: "Marcar como entregado".
- `pending`, `delivered` y `cancelled`: sin acciones.

No hay selector arbitrario, aprobación manual de pago, rechazo manual ni cancelación.

Durante una mutación:

- botones deshabilitados;
- feedback visible;
- anuncio mediante `aria-live`;
- invalidación del detalle y listado tras éxito;
- ante error se conserva el estado anterior y se vuelve a consultar el detalle.

### 12.5 Estados de UI

- carga inicial con estructura skeleton;
- lista general vacía;
- filtros sin coincidencias con acción para limpiar;
- error de red con reintento;
- `403` con mensaje de permisos;
- pedido inexistente con retorno al listado;
- transición desactualizada con explicación y refetch.

## 13. Storefront

### 13.1 Confirmación

- Conserva la ruta `/checkout/confirmacion?id=<reference>`.
- Consulta el endpoint por referencia con credenciales.
- El backend decide si la sesión o cookie es propietaria.
- Mantiene polling cada tres segundos solo mientras `status === "pending"`.
- Diferencia carga, no encontrado/acceso rechazado, pago pendiente, pago confirmado y pago no completado.

### 13.2 Mi cuenta

- `/mi-cuenta/pedidos` conserva el historial.
- "Ver detalle" navega a `/mi-cuenta/pedidos/:id`.
- La nueva ruta usa `GET /me/orders/:id`.
- El layout de cuenta conserva su guard y redirección a login.

### 13.3 Intent

- Checkout cambia de `api.get` a `api.post` para solicitar el intent.
- Conserva el redirect construido desde los datos firmados del backend.
- Los errores de propiedad o estado impiden redirigir y muestran un mensaje accionable.

## 14. Manejo de errores

| Caso | Respuesta backend | Comportamiento UI |
|---|---|---|
| Orden ajena o cookie distinta | `404` | No revela existencia; ofrece volver. |
| Admin no autenticado | `401` | Flujo de sesión existente. |
| Sin permiso | `403` | Mensaje de acceso insuficiente. |
| Query inválida | `400` | Conserva filtros y muestra corrección. |
| Orden no pending al pedir intent | `400` | No redirige; consulta estado actual. |
| Transición administrativa inválida | `400` | Conserva detalle y hace refetch. |
| Red o servidor | `5xx` o fallo fetch | Mensaje claro y reintento. |
| Webhook con firma inválida | `401` | Sin cambio de orden o pago. |
| Webhook con monto o moneda distintos | `400` | Sin cambio de orden, pago o inventario. |
| Transacción no conciliable con Wompi | `4xx/5xx` | Sin cambio; Wompi puede reintentar el evento. |
| Webhook repetido | `2xx` idempotente | Sin segundo descuento de stock. |
| Webhooks concurrentes del mismo evento | `2xx` idempotente | Un solo procesamiento y un solo descuento de stock. |

## 15. Estrategia TDD

### 15.1 API unitarias

- hash y comparación del token invitado;
- escritura del hash al crear orden invitada;
- propiedad autenticada e invitada;
- intent autorizado y solo para `pending`;
- filtros, búsqueda y paginación Prisma;
- DTOs compactos y ausencia de `rawPayload`;
- transiciones administrativas permitidas y rechazadas;
- `allowedNextStatuses` consistente con el backend.

### 15.2 API E2E

- invitado propietario frente a otra cookie;
- usuario propietario frente a otro usuario;
- `401` administrativo anónimo;
- `403` sin permiso;
- lectura con `orders:read`;
- escritura con `orders:write:status`;
- rechazo de aprobación y cancelación manual;
- regresión completa de webhook Wompi: referencia canónica obtenida por ID firmado, idempotencia secuencial y concurrente, conciliación de monto/moneda, recuperación `cancelled → paid` y precedencia de aprobación.

### 15.3 Admin

Se extiende Vitest con Testing Library y JSDOM para probar comportamiento React:

- serialización de filtros;
- carga, error, vacío y resultados;
- tabla y navegación;
- detalle y secciones;
- única siguiente acción permitida;
- ausencia de aprobación y cancelación;
- mutación, deshabilitación, éxito y error;
- navegación visible por permisos.

### 15.4 Storefront

Se agrega Vitest con Testing Library y JSDOM para probar:

- intent mediante `POST`;
- detalle autenticado;
- enlace desde historial;
- estados de confirmación;
- polling exclusivamente en `pending`;
- error de acceso sin revelar datos.

## 16. Verificación

Comandos finales:

```bash
pnpm --filter @bymariap/api test
pnpm --filter @bymariap/api test:e2e
pnpm --filter @bymariap/api typecheck
pnpm --filter @bymariap/api build

pnpm --filter @bymariap/admin test
pnpm --filter @bymariap/admin typecheck
pnpm --filter @bymariap/admin build

pnpm --filter @bymariap/storefront test
pnpm --filter @bymariap/storefront typecheck
pnpm --filter @bymariap/storefront build
```

Revisión responsive:

- listado y detalle admin en escritorio y móvil;
- filtros y orden de foco por teclado;
- tabla contenida sin desbordar el shell;
- cards y acciones móviles de al menos 44 px;
- estados comprensibles sin depender solo del color;
- feedback de cambios anunciado con `aria-live`;
- confirmación y detalle de cuenta en storefront.

La revisión visual se realiza en una pasada conjunta desktop/móvil, una corrección agrupada y una confirmación final.

## 17. Criterios de aceptación

- Ninguna orden puede consultarse únicamente con una referencia.
- Un invitado solo accede con la cookie que originó su orden.
- Un cliente autenticado solo accede a sus pedidos.
- Guards y permisos globales están activos.
- El admin lista, busca, filtra y pagina pedidos.
- El admin consulta artículos, totales, cliente, entrega y resumen del pago.
- El admin solo ejecuta `paid → preparing → shipped → delivered`.
- Wompi conserva autoridad exclusiva sobre `pending → paid/cancelled` y la recuperación `cancelled → paid` ante un `APPROVED` posterior.
- `Payment.rawPayload` nunca se expone.
- Checkout de usuario e invitado continúa redirigiendo a Wompi.
- El webhook aprobado obtiene de Wompi la referencia canónica mediante el ID firmado, descuenta inventario una sola vez incluso con entregas concurrentes, concilia monto/moneda y no puede ser degradado por un rechazo tardío.
- Listado y detalle son operables en escritorio y móvil.
- Pruebas, typechecks y builds definidos en la sección 16 terminan sin fallos.

## 18. Riesgos conocidos aceptados

- Dos órdenes pendientes concurrentes pueden superar el stock disponible porque no existe reserva.
- El carrito se vacía antes de la aprobación del pago.
- Las órdenes pendientes no expiran automáticamente.
- Un invitado que pierde la cookie no puede recuperar su orden en esta versión.
- No existe historial por etapa ni identidad del operador que avanzó fulfillment.
- Pedidos invitados históricos dejan de ser consultables en storefront al cerrar el acceso público.

Estos riesgos no bloquean esta entrega porque fueron excluidos explícitamente del alcance, pero deben permanecer visibles para fases posteriores.

## 19. Decisiones cerradas

- Se extiende la identidad visual existente del admin.
- No se utiliza acompañamiento visual ni se crea una nueva identidad.
- El volumen objetivo inicial es menor a 50 pedidos diarios.
- La cancelación manual no forma parte del módulo.
- No quedan decisiones funcionales abiertas para redactar el plan de implementación.
