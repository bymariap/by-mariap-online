# Inventario de pendientes — Storefront y MVP

- **Fecha original:** 2026-06-05 · **Actualizado:** 2026-11-28
- **Fase:** Investigación (sin cambios de código)
- **Base revisada:** `main` en `ceb3979` (cierre de pagos e inventario) más el árbol de trabajo local
  sin commitear de `docs/project-handoff`. Cuando un punto solo está resuelto en el árbol local se indica.
- **Contexto:** Auditoría de marcadores `TODO(backend)` y `TODO(asset)` en `apps/storefront/src` tras la
  alineación de diseño SP1–SP5 (decisiones D3/D4 de [triage](./2026-06-01-storefront-design-decisions.md)),
  ampliada con placeholders sin marcador y con los pendientes del MVP fuera del storefront.
- **Referencia:** [Auditoría de diseño](./2026-06-01-storefront-design-audit.md) · Specs en `docs/superpowers/specs/` ·
  [Arquitectura](../../specs/2026-05-14-architecture-design.md)

---

## 1. Placeholders del storefront con marcador `TODO`

Los 13 marcadores originales siguen en el código; ninguno se ha resuelto. Líneas según `main`.

| ID | Marcador | Archivo : línea | Tipo | Sección / UI | Qué falta en el sistema | Esfuerzo est. | Dependencias |
|----|----------|-----------------|------|--------------|-------------------------|---------------|--------------|
| T-B1 | `TODO(backend): galería real de transformaciones (antes/después)` | `app/page.tsx:107` | BACKEND | Home — sección "Nuestras transformaciones" (3 cajas placeholder aspect-[4/5]) | Nuevo modelo `Transformation` (before/afterImageUrl, caption?, publishedAt); migración Prisma; endpoint público `GET /store/transformations`; CRUD admin; DTO; carpeta nueva en `POST /admin/uploads` | M | ninguna |
| T-B2 | `TODO(backend): dirección guardada del usuario` | `app/mi-cuenta/page.tsx:40` | BACKEND | Mi cuenta — sub-sección "Dirección de Envío" (3 skeleton bars) | Almacenamiento de la dirección en `User` (forma según Q4); migración; endpoints `GET /me/address` + `PUT /me/address`; DTO + validación | S–M | ninguna |
| T-B3 | `TODO(backend): cambio de contraseña` | `app/mi-cuenta/page.tsx:51` | BACKEND | Mi cuenta — sub-sección "Seguridad" (botón deshabilitado) | Endpoint `POST /me/change-password`; DTO `{ currentPassword, newPassword }`; verificación bcrypt + hash nuevo; revocar refresh tokens | S | ninguna |
| T-B4 | `TODO(backend): filtro por objetivo (no existe el atributo en el modelo)` | `components/catalog-filters-placeholder.tsx:6` | BACKEND | Catálogo — sidebar filtro "Objetivo" (3 checkboxes inertes: Crecimiento/Definición/Hidratación) | Campo `objetivo` en `Product` (tipo según Q2); migración; parámetro `objetivo?` en `ListProductsQuery`; filtrado en `ProductsService.findPublic()`; exposición en `ProductDTO`; admin UI para asignarlo | M | T-B5 (misma PR de filtros) |
| T-B5 | `TODO(backend): filtro por precio (el filtrado debe hacerse en backend)` | `components/catalog-filters-placeholder.tsx:22` | BACKEND | Catálogo — sidebar filtro "Precio" (range slider inerte $0–$500.000) | Parámetros `minPriceCop?` e `maxPriceCop?` en `ListProductsQuery` (hoy solo `status`, `categorySlug`, `search`); cláusula en `findPublic()`; sin migración | XS–S | ninguna |
| T-B6 | `TODO(backend): pasos de uso del producto` | `components/product-detail-placeholders.tsx:8` | BACKEND | Detalle producto — sección "¿Cómo usar?" (3 skeleton cards) | `usageSteps` en `Product` (`{ stepNumber, title, body }`, forma según Q1); migración; exponer en `ProductDTO`; admin UI para editar | M | T-B7, T-B9 (misma migración) |
| T-B7 | `TODO(backend): ingredientes clave` | `components/product-detail-placeholders.tsx:25` | BACKEND | Detalle producto — sección "Ingredientes Clave" (2 skeleton cards) | `ingredients` en `Product` (`{ name, description }`) | M | T-B6 |
| T-B8 | `TODO(backend): reseñas / experiencias reales` | `components/product-detail-placeholders.tsx:39` | BACKEND | Detalle producto — sección "Experiencias Reales" (2 skeleton review cards) | Nuevo modelo `ProductReview { id, productId, customerId?, reviewerName, rating, body, status(pending/approved), createdAt }`; migración; endpoint público `GET /store/products/:slug/reviews` (solo aprobadas); moderación admin; DTO | L | ninguna (agrupación según Q3) |
| T-B9 | `TODO(backend): preguntas frecuentes` | `components/product-detail-placeholders.tsx:68` | BACKEND | Detalle producto — sección "Preguntas Frecuentes" (4 skeleton rows) | `faqs` en `Product` (`{ question, answer, sortOrder }`) | S | T-B6 |
| T-A1 | `TODO(asset): imagen de fondo del hero` | `app/page.tsx:48` | ASSET | Home — Hero (div placeholder `absolute inset-0 bg-muted`) | Imagen del hero (fotografía del estudio/modelo) aprox. 16:9; reemplazar div por `<Image fill>` con `object-cover`; scrim (gradiente) para contraste; origen según Q5 | XS (frontend) | Imagen disponible |
| T-A2 | `TODO(asset): imagen del estudio` | `app/page.tsx:155` | ASSET | Home — Services banner (div placeholder `absolute inset-0 bg-muted opacity-60`) | Imagen del estudio/atelier; misma mecánica que T-A1 | XS (frontend) | Imagen disponible |
| T-A3 | `TODO(asset): imagen de categoría` | `components/empty-cart-suggestions.tsx:25` | ASSET | Carrito vacío — sugerencias por categoría (div placeholder `aspect-[4/5] bg-muted`) | Campo `imageUrl String?` en `Category` + migración + `CategoryDTO`; carpeta `categories` en `POST /admin/uploads` (hoy solo `products` y `avatars`); `ImageUpload` en el formulario de categoría; frontend: `<Image>` si existe, placeholder si es null | S | ninguna |
| T-A4 | `TODO(asset): foto del especialista (placeholder cuando avatarUrl es null)` | `components/specialist-card.tsx:17` | ASSET | Home / cualquier `SpecialistCard` (círculo vacío cuando `avatarUrl` es null) | Solo frontend: iniciales o ícono SVG cuando `avatarUrl` es null. El admin ya sube avatares desde el formulario de especialista | XS (frontend) | ninguna |

---

## 2. Placeholders del storefront sin marcador (nuevos en esta revisión)

| ID | Archivo : línea (`main`) | Tipo | Qué se ve | Qué falta | Esfuerzo est. |
|----|--------------------------|------|-----------|-----------|---------------|
| T-F1 | `app/mi-cuenta/page.tsx:30` | FRONTEND | Botón "Guardar cambios" de Información Personal deshabilitado; los datos son de solo lectura | `PATCH /me` (`UpdateMeDto`: `fullName`, `phone`) ya existe; falta formulario editable (React Hook Form + Zod), mutación e invalidación de `useMe` | XS–S |
| T-F2 | `components/footer.tsx:19`, `:26` | CONTENIDO | Íconos de Instagram y WhatsApp con `href="#"` | URLs reales de Instagram y `wa.me` del negocio; abrir en pestaña nueva con `rel="noreferrer"` | XS |
| T-F3 | `app/layout.tsx:27-28`, `components/footer.tsx:11`, `:60-63`, `:73` | CONTENIDO | Marca anterior "Cejas Medellín Studio" en el título del sitio, el footer, el correo de contacto y el copyright (© 2025) | Cambiar a By MariaP. El árbol local ya corrige eslogan, dirección y correo del footer (con un espacio sobrante en `mailto:` que hay que quitar); siguen pendientes en ambos el título en `layout.tsx` y el copyright | XS |
| T-F4 | — (no existe ruta) | BACKEND + FRONTEND | No hay forma de que un visitante cree su cuenta; `/auth` solo tiene `login`, `refresh` y `logout` | Auto-registro público según [spec aprobada](../specs/2026-06-03-public-customer-registration-design.md) (sin plan de implementación) | M |

---

## 3. Pendientes del MVP fuera del storefront

No son placeholders de UI, pero bloquean cerrar el MVP definido en la
[arquitectura](../../specs/2026-05-14-architecture-design.md).

| ID | Área | Estado | Qué falta | Referencia |
|----|------|--------|-----------|------------|
| M-1 | Ficha del cliente (`client-record`) | Sin implementar | Modelo `ClientRecord` con campos cifrados AES-256-GCM (`CLIENT_RECORD_ENCRYPTION_KEY`), scoping `:own_assigned`, UI admin de fichas | Arquitectura §4.12 · [Plan fase 6](../plans/2026-05-14-phase6-client-record-notifications.md) |
| M-2 | Consentimientos y auditoría de acceso | Modelos `Consent` y `DataAccessLog` en el esquema, sin uso en el código | Versiones de política, aceptación desde storefront, re-aceptación, registro de cada acceso a la ficha. Bloquea T-F4 | Arquitectura §9 · Plan fase 6 |
| M-3 | Derecho al olvido | Sin implementar | `DELETE /me/account` con borrado real y conservación solo de agregados anónimos; botón en Mi cuenta | Arquitectura §9 · Plan fase 6 |
| M-4 | Recordatorios por WhatsApp (`notifications`) | Sin implementar | `GET /admin/notifications/whatsapp-reminders`, cron diario 8 a. m. COT, tarjetas con enlace `wa.me` en el admin | Arquitectura §4.13 · Plan fase 6 |
| M-5 | Analítica | Sin implementar, sin plan | `GET /admin/analytics/dashboard` (ventas y citas por día, top productos y servicios) y pantalla de dashboard en el admin | Arquitectura §4.14 |
| M-6 | Integración continua | `.github/workflows/ci.yml` y configs de ESLint (`apps/*/.eslintrc.*`) sin seguimiento en git; 26 archivos modificados sin commitear | Commitear por partes, confirmar `pnpm typecheck && pnpm lint && pnpm test && pnpm build` en verde desde un checkout limpio (la verificación del 2026-09-05 quedó 2 PASS / 8 BLOCKED en los comandos canónicos) | [Evidencia de cierre](../../runbooks/payments-inventory-mvp-closure-evidence.md) |
| M-7 | Despliegue y corte | Nada desplegado con el release de pagos e inventario | Variables reales en Railway/Vercel; si hay base de producción con pedidos, ejecutar el [runbook de corte](../../runbooks/payments-inventory-cutover.md) (solo un operador); QA de punta a punta con Wompi sandbox | Runbook de corte |

---

## 4. Resuelto desde la versión original

- **Pipeline de subida de imágenes:** la versión de 2026-06-05 indicaba que no existía y recomendaba URLs
  manuales. Hoy existe la subida a Cloudflare R2 ([spec](../specs/2026-07-17-file-storage-r2-design.md)):
  `POST /admin/uploads` (permiso `media:write`) y el componente `ImageUpload` del admin, usado en productos y
  especialistas. Los pendientes que lo reutilizan son T-A3 y T-B1.

---

## 5. Decisiones abiertas (a resolver en brainstorming)

| # | Pregunta | Opciones | Impacto |
|---|----------|----------|---------|
| Q1 | ¿`usageSteps`/`ingredients`/`faqs` como JSON en `Product` o como tablas relacionadas? | JSON: más simple, menos flexible. Tablas: reordenable, indexable, pero más migración. | T-B6, T-B7, T-B9 |
| Q2 | ¿`objetivo` como enum Prisma o `String?` libre? | Enum: type-safe, filtros exactos. String libre: más flexible pero necesita UI de opciones fijas. | T-B4 |
| Q3 | ¿Reseñas (T-B8) junto a T-B6/T-B7/T-B9 o como sub-proyecto independiente? | Junto: una iteración de producto. Separado: la moderación añade complejidad. | Planificación |
| Q4 | ¿Dirección como JSON en `User` o modelo `UserAddress`? | JSON: suficiente para el MVP (múltiples direcciones está fuera del MVP). Modelo: más flexible. | T-B2 |
| Q5 | ¿T-A1/T-A2 como archivos en `/public` o URLs configurables en admin? | `/public`: más simple. Admin: cambios sin deploy; viable con el pipeline R2. | Desacoplamiento deploy vs. contenido |
| Q6 | ¿Analítica (M-5) entra al lanzamiento o se difiere? | Dentro: cumple la arquitectura. Diferida: no bloquea vender ni agendar. | Alcance del MVP |

---

## 6. Orden sugerido

| Orden | Sub-proyecto | Pendientes | Esfuerzo total est. |
|-------|-------------|------------|---------------------|
| 1 | **Base para lanzar** — commits locales, CI en verde, marca correcta | M-6, T-F2, T-F3 | S (horas) |
| 2 | **Perfil de usuario** — editar datos, contraseña, dirección | T-F1, T-B3, T-B2 | S–M (1 día) |
| 3 | **Filtros de catálogo** — precio + objetivo | T-B5, T-B4 | S–M (1 día) |
| 4 | **Assets estáticos** — hero, banner, avatar fallback | T-A1, T-A2, T-A4 | XS–S (depende de las imágenes) |
| 5 | **Habeas Data y notificaciones** (fase 6) | M-1, M-2, M-3, M-4 | L |
| 6 | **Registro público** | T-F4 | M |
| 7 | **Despliegue y corte** | M-7 | S–M + ventana de mantenimiento |
| 8 | **Enriquecimiento de producto** — uso, ingredientes, FAQ | T-B6, T-B7, T-B9 | M (1–2 días) |
| 9 | **Categorías con imagen** | T-A3 | S |
| 10 | **Analítica** | M-5 | M |
| 11 | **Galería de transformaciones** | T-B1 | M–L |
| 12 | **Reseñas de producto** | T-B8 | L |

> Borrador. Prioriza primero lo que deja controles inertes o datos legales incompletos en producción
> (botones deshabilitados, filtros que no filtran, Habeas Data) y después el contenido. La priorización
> final se acuerda en brainstorming.
