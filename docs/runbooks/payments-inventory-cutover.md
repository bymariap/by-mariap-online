# Despliegue de pagos e inventario a producción

Checklist para el primer despliegue de esta versión. Producción todavía no tiene
compras reales: los pedidos, pagos y carritos existentes son de prueba y se
descartan. **Lo único que se conserva son los productos** (con sus categorías,
imágenes y stock), además de usuarios, roles y servicios, que no se tocan.

El despliegue no aplica migraciones por sí solo: `railway.toml` y el `Dockerfile`
sólo arrancan `node dist/main.js`. La API nueva no funciona sobre la base sin
migrar, así que el paso 4 es obligatorio y va antes del paso 5.

## 1. Respaldo y foto de los productos

- Tomar un respaldo completo de la base (`pg_dump`) y comprobar que se puede
  restaurar. Verificar el destino de `DATABASE_URL` sin publicar credenciales.
- Guardar la foto de control de los productos:

```sql
SELECT count(*) AS productos, sum("stockQuantity") AS stock_total,
       count(*) FILTER (WHERE status = 'published') AS publicados
FROM "Product";
SELECT count(*) AS categorias FROM "Category";
SELECT count(*) AS producto_categoria FROM "ProductCategory";
-- Huella de cada producto: debe ser idéntica en el paso 6.
SELECT md5(string_agg(id || ':' || name || ':' || slug || ':' || "priceCop" || ':' ||
           "stockQuantity" || ':' || status || ':' || array_to_string("imageUrls", ','),
           '|' ORDER BY id)) AS productos_md5
FROM "Product";
```

## 2. Detener la API

Detener el servicio de la API en Railway para que no entren pedidos ni webhooks
mientras se migra.

## 3. Borrar los datos de prueba de pedidos y carritos

Ejecutar en una transacción, **antes de migrar** (con el esquema actual):

```sql
BEGIN;
DELETE FROM "Order";       -- borra en cascada OrderItem y Payment
DELETE FROM "Cart";        -- borra en cascada CartItem
DELETE FROM "WebhookLog";
COMMIT;
```

Ninguna de estas tablas borra productos: `OrderItem` y `CartItem` sólo apuntan a
`Product`. El stock no cambia. Si las compras de prueba descontaron unidades y se
quiere el stock real, ajustarlo después desde el admin (queda auditado como
`manual_adjustment`).

Con la base sin pedidos no hace falta ejecutar `inventory:backfill`.

## 4. Aplicar las migraciones

Desde `apps/api` del release, apuntando a producción:

```sh
pnpm exec prisma migrate deploy
```

Debe terminar con exit 0 y dejar aplicadas todas las migraciones hasta
`20260906000000_fix_preconsumed_reservation_consumed_at`. Ninguna migración de
esta versión borra ni modifica filas de `Product`.

## 5. Desplegar la API nueva

- Variables: `ORDER_RESERVATION_TTL_MINUTES` (entero positivo, default 30),
  `WOMPI_PUBLIC_KEY`, `WOMPI_INTEGRITY_SECRET`, `WOMPI_EVENT_SECRET`,
  `WOMPI_API_URL` y, opcional, `ORDER_OPERATIONS_ALERT_AGE_MINUTES` (default 60).
- **No ejecutar el seed** en producción: reescribe los permisos de los roles y,
  con `SEED_DEMO_DATA=true`, crea productos de demostración. El rol admin ya
  tiene `*`; si otro rol necesita cancelar o registrar reembolsos, asignarle
  `orders:write:cancel` / `orders:write:refund` de forma puntual.

## 6. Verificar

- Repetir las consultas del paso 1: mismos productos, mismo stock total, mismos
  publicados, mismas categorías y la misma huella `productos_md5`.
- `SELECT count(*) FROM "Order";` debe ser 0 antes de la primera compra.
- El catálogo del storefront carga y el admin lista productos y pedidos.
- Crear un pedido de prueba sin completar el pago en Wompi: el stock del
  producto baja en la cantidad reservada. Cancelarlo desde el admin y comprobar
  que el stock vuelve a su valor.

## Si algo falla

Restaurar el respaldo del paso 1 y volver a desplegar el release anterior. Como no
hay compras reales, no se pierde nada que importe: los productos vuelven a estar
como en la foto del paso 1.
