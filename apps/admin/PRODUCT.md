# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- El usuario principal del panel es el personal de administración de By MariaP, que opera catálogo, clientes, especialistas, servicios, agenda, citas y pedidos.
- El personal de finanzas es usuario secundario del módulo de pedidos y puede consultar pedidos y actualizar sus estados cuando sus permisos lo permiten.
- Los especialistas usan las superficies existentes de agenda y citas; no son operadores del módulo de pedidos.

## Product Purpose

El panel permite operar desde un solo lugar la venta online de productos y la prestación de servicios de By MariaP. Para pedidos, el resultado esperado es que el equipo detecte compras pagadas, encuentre rápidamente un caso de soporte y mueva cada pedido por su proceso de preparación, envío y entrega sin perder contexto del cliente, pago o inventario.

## Positioning

El producto reúne en una sola operación interna el comercio de productos, la agenda de especialistas y las citas de servicios de By MariaP, con checkout en COP y pagos mediante Wompi.

## Operating Context

- La interfaz y la terminología operativa están en español.
- Los importes se expresan en pesos colombianos (COP).
- El volumen inicial esperado es bajo o medio: menos de 50 pedidos diarios.
- El trabajo principal sobre pedidos es avanzar `paid → preparing → shipped → delivered` y localizar pedidos por referencia o cliente para soporte.
- Wompi es la única autoridad para resolver `pending → paid` o `pending → cancelled`; el personal administrativo no confirma ni rechaza pagos manualmente.
- Administración y finanzas trabajan sobre el mismo dominio de pedidos, con capacidades determinadas por permisos.

## Capabilities and Constraints

- El panel existente usa React, TypeScript, Vite, React Router y TanStack Query; el backend usa NestJS y Prisma.
- El backend es la autoridad de autenticación, permisos y transiciones válidas de estado.
- La primera versión del módulo de pedidos incluye listado paginado, búsqueda, filtros, detalle, resumen seguro del pago y transiciones permitidas.
- El detalle de un pedido debe proteger los datos personales del comprador tanto para usuarios autenticados como para invitados.
- Número de guía, integración con transportadora, devoluciones, factura imprimible, reserva de inventario, expiración de órdenes y correos transaccionales quedan fuera de esta primera versión.
- La cancelación manual queda fuera de la primera versión hasta que existan motivo, auditoría, política de devolución de inventario y proceso de reembolso.
- La superficie debe ser operable tanto en escritorio como en pantallas móviles sin perder acciones esenciales.

## Brand Commitments

- El nombre del producto es By MariaP.
- Las nuevas superficies del admin deben extender la implementación visual y los componentes existentes; no deben introducir una identidad paralela.
- La interfaz usa lenguaje directo y operativo, sin afirmaciones comerciales inventadas.

## Evidence on Hand

- Contratos y estados de pedidos: `packages/types/src/index.ts`.
- Dominio de pedidos: `apps/api/src/modules/orders/`.
- Pago Wompi: `apps/api/src/modules/payments/`.
- Flujo de compra: `apps/storefront/src/app/checkout/`.
- Historial de cliente: `apps/storefront/src/app/mi-cuenta/pedidos/`.
- Patrones del panel: `apps/admin/src/features/`, `apps/admin/src/components/` y `apps/admin/src/index.css`.
- No hay guías de transportadora, facturas ni activos específicos de pedidos disponibles; no deben fabricarse.

## Product Principles

1. Priorizar la siguiente acción operativa y hacer visible por qué está disponible.
2. Proteger los datos personales y revelar solo lo necesario para cada rol y contexto.
3. Mantener al backend como autoridad de permisos, pagos y transiciones de estado.
4. Favorecer búsqueda, lectura y recuperación rápida sobre decoración o densidad innecesaria.
5. Diseñar los estados vacío, carga, error y acceso denegado como partes normales del producto.
