# CLAUDE.md

Reglas de trabajo para este repositorio. Aplican a agentes (Claude Code) y a cualquier persona
que contribuya. Contexto general, setup y comandos: [README.md](README.md).

## Proyecto

Monorepo pnpm + Turborepo de By MariaP (productos + citas, mercado colombiano):

- `apps/api` — NestJS 10 + Prisma 6 + PostgreSQL 16. Despliega en Railway.
- `apps/admin` — Vite + React 18 + React Router + TanStack Query. Despliega en Vercel.
- `apps/storefront` — Next.js 15 App Router + React 19. Despliega en Vercel.
- `packages/types` — DTOs compartidos (`@bymariap/types`). `packages/config-tsconfig` — tsconfig base.

Fuentes de verdad, en orden de prioridad para pagos/inventario:

1. [docs/superpowers/specs/2026-09-01-payments-inventory-mvp-closure-design.md](docs/superpowers/specs/2026-09-01-payments-inventory-mvp-closure-design.md) — autoritativo sobre stock, reservas, expiración, cancelación, reembolsos y códigos de error.
2. [docs/specs/2026-05-14-architecture-design.md](docs/specs/2026-05-14-architecture-design.md) — arquitectura general, auth, RBAC, Habeas Data.
3. [apps/storefront/DESIGN.md](apps/storefront/DESIGN.md) (diseño storefront) y [apps/admin/PRODUCT.md](apps/admin/PRODUCT.md) (contexto del panel).

Si el código contradice la spec, detente y pregunta; no "arregles" uno para que coincida con el otro sin confirmar.

## Comunicación

- Respuestas concisas, sin preámbulo.
- Español para explicaciones, UI y documentación; inglés para identificadores de código y mensajes de commit.
- Si no estás seguro de algo, dilo en vez de asumir.

## Comandos

```bash
pnpm install                                   # postinstall genera el cliente Prisma
docker compose up -d postgres                  # DB local (postgres/postgres, db bymariap)
pnpm dev                                       # api :3001, admin :5173, storefront :3000
pnpm typecheck && pnpm lint && pnpm test && pnpm build   # compuertas del CI
pnpm --filter @bymariap/api test               # unit + integración API (requiere Docker)
pnpm --filter @bymariap/api test:e2e -- --testPathPattern=<nombre>
pnpm --filter @bymariap/admin test             # Vitest
pnpm --filter @bymariap/storefront test        # Vitest
pnpm --filter @bymariap/api prisma:migrate     # crear/aplicar migración en desarrollo
```

Usa siempre `pnpm` (versión fijada en `packageManager`), nunca npm ni yarn. Cambios de
dependencias deben dejar `pnpm-lock.yaml` consistente (`pnpm install --frozen-lockfile` y
`pnpm peers check` deben pasar).

## Verificación

- Antes de decir que algo funciona, muestra evidencia: el comando que corriste y su salida.
- Una tarea está terminada solo si pasan `pnpm typecheck`, `pnpm lint`, `pnpm test` y `pnpm build`
  (las mismas compuertas de [.github/workflows/ci.yml](.github/workflows/ci.yml)), o si dices
  explícitamente cuál no corriste y por qué.
- Ataca la causa raíz. No silencies errores, no añadas `try/catch` ni `@ts-ignore`/`eslint-disable`
  para que pase el build, y no debilites ni borres pruebas para que pasen.
- Cambios visibles en admin/storefront se verifican en el navegador (`.claude/launch.json` define
  los servidores `admin` y `storefront`).

## Git

- [Conventional Commits](https://www.conventionalcommits.org/), una sola línea, sin cuerpo ni footer
  (detalle va en la descripción del PR). Ver [CONTRIBUTING.md](CONTRIBUTING.md).
- Formato `type(scope): description` — descripción en inglés, imperativo, minúscula, sin punto final.
- Tipos: `feat`, `fix`, `refactor`, `chore`, `docs`, `test`.
- Scopes usados: `api`, `admin`, `storefront`, `types`, `orders`, `payments`, `inventory`, `deploy`,
  `plan`, `spec`, `audit`. Omite el scope solo si el cambio no apunta a un área.
- Commits atómicos: no mezcles refactor con cambio funcional, ni migraciones con cambios no relacionados.
- No hagas commit, push ni PR si no te lo piden. Nunca `git push --force` sin pedirlo antes.
- Nunca commitees `.env`, `.env.local` ni secretos. Solo se versionan `.env.example` y `.env.production.example`.
- No commitees `graphify-out/`, `.pnpm-store/`, `.superpowers/`, `.claude/`, `.worktrees/` ni artefactos de build.

## Código — general

- TypeScript `strict` en todo el monorepo; tsconfig base en `packages/config-tsconfig/base.json`.
- Estilo: UTF-8, LF, 2 espacios, newline final (`.editorconfig`).
- Contratos que cruzan API ↔ frontend se definen en `packages/types/src` y se importan desde
  `@bymariap/types`; no dupliques tipos de respuesta en cada app.
- Dinero en COP como entero (`priceCop: Int`, sin decimales). Nunca `float` para montos.
- Fechas en UTC en la base; la lógica de agenda usa `America/Bogota` (`date-fns-tz`).
- No agregues funcionalidad fuera del MVP (variantes, cupones, impuestos, DIAN, transportadoras,
  reembolso automático) sin una spec aprobada.

## API (`apps/api`)

- Un módulo por dominio en `src/modules/<dominio>/` con `<dominio>.module.ts`, `.controller.ts`,
  `.service.ts`, `dto/` y `*.spec.ts` junto al archivo que prueban.
- Prefijos de ruta por consumidor: `/auth`, `/store/*` (público/storefront), `/me/*` (usuario
  autenticado), `/admin/*` (staff), `/webhooks/*` (proveedores).
- `JwtAuthGuard` y `PermissionsGuard` son guards globales (`APP_GUARD`): toda ruta requiere sesión
  salvo que lleve `@Public()`. Protege con `@RequirePermissions('recurso:accion[:scope]')` y obtén
  el usuario con `@CurrentUser()`.
- Permisos con formato `recurso:accion[:scope]`. Todo permiso nuevo se agrega a `PERMISSIONS` y
  `ROLE_PERMS` en `prisma/seed.ts`. El scope `:own` se aplica manualmente en el service filtrando
  por `user.id` / `specialistId`; no confíes solo en el guard.
- Validación con `class-validator` en DTOs; el `ValidationPipe` global usa `whitelist: true`.
- Errores de negocio: `HttpException` con cuerpo `{ code, message, details? }` y el HTTP de la tabla
  de la spec (409 para conflictos, 400 para input inválido). Usa los códigos existentes
  (`OUT_OF_STOCK`, `ORDER_EXPIRED`, `RESERVATION_INACTIVE`, `INVALID_ORDER_TRANSITION`, …) antes de
  inventar uno nuevo.
- Prisma: cambios de esquema solo mediante migración nueva (`prisma migrate dev --name <cambio>`).
  Nunca edites una migración ya aplicada ni uses `db push`. Toda migración debe correr con
  `prisma migrate deploy` desde cero (lo hacen las pruebas).
- Lectura de configuración con `ConfigService` (`getOrThrow` para lo obligatorio). Toda variable
  nueva se documenta en `.env.example`, `.env.production.example` y el README.

### Pagos e inventario (no negociable)

- `Product.stockQuantity` es stock disponible. El carrito no reserva; crear la orden reserva todo
  o nada; el pago aprobado consume la reserva sin descontar de nuevo.
- Liberar/devolver inventario ocurre una sola vez, mediante transición condicional del estado de la reserva.
- Toda operación que cambia una orden (webhook, expiración, cancelación, asignación, reembolso)
  toma el bloqueo por `orderId` (`OrderLockService`) dentro de una transacción.
- Decrementos con condición `stockQuantity >= quantity`, en orden estable de producto; cualquier
  faltante aborta la transacción completa.
- Eventos y movimientos llevan clave de idempotencia; reintentos devuelven el estado existente o un
  conflicto, nunca repiten el movimiento.
- Wompi es la única autoridad sobre aprobación o rechazo de un pago. El staff no altera resultados
  financieros: solo cancela y registra reembolsos ya ejecutados fuera del sistema.
- El webhook Wompi verifica firma (`401` si falla) y es idempotente.
- `inventory:backfill` y operaciones sobre bases compartidas o producción solo las ejecuta un operador
  siguiendo [docs/runbooks/payments-inventory-cutover.md](docs/runbooks/payments-inventory-cutover.md).
  Nunca las corras por iniciativa propia.

### Datos personales (Habeas Data, Ley 1581/2012)

- No expongas datos personales del comprador a quien no le pertenecen. Los invitados acceden a su
  orden con un token cuyo hash SHA-256 se guarda en `Order.guestAccessTokenHash` y se compara en
  tiempo constante (`src/modules/orders/order-access.ts`). Nunca guardes ni registres el token en claro.
- No registres en logs contraseñas, tokens, secretos, `DATABASE_URL` ni datos personales.
- Contraseñas con bcrypt; sesiones solo en cookies `httpOnly`. No guardes tokens en `localStorage`.

## Admin (`apps/admin`)

- Organización por dominio en `src/features/<dominio>/` (`api.ts`, páginas, diálogos y sus
  `*.test.tsx` al lado). Componentes base en `src/components/ui`.
- Datos remotos con TanStack Query; formularios con React Hook Form + Zod.
- El backend decide permisos y transiciones válidas; la UI solo oculta acciones, no las autoriza.
- UI en español, montos en COP, operable en escritorio y móvil.

## Storefront (`apps/storefront`)

- App Router en `src/app`, rutas en español (`productos`, `servicios`, `carrito`, `checkout`, `mi-cuenta`).
- El navegador llama a la API vía `/api/*` (rewrite de mismo origen en `next.config.mjs`) para que las
  cookies sean de primer origen. Llamadas server-side usan `API_INTERNAL_BASE_URL` (`src/lib/api/server.ts`).
- Sigue los tokens y pantallas canónicas de `DESIGN.md`; no uses pantallas marcadas como superseded.
- Íconos SVG importados con `?react` (svgr).

## Pruebas

- TDD para funcionalidad y bugs: primero la prueba que falla.
- API: Jest. Unitarias con `jest-mock-extended` para Prisma; flujos críticos (concurrencia, webhook,
  expiración, permisos) con PostgreSQL real vía Testcontainers (`test/helpers/db.ts`). No mockees la
  base para probar concurrencia o idempotencia.
- Frontends: Vitest + Testing Library, archivo `*.test.ts(x)` junto al componente.
- Las pruebas no dependen de la DB de desarrollo, de red externa ni de llaves reales de Wompi/R2.

## Documentación y planificación

- Trabajo no trivial: spec en `docs/superpowers/specs/YYYY-MM-DD-<tema>-design.md` y plan en
  `docs/superpowers/plans/YYYY-MM-DD-<tema>.md` antes de implementar.
- Procedimientos operativos y evidencia de cierre en `docs/runbooks/`.
- Si cambias comandos, variables de entorno, rutas o despliegue, actualiza el README en el mismo cambio.
