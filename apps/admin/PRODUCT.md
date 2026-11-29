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
- El trabajo principal sobre pedidos es avanzar `paid → preparing → shipped → delivered`, resolver casos `payment_review` y localizar pedidos por referencia o cliente para soporte.
- Wompi es la única autoridad para declarar un pago aprobado o fallido; el personal administrativo puede cancelar la orden y registrar un reembolso ya ejecutado, pero no inventar ni modificar el resultado financiero del proveedor.
- Administración y finanzas trabajan sobre el mismo dominio de pedidos, con capacidades determinadas por permisos.

## Capabilities and Constraints

- El panel existente usa React, TypeScript, Vite, React Router y TanStack Query; el backend usa NestJS y Prisma.
- El backend es la autoridad de autenticación, permisos y transiciones válidas de estado.
- El MVP del módulo de pedidos incluye listado paginado, búsqueda, filtros, detalle, resumen seguro del pago, reserva y expiración de inventario, transiciones permitidas, cancelación administrativa y registro manual de reembolsos.
- El detalle de un pedido debe proteger los datos personales del comprador tanto para usuarios autenticados como para invitados.
- La reserva, expiración, cancelación, devolución de inventario y registro de reembolso siguen la especificación `docs/superpowers/specs/2026-09-01-payments-inventory-mvp-closure-design.md`.
- Número de guía, integración con transportadora, devoluciones posteriores al envío, factura imprimible, reembolso automático y correos transaccionales quedan fuera del MVP.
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
