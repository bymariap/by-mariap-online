# By MariaP — plataforma de comercio y citas

Monorepo de la plataforma online de **By MariaP** (estudio de cejas y pestañas en Medellín):
tienda de productos con pagos Wompi, agendamiento de servicios con especialistas y un
panel interno para operar catálogo, agenda, pedidos, inventario y usuarios.

Las decisiones de diseño están en
[docs/specs/2026-05-14-architecture-design.md](docs/specs/2026-05-14-architecture-design.md).

## Contenido

- [Funcionalidades](#funcionalidades)
- [Arquitectura](#arquitectura)
- [Requisitos](#requisitos)
- [Inicio rápido](#inicio-rápido)
- [Variables de entorno](#variables-de-entorno)
- [Scripts](#scripts)
- [Pruebas](#pruebas)
- [Integración continua](#integración-continua)
- [Despliegue](#despliegue)
- [API](#api)
- [Estructura del repositorio](#estructura-del-repositorio)
- [Documentación](#documentación)
- [Contribuir](#contribuir)

## Funcionalidades

**Storefront (clientes)**

- Catálogo de productos con categorías, detalle y carrito (invitado o autenticado).
- Checkout con envío por zona o recogida en tienda y pago con Wompi (PSE, tarjeta, Nequi, Bancolombia).
- Catálogo de servicios, disponibilidad por especialista y reserva de citas.
- Mi cuenta: perfil, pedidos (con estados de expiración, revisión y reembolso) y citas.
- Política de tratamiento de datos (Habeas Data, Ley 1581/2012).

**Panel administrativo (staff)**

- Productos, categorías, servicios, especialistas y usuarios, con carga de imágenes a Cloudflare R2.
- Agenda/calendario de citas y disponibilidad de especialistas.
- Pedidos: búsqueda, filtros, detalle, transiciones `paid → preparing → shipped → delivered`,
  resolución de `payment_review`, cancelación administrativa y registro manual de reembolsos.
- Usuarios con asignación de rol; el acceso a cada sección depende de los permisos del rol.

**API**

- Autenticación con JWT en cookies `httpOnly` (access 1 h, refresh 7 días) y RBAC con permisos
  `recurso:accion[:scope]`.
- Reserva de inventario al crear la orden, expiración automática (TTL configurable) y webhook
  Wompi idempotente. Reglas completas en el
  [addendum de pagos e inventario](docs/superpowers/specs/2026-09-01-payments-inventory-mvp-closure-design.md).

Fuera del MVP: variantes de producto, cupones, impuestos discriminados, facturación electrónica
DIAN, integración con transportadoras y reembolsos automáticos.

## Arquitectura

```text
                ┌────────────────────┐        ┌────────────────────┐
  Clientes ───▶ │ Storefront         │        │ Admin              │ ◀─── Staff
                │ Next.js 15 (Vercel)│        │ Vite + React (Vercel)
                └─────────┬──────────┘        └─────────┬──────────┘
                 /api/* (rewrite)                       │ fetch con credenciales
                          ▼                             ▼
                ┌──────────────────────────────────────────────────┐
  Wompi ──────▶ │ API NestJS (Railway)  ── Prisma ──▶ PostgreSQL 16 │
  (webhook)     │                       ── S3 SDK ──▶ Cloudflare R2 │
                └──────────────────────────────────────────────────┘
```

| Capa | Tecnología |
|---|---|
| API | NestJS 10, Prisma 6, PostgreSQL 16, `@nestjs/schedule`, `class-validator` |
| Admin | Vite 5, React 18, React Router 6, TanStack Query 5, React Hook Form + Zod, Tailwind |
| Storefront | Next.js 15 (App Router), React 19, TanStack Query 5, Tailwind |
| Contratos compartidos | `@bymariap/types` (DTOs TypeScript) |
| Monorepo | pnpm workspaces + Turborepo |
| Pruebas | Jest + Testcontainers (API), Vitest + Testing Library (frontends) |
| Infraestructura | Railway (API + Postgres), Vercel (frontends), Cloudflare R2 (medios) |

## Requisitos

- Node.js 22
- pnpm 11.19.0 (`corepack enable` toma la versión de `packageManager`)
- Docker (PostgreSQL local y pruebas de la API con Testcontainers)

## Inicio rápido

```bash
# 1. Dependencias (postinstall genera el cliente Prisma)
pnpm install

# 2. Base de datos local
docker compose up -d postgres

# 3. Variables de entorno
cp apps/api/.env.example apps/api/.env
cp apps/admin/.env.example apps/admin/.env
cp apps/storefront/.env.example apps/storefront/.env.local

# 4. Migraciones y datos iniciales (roles, permisos, usuario admin)
pnpm --filter @bymariap/api prisma:migrate
pnpm --filter @bymariap/api prisma:seed

# 5. Levantar las tres apps
pnpm dev
```

| App | URL |
|---|---|
| API | http://localhost:3001 |
| Admin | http://localhost:5173 |
| Storefront | http://localhost:3000 |

El usuario administrador se crea con `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` de `apps/api/.env`.
Para cargar categorías, productos, zonas de envío y un servicio de ejemplo:

```bash
SEED_DEMO_DATA=true pnpm --filter @bymariap/api prisma:seed
```

```powershell
$env:SEED_DEMO_DATA = "true"; pnpm --filter @bymariap/api prisma:seed
```

## Variables de entorno

Cada app tiene su `.env.example` (desarrollo) y `.env.production.example` (plantilla de
producción comentada). Nunca se versionan archivos `.env` reales.

**API** — `apps/api/.env`

| Variable | Uso |
|---|---|
| `DATABASE_URL` | Conexión PostgreSQL |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Firmas JWT; distintas entre sí y entre ambientes |
| `JWT_ACCESS_TTL`, `JWT_REFRESH_TTL` | Vigencia en segundos (3600 / 604800) |
| `COOKIE_DOMAIN`, `COOKIE_SECURE`, `COOKIE_SAMESITE` | Política de cookies de sesión |
| `ADMIN_ORIGIN` | Orígenes CORS con credenciales, separados por coma (admin y storefront) |
| `PORT` | Puerto HTTP (3001) |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` | Usuario admin del seed |
| `WOMPI_PUBLIC_KEY`, `WOMPI_INTEGRITY_SECRET`, `WOMPI_EVENT_SECRET`, `WOMPI_API_URL` | Integración Wompi (sandbox en desarrollo) |
| `ORDER_RESERVATION_TTL_MINUTES` | Vigencia de la reserva de inventario (default 30) |
| `ORDER_OPERATIONS_ALERT_AGE_MINUTES` | Umbral de alerta para colas `payment_review` / `refund_pending` (default 60) |
| `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_PUBLIC_BASE_URL` | Almacenamiento de imágenes |

**Admin** — `apps/admin/.env`: `VITE_API_BASE_URL` (URL de la API).

**Storefront** — `apps/storefront/.env.local`

| Variable | Uso |
|---|---|
| `NEXT_PUBLIC_API_BASE_URL` | Base usada por el navegador; en desarrollo `/api` (proxy de mismo origen) |
| `API_INTERNAL_BASE_URL` | URL de la API para render en servidor y destino del rewrite `/api/*` |
| `NEXT_PUBLIC_SITE_URL` | Origen público del storefront, sin `/` final |
| `NEXT_PUBLIC_WOMPI_REDIRECT_BASE` | `https://checkout.wompi.co/p` |

### Probar Wompi con un túnel

El storefront publica la API bajo `/api`, así las cookies siguen siendo de primer origen.
Con un túnel HTTPS sobre el puerto 3000, configura `NEXT_PUBLIC_SITE_URL` con el origen del
túnel y registra en Wompi (sandbox) la URL de eventos:

```text
https://<dominio-publico-storefront>/api/webhooks/wompi
```

La redirección del navegador vuelve a `/checkout/confirmacion?orderRef=...`; Wompi agrega el
parámetro `id` de la transacción.

## Scripts

Desde la raíz (Turborepo ejecuta en todos los paquetes):

| Comando | Acción |
|---|---|
| `pnpm dev` | API, admin y storefront en modo watch |
| `pnpm build` | Build de producción de todos los paquetes |
| `pnpm typecheck` | `tsc --noEmit` en todos los paquetes |
| `pnpm lint` | ESLint en todos los paquetes |
| `pnpm test` | Suite canónica (requiere Docker) |
| `pnpm --filter <paquete> <script>` | Script de un solo paquete, p. ej. `pnpm --filter @bymariap/storefront dev` |

Scripts propios de la API (`@bymariap/api`): `prisma:generate`, `prisma:migrate`, `prisma:seed`,
`test:e2e`, `inventory:backfill:dry-run` e `inventory:backfill` (este último solo según el
[runbook de corte](docs/runbooks/payments-inventory-cutover.md)).

## Pruebas

```bash
pnpm test                                   # todo el monorepo (requiere Docker)
pnpm --filter @bymariap/api test            # API: unitarias + integración (src/**/*.spec.ts)
pnpm --filter @bymariap/api test:e2e        # API: e2e contra PostgreSQL efímero (test/*.e2e-spec.ts)
pnpm --filter @bymariap/admin test          # Admin (Vitest)
pnpm --filter @bymariap/storefront test     # Storefront (Vitest)
```

Ejecutar un solo archivo e2e:

```bash
pnpm --filter @bymariap/api test:e2e -- --testPathPattern=availability-slots
```

Las pruebas de la API levantan contenedores `postgres:16` desechables con Testcontainers y
aplican las migraciones con `prisma migrate deploy`; no tocan la base de desarrollo.

## Integración continua

GitHub Actions ([.github/workflows/ci.yml](.github/workflows/ci.yml)) ejecuta en cada push y
pull request, con Node.js 22 y el pnpm declarado en `package.json`:

```bash
pnpm install --frozen-lockfile
pnpm peers check
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

Si un paso falla, el workflow sube los logs como artefacto de diagnóstico (retención de 7 días).
El CI no despliega ni usa secretos de Wompi o R2.

## Despliegue

| App | Plataforma | Configuración |
|---|---|---|
| API | Railway | [railway.toml](railway.toml) + [apps/api/Dockerfile](apps/api/Dockerfile) (build desde la raíz del repo) |
| Admin | Vercel | [apps/admin/vercel.json](apps/admin/vercel.json) (SPA con rewrite a `index.html`) |
| Storefront | Vercel | [apps/storefront/vercel.json](apps/storefront/vercel.json) |

Antes de desplegar la API: `prisma migrate deploy` contra la base destino y variables de
producción según `apps/api/.env.production.example` (`COOKIE_SECURE=true`, llaves Wompi de
producción, `ADMIN_ORIGIN` con los dominios reales). El cambio a reservas de inventario sobre una
base existente sigue el [runbook de corte](docs/runbooks/payments-inventory-cutover.md); la
evidencia de cierre del MVP está en
[payments-inventory-mvp-closure-evidence.md](docs/runbooks/payments-inventory-mvp-closure-evidence.md).

## API

Los grupos de rutas siguen el tipo de consumidor:

| Prefijo | Consumidor | Ejemplos |
|---|---|---|
| `/auth` | Todos | `login`, `refresh`, `logout` |
| `/store/*` | Público / storefront | `products`, `categories`, `services`, `specialists`, `availability`, `cart`, `orders`, `payments`, `appointments`, `shipping` |
| `/me/*` | Usuario autenticado | perfil, `orders`, `appointments`, `availability` (especialistas) |
| `/admin/*` | Staff con permisos | `products`, `categories`, `services`, `specialists`, `users`, `orders`, `appointments`, `availability`, `uploads`, `rbac` |
| `/webhooks/wompi` | Wompi | eventos de transacción (firma verificada) |

Roles iniciales: `admin` (`*`), `finance`, `specialist`, `customer`. El mapa de permisos por rol
está en [apps/api/prisma/seed.ts](apps/api/prisma/seed.ts).

Reglas de agenda: la grilla de slots es de `:00`/`:30` en hora `America/Bogota`; un slot se
descarta si se solapa con cualquier intervalo ocupado. El cliente puede cancelar hasta 24 h antes
de `scheduledAt`.

## Estructura del repositorio

```text
apps/
  api/            NestJS: src/modules/<dominio>, src/common (guards, decorators, filters), prisma/
  admin/          Vite + React: src/features/<dominio>, src/components, src/lib
  storefront/     Next.js App Router: src/app (rutas en español), src/components, src/lib
packages/
  types/          Contratos/DTOs compartidos entre API y frontends
  config-tsconfig/ tsconfig base
docs/
  specs/          Diseño de arquitectura
  superpowers/    Specs, planes y auditorías por iniciativa (fechados)
  runbooks/       Procedimientos operativos y evidencia de cierre
```

## Documentación

- [Diseño de arquitectura](docs/specs/2026-05-14-architecture-design.md)
- [Addendum de pagos e inventario](docs/superpowers/specs/2026-09-01-payments-inventory-mvp-closure-design.md) (autoritativo sobre stock, expiración, cancelación y reembolso)
- [Runbook de corte de pagos e inventario](docs/runbooks/payments-inventory-cutover.md)
- [Sistema de diseño del storefront](apps/storefront/DESIGN.md) (proyecto Stitch *Cejas Medellín Studio*)
- [Contexto de producto del admin](apps/admin/PRODUCT.md)

## Contribuir

Convenciones de commits en [CONTRIBUTING.md](CONTRIBUTING.md). Reglas de trabajo para agentes y
desarrolladores en [CLAUDE.md](CLAUDE.md). Todo cambio debe pasar las mismas compuertas que el CI
(`typecheck`, `lint`, `test`, `build`).

Repositorio privado; no incluye licencia de uso.
